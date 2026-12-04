"""Compare live rubric scoring with labelled practice answers."""

import argparse
import asyncio
import json
from pathlib import Path
from statistics import mean, median, quantiles
from time import perf_counter

from src.config import BASE_DIR, GROQ_GRADER_MODEL
from src.llm.tutor import assess_answer
from src.tutor import scenarios


async def evaluate(dataset: list[dict]) -> dict:
    catalog = scenarios()
    timings, errors = [], []
    cases = []
    for index, case in enumerate(dataset, 1):
        scenario = catalog[case["scenario_id"]]
        started = perf_counter()
        result = await assess_answer(scenario.question, scenario.document, case["rep_answer_query"])
        timings.append(1000 * (perf_counter() - started))
        if result.feedback is None:
            cases.append({"case": index, "scenario_id": scenario.id, "grade": None, "expected": case["expected_score"]})
            continue
        score = result.feedback.score
        error = abs(score - case["expected_score"])
        errors.append(error)
        if error > 10:
            cases.append({"case": index, "scenario_id": scenario.id, "grade": score, "expected": case["expected_score"]})
    return {
        "model": GROQ_GRADER_MODEL,
        "cases": len(dataset),
        "scored_cases": len(errors),
        "within_10_points": sum(error <= 10 for error in errors),
        "mean_absolute_error": round(mean(errors), 2) if errors else None,
        "median_ms": round(median(timings), 1),
        "p95_ms": round(quantiles(timings, n=20)[18] if len(timings) > 1 else timings[0], 1),
        "outside_tolerance": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data" / "eval_qa_dataset.json")
    args = parser.parse_args()
    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    if not dataset:
        parser.error("Supply a dataset with at least one labelled answer")
    print(json.dumps(asyncio.run(evaluate(dataset)), indent=2))


if __name__ == "__main__":
    main()
