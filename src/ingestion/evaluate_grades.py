"""Compare live rubric scoring with labelled practice answers."""

import argparse
import asyncio
import json
from pathlib import Path
from statistics import mean, median, quantiles
from time import perf_counter

from src.config import BASE_DIR, GROQ_GRADER_MODEL
from src.llm.tutor import assess_answer
from src.rubric import configured_weights, weighted_score
from src.vectorstore.playbook import search_playbook
from src.tutor import scenarios


async def evaluate(dataset: list[dict]) -> dict:
    catalog = scenarios()
    timings, errors = [], []
    cases = []
    for index, case in enumerate(dataset, 1):
        scenario = catalog[case["scenario_id"]]
        started = perf_counter()
        expected = int(str(case["expected_score"]).rstrip("%"))
        try:
            result = await assess_answer(
                scenario.id, scenario.document, case["rep_answer_query"], {},
                passages=search_playbook(scenario.question, limit=2, mode="keyword"),
            )
        finally:
            timings.append(1000 * (perf_counter() - started))
        weights = configured_weights()
        levels = {item.id: item.level for item in result.criteria}
        if levels.keys() != weights.keys():
            cases.append({"case": index, "scenario_id": scenario.id, "grade": None, "expected": expected})
            continue
        score = weighted_score(levels, weights)
        error = abs(score - expected)
        errors.append(error)
        if error > 10:
            cases.append({"case": index, "scenario_id": scenario.id, "grade": score, "expected": expected})
    return {
        "dataset_kind": "synthetic_regression",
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
