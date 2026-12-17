"""Run a reproducible retrieval smoke benchmark without model-provider calls."""

import argparse
import json
from pathlib import Path
from math import ceil
from statistics import mean, median
from time import perf_counter

from src.config import BASE_DIR
from src.vectorstore.playbook import DEFAULT_SEARCH_MODE, SEARCH_MODES, search_playbook
from src.vectorstore.relevance import has_sales_context, question_scope


def evaluate(rows: list[dict], mode: str, k=3) -> dict:
    timings, missed, false_matches = [], [], []
    recalls, reciprocal_ranks = [], []
    for row in rows:
        started = perf_counter()
        found = [passage.id for passage in search_playbook(row["question"], limit=k, mode=mode)]
        timings.append(1000 * (perf_counter() - started))
        expected = row["expected"]
        if isinstance(expected, str):
            expected = [expected]
        if expected:
            ranks = [rank for rank, item in enumerate(found, 1) if item in expected]
            recalls.append(len(ranks) / len(set(expected)))
            reciprocal_ranks.append(1 / ranks[0] if ranks else 0)
            if recalls[-1] < 1:
                missed.append({"question": row["question"], "expected": expected, "returned": found})
        elif found:
            false_matches.append({"question": row["question"], "returned": found})
    hits = sum(value > 0 for value in recalls)
    unanswerable = len(rows) - len(recalls)
    return {
        "mode": mode, "k": k, "answerable": len(recalls), "hits": hits,
        "hit_rate": hits / len(recalls) if recalls else None,
        "recall": mean(recalls) if recalls else None,
        "mrr": mean(reciprocal_ranks) if reciprocal_ranks else None,
        "no_answer_cases": unanswerable,
        "false_positive_rate": len(false_matches) / unanswerable if unanswerable else None,
        "false_matches": false_matches, "missed": missed,
        "median_ms": round(median(timings), 3), "p95_ms": round(sorted(timings)[ceil(len(timings) * .95) - 1], 3),
    }


def evaluate_scope(rows, mode):
    outcomes = []
    for row in rows:
        if "expected_scope" not in row:
            continue
        scope, lookup = question_scope(row["question"])
        if scope in ("search", "partial"):
            found = has_sales_context(lookup) and search_playbook(lookup, mode=mode)
            scope = ("supported" if scope == "search" else "partial") if found else "unsupported"
        outcomes.append({"case": row.get("id", row["question"]), "expected": row["expected_scope"], "actual": scope})
    return {"cases": len(outcomes), "correct": sum(row["expected"] == row["actual"] for row in outcomes),
            "mismatches": [row for row in outcomes if row["expected"] != row["actual"]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=SEARCH_MODES, default=DEFAULT_SEARCH_MODE)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data" / "playbook_eval.json")
    parser.add_argument("--k", type=int, default=3)
    args = parser.parse_args()
    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    if not dataset or args.k < 1:
        parser.error("Supply a nonempty dataset and a positive k")
    # Initialize the index once so the report describes request-time retrieval.
    try:
        search_playbook(dataset[0]["question"], mode=args.mode)
        result = evaluate(dataset, args.mode, args.k)
        scope = evaluate_scope(dataset, args.mode)
        if scope["cases"]:
            result["pre_model_scope"] = scope
    except RuntimeError as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))
    return int((result["hit_rate"] is not None and result["hit_rate"] < 0.9) or bool(result["false_matches"]))


if __name__ == "__main__":
    raise SystemExit(main())
