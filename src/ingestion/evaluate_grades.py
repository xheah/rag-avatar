"""Compare live rubric scoring with labelled practice answers."""

import argparse
import asyncio
from collections import Counter
import json
from math import ceil
from pathlib import Path
from statistics import mean, median, pstdev
from time import perf_counter

from src.config import BASE_DIR, GROQ_GRADER_MODEL
from src.llm.tutor import assess_answer, get_async_llm_client
from src.rubric import ANCHORS, GRADING_PROMPT_VERSION, assessment_score, configured_weights
from src.vectorstore.playbook import search_playbook
from src.tutor import scenarios


async def evaluate(dataset: list[dict], repeats=1) -> dict:
    catalog = scenarios()
    weights = configured_weights()
    timings, errors, provider_errors = [], [], {}
    matched = invalid = unverified_quotes = 0
    models = set()
    usage = Counter()
    cases = []
    for index, case in enumerate(dataset, 1):
        scenario = catalog[case["scenario_id"]]
        expected = int(str(case["expected_score"]).rstrip("%")) if "expected_score" in case else None
        bounds = [expected - 10, expected + 10] if expected is not None else case["expected_score_range"]
        passages = search_playbook(scenario.question, limit=2, mode="legacy-keyword")
        grades, levels, critical_flags = [], [], []
        for _ in range(repeats):
            started = perf_counter()
            metrics = {}
            score, flags = None, None
            try:
                result = await assess_answer(scenario.id, scenario.document, case["rep_answer_query"], metrics,
                                             passages=passages)
                score = assessment_score(result, weights)
                if result.assessment_verified:
                    flags = sorted({item.kind for item in result.critical_errors})
                    if score is not None:
                        levels.append({item.id: item.level for item in result.criteria})
            except Exception as error:
                kind = type(error).__name__
                provider_errors[kind] = provider_errors.get(kind, 0) + 1
            finally:
                invalid += bool(metrics.get("assessment_invalid"))
                unverified_quotes += bool(metrics.get("assessment_unverified_quote"))
                if metrics.get("llm_model"):
                    models.add(metrics["llm_model"])
                usage.update({key: metrics[key] for key in ("prompt_tokens", "completion_tokens") if key in metrics})
                timings.append(1000 * (perf_counter() - started))
            grades.append(score)
            critical_flags.append(flags)
            if score is not None:
                matched += bounds[0] <= score <= bounds[1]
                if expected is not None:
                    errors.append(abs(score - expected))
        scored = [score for score in grades if score is not None]
        cases.append({
            "case": case.get("id", index), "scenario_id": scenario.id, "expected_range": bounds, "grades": grades,
            "mean": mean(scored) if scored else None, "sd": pstdev(scored) if len(scored) > 1 else None,
            "max_variation": max(scored) - min(scored) if len(scored) > 1 else None,
            "criterion_disagreement": {key: len({row[key] for row in levels}) > 1 for key in ANCHORS}
            if len(levels) > 1 else None,
            "critical_errors": critical_flags, "expected_critical_errors": case.get("expected_critical_errors"),
        })
    return {
        "dataset_kind": "synthetic_regression",
        "model": GROQ_GRADER_MODEL,
        "observed_models": sorted(models), "grading_prompt_version": GRADING_PROMPT_VERSION, "weights": weights,
        "cases": len(dataset), "runs": len(timings), "scored_runs": sum(g is not None for case in cases for g in case["grades"]),
        "within_expected_range": matched,
        "legacy_point_label_mean_absolute_error": round(mean(errors), 2) if errors else None,
        "invalid_structured_runs": invalid, "runs_with_unverified_quotes": unverified_quotes,
        "provider_or_empty_response_errors": provider_errors,
        "reported_token_usage": dict(usage),
        "median_ms": round(median(timings), 1),
        "p95_ms": round(sorted(timings)[ceil(len(timings) * .95) - 1], 1),
        "case_results": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data" / "eval_qa_dataset.json")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--max-calls", type=int, help="Reject a run exceeding this request budget")
    args = parser.parse_args()
    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    if not dataset or args.repeats < 1:
        parser.error("Supply a nonempty dataset and a positive repeat count")
    if args.max_calls is not None and len(dataset) * args.repeats > args.max_calls:
        parser.error("The dataset and repeat count exceed the explicit request budget")
    try:
        get_async_llm_client()
    except ValueError as error:
        parser.error(str(error))
    result = asyncio.run(evaluate(dataset, args.repeats))
    print(json.dumps(result, indent=2))
    return int(not result["scored_runs"])


if __name__ == "__main__":
    raise SystemExit(main())
