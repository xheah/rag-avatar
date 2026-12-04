"""Run a reproducible retrieval smoke benchmark without model-provider calls."""

import argparse
import json
from pathlib import Path
from statistics import median, quantiles
from time import perf_counter

from src.config import BASE_DIR
from src.vectorstore.playbook import SEARCH_MODES, search_playbook


def evaluate(rows: list[dict], mode: str) -> dict:
    answerable = [row for row in rows if row["expected"]]
    timings, missed, false_matches = [], [], []
    hits = 0
    for row in rows:
        started = perf_counter()
        found = [passage.id for passage in search_playbook(row["question"], mode=mode)]
        timings.append(1000 * (perf_counter() - started))
        if row["expected"]:
            if row["expected"] in found:
                hits += 1
            else:
                missed.append({"question": row["question"], "expected": row["expected"], "returned": found})
        elif found:
            false_matches.append({"question": row["question"], "returned": found})
    return {
        "mode": mode, "answerable": len(answerable), "hits_at_3": hits, "no_answer_cases": len(rows) - len(answerable),
        "false_matches": false_matches, "missed": missed,
        "median_ms": round(median(timings), 3), "p95_ms": round(quantiles(timings, n=20)[18], 3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=SEARCH_MODES, default="keyword")
    args = parser.parse_args()
    dataset = json.loads((Path(BASE_DIR) / "data" / "playbook_eval.json").read_text(encoding="utf-8"))
    # Initialize the index once so the report describes request-time retrieval.
    search_playbook(dataset[0]["question"], mode=args.mode)
    result = evaluate(dataset, args.mode)
    print(json.dumps(result, indent=2))
    return int(result["hits_at_3"] / result["answerable"] < 0.9 or bool(result["false_matches"]))


if __name__ == "__main__":
    raise SystemExit(main())
