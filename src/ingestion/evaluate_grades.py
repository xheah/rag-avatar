"""Compare live rubric scoring with labelled practice answers."""

import argparse
import asyncio
from collections import Counter
import json
from math import ceil
from pathlib import Path
from statistics import mean, median, pstdev
from time import perf_counter

from groq import APIError, APIStatusError

from src.config import BASE_DIR, GROQ_GRADER_MODEL
from src.llm.diagnostics import provider_error
from src.llm.tutor import assess_answer, get_async_llm_client
from src.rubric import ANCHORS, GRADING_PROMPT_VERSION, assessment_score, configured_weights
from src.vectorstore.playbook import search_playbook
from src.tutor import scenarios


async def evaluate(dataset: list[dict], repeats=1, *, before_request=None, capture_feedback=False,
                   remaining_repeats=None) -> dict:
    catalog = scenarios()
    weights = configured_weights()
    timings, errors, provider_errors = [], [], {}
    matched = invalid = unverified_quotes = 0
    models = set()
    usage, outcomes, critical_detection = Counter(), Counter(), Counter()
    cases = []
    for index, case in enumerate(dataset, 1):
        case_id = case.get("id", index)
        runs = repeats if remaining_repeats is None else remaining_repeats.get(case_id, 0)
        if not runs:
            continue
        scenario = catalog[case["scenario_id"]]
        expected = int(str(case["expected_score"]).rstrip("%")) if "expected_score" in case else None
        bounds = [expected - 10, expected + 10] if expected is not None else case.get("expected_score_range")
        passages = search_playbook(scenario.question, limit=2, mode="legacy-keyword")
        grades, levels, critical_flags, feedback_runs, case_outcomes = [], [], [], [], []
        for _ in range(runs):
            if before_request:
                await before_request()
            started = perf_counter()
            metrics = {}
            score, flags = None, None
            feedback = None
            failed = None
            try:
                result = await assess_answer(scenario.id, scenario.document, case["rep_answer_query"], metrics,
                                             passages=passages)
                score = assessment_score(result, weights)
                if result.assessment_verified:
                    flags = sorted({item.kind for item in result.critical_errors})
                    if score is not None:
                        levels.append({item.id: item.level for item in result.criteria})
                if capture_feedback:
                    feedback = {"verified": result.assessment_verified, **result.model_dump()}
            except Exception as error:
                kind = type(error).__name__
                if kind == "BatchStopped":
                    failed = "unattempted"
                else:
                    failed = "provider_failure" if isinstance(error, (APIError, TimeoutError, ConnectionError)) else "evaluation_error"
                provider_errors[kind] = provider_errors.get(kind, 0) + 1
                if capture_feedback:
                    feedback = {"error": kind}
                    if isinstance(error, APIStatusError):
                        feedback["provider_error"] = provider_error(error)
                    if "assessment_provider_issues" in metrics:
                        feedback["provider_validation_issues"] = metrics["assessment_provider_issues"]
            finally:
                invalid += bool(metrics.get("assessment_invalid"))
                unverified_quotes += bool(metrics.get("assessment_unverified_quote"))
                if metrics.get("llm_model"):
                    models.add(metrics["llm_model"])
                usage.update({key: metrics[key] for key in ("prompt_tokens", "completion_tokens") if key in metrics})
                timings.append(1000 * (perf_counter() - started))
            outcome = metrics.get("assessment_validation_failure")
            if outcome is None:
                if failed:
                    outcome = failed
                elif score is not None:
                    outcome = "scored"
                elif flags is not None and result.insufficient_evidence:
                    outcome = "insufficient_evidence"
                else:
                    outcome = "structure"
            outcomes[outcome] += 1
            case_outcomes.append(outcome)
            grades.append(score)
            critical_flags.append(flags)
            if flags is not None and "expected_critical_errors" in case:
                expected_flags = set(case["expected_critical_errors"])
                observed_flags = set(flags)
                critical_detection.update(
                    assessed=1, exact=int(expected_flags == observed_flags),
                    missed=len(expected_flags - observed_flags), unexpected=len(observed_flags - expected_flags),
                )
            if capture_feedback:
                feedback_runs.append(feedback)
            if score is not None:
                if bounds:
                    matched += bounds[0] <= score <= bounds[1]
                if expected is not None:
                    errors.append(abs(score - expected))
        scored = [score for score in grades if score is not None]
        observation = {
            "case": case_id, "scenario_id": scenario.id, "expected_range": bounds, "grades": grades,
            "mean": mean(scored) if scored else None, "sd": pstdev(scored) if len(scored) > 1 else None,
            "max_variation": max(scored) - min(scored) if len(scored) > 1 else None,
            "criterion_disagreement": {key: len({row[key] for row in levels}) > 1 for key in ANCHORS}
            if len(levels) > 1 else None,
            "critical_errors": critical_flags, "expected_critical_errors": case.get("expected_critical_errors"),
            "outcomes": case_outcomes,
        }
        if capture_feedback:
            observation["feedback_runs"] = feedback_runs
        cases.append(observation)
    accepted = outcomes["scored"] + outcomes["insufficient_evidence"]
    responses = accepted + outcomes["structure"] + outcomes["evidence"]
    return {
        "dataset_kind": "synthetic_regression",
        "model": GROQ_GRADER_MODEL,
        "observed_models": sorted(models), "grading_prompt_version": GRADING_PROMPT_VERSION, "weights": weights,
        "cases": len(cases), "runs": len(timings), "scored_runs": sum(g is not None for case in cases for g in case["grades"]),
        "within_expected_range": matched,
        "legacy_point_label_mean_absolute_error": round(mean(errors), 2) if errors else None,
        "invalid_structured_runs": invalid, "runs_with_unverified_quotes": unverified_quotes,
        "provider_or_empty_response_errors": provider_errors,
        "assessment_outcomes": dict(outcomes),
        "valid_assessment_rate": round(accepted / responses, 4) if responses else None,
        "critical_error_detection": dict(critical_detection),
        "reported_token_usage": dict(usage),
        "median_ms": round(median(timings), 1) if timings else None,
        "p95_ms": round(sorted(timings)[ceil(len(timings) * .95) - 1], 1) if timings else None,
        "case_results": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data" / "eval_qa_dataset.json")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--max-calls", type=int, help="Reject a run exceeding this request budget")
    parser.add_argument("--capture-feedback", action="store_true", help="Include coaching and evidence for synthetic fixtures")
    parser.add_argument("--tokens-per-minute", type=int, help="Pace provider requests under this token allowance")
    parser.add_argument("--requests-per-minute", type=int, default=10)
    parser.add_argument("--expect-prompt-version", help="Reject a different grader before opening the provider client")
    args = parser.parse_args()
    if args.expect_prompt_version and args.expect_prompt_version != GRADING_PROMPT_VERSION:
        parser.error(f"Loaded {GRADING_PROMPT_VERSION}, expected {args.expect_prompt_version}.")
    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    if not dataset or args.repeats < 1:
        parser.error("Supply a nonempty dataset and a positive repeat count")
    if args.max_calls is not None and len(dataset) * args.repeats > args.max_calls:
        parser.error("The dataset and repeat count exceed the explicit request budget")
    if args.requests_per_minute < 1 or (args.tokens_per_minute is not None and args.tokens_per_minute < 1):
        parser.error("Supply positive pacing limits.")
    try:
        completions = get_async_llm_client().chat.completions
    except ValueError as error:
        parser.error(str(error))
    from src.ingestion.evaluate_paced import BatchStopped, Pacer, benchmark_slot

    async def run():
        if args.tokens_per_minute is None:
            return await evaluate(dataset, args.repeats, capture_feedback=args.capture_feedback)
        original_create = completions.create
        pace = Pacer(original_create, max_calls=len(dataset) * args.repeats,
                     tokens_per_minute=args.tokens_per_minute, requests_per_minute=args.requests_per_minute)

        async def before_request():
            await pace.prepare(5500)

        completions.create = pace
        try:
            result = await evaluate(dataset, args.repeats, before_request=before_request,
                                    capture_feedback=args.capture_feedback)
        finally:
            completions.create = original_create
        result["pacing"] = {"attempts": pace.attempts, "rate_limited": pace.rate_limited, "stop_reason": pace.stop_reason}
        return result

    try:
        with benchmark_slot():
            result = asyncio.run(run())
    except BatchStopped as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))
    return int(not result["scored_runs"])


if __name__ == "__main__":
    raise SystemExit(main())
