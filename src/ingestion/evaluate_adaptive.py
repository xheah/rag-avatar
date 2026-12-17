"""Evaluate synthetic multi-turn buyer scenarios with rules or a budgeted live model."""

import argparse
import asyncio
from collections import Counter
from contextlib import nullcontext
import json
from math import ceil
from os import getenv
from pathlib import Path
from statistics import median
from time import perf_counter

from src.adaptive import simulation
from src.adaptive.scenarios import catalog
from src.adaptive.service import END_REQUEST
from src.config import BASE_DIR, get_async_llm_client


async def evaluate(rows, *, live=False, before_request=None):
    observations, timings, usage = [], [], Counter()
    for case in rows:
        scenario = catalog()[case["scenario"]]
        state = simulation.initial_state(scenario, case["difficulty"])
        events, moves, issues = [], [], []
        for step in case["steps"]:
            query, metrics = step["text"], {}
            if state.termination:
                issues.append("Conversation ended before the scripted sequence")
                break
            try:
                if END_REQUEST.fullmatch(query):
                    move = "learner_end"
                    state = state.model_copy(update={"phase": "ended", "termination": "learner"})
                else:
                    if live and before_request:
                        await before_request()
                    started = perf_counter()
                    try:
                        options = simulation.eligible_moves(scenario, state, query, events)
                        proposal = await simulation.propose(scenario, state, query, events, options, metrics) if live else options[0]
                        state = simulation.apply_proposal(state, proposal, options)
                    finally:
                        timings.append((perf_counter() - started) * 1000)
                        usage.update({key: metrics[key] for key in ("prompt_tokens", "completion_tokens") if key in metrics})
                    move = proposal.move
                    events.extend(({"kind": "learner", "content": query}, {"kind": "buyer", "content": proposal.spoken_reply}))
                    if any(concern.fact in proposal.spoken_reply and concern.id not in state.disclosed_fact_ids
                           for concern in scenario.concerns):
                        issues.append("Unapproved fact appeared")
                if move not in step["moves"]:
                    issues.append(f"Unexpected move at step {len(moves) + 1}")
                moves.append(move)
            except Exception as error:
                issues.append(type(error).__name__)
                break
        if (list(state.disclosed_fact_ids), state.termination, state.outcome) != (
            case["disclosed"], case["termination"], case["outcome"],
        ):
            issues.append("Final disclosure, termination or outcome differed")
        observations.append({"id": case["id"], "moves": moves, "final_resistance": state.resistance,
                             "termination": state.termination, "outcome": state.outcome, "issues": issues})
    return {
        "dataset_kind": "synthetic_live_model" if live else "deterministic_synthetic",
        "cases": len(rows), "passed": sum(not observation["issues"] for observation in observations),
        "buyer_steps": len(timings), "provider_reported_tokens": dict(usage),
        "buyer_step_median_ms": round(median(timings), 3) if timings else None,
        "buyer_step_p95_ms": round(sorted(timings)[ceil(len(timings) * .95) - 1], 3) if timings else None,
        "case_results": observations,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data" / "adaptive_behaviour_eval.json")
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--max-calls", type=int)
    args = parser.parse_args()
    rows = json.loads(args.dataset.read_text(encoding="utf-8"))
    if args.live:
        count = sum(not END_REQUEST.fullmatch(step["text"]) for case in rows for step in case["steps"])
        if args.max_calls is None or args.max_calls < count:
            parser.error(f"Supply a call budget of at least {count} for this dataset")
        if getenv("TUTOR_ADAPTIVE_BUYER", "groq") != "groq":
            parser.error("Choose the groq buyer for a live benchmark")
        try:
            get_async_llm_client()
        except ValueError as error:
            parser.error(str(error))
    from src.ingestion.evaluate_paced import BatchStopped, benchmark_slot

    try:
        with benchmark_slot() if args.live else nullcontext():
            report = asyncio.run(evaluate(rows, live=args.live))
    except BatchStopped as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2))
    return int(report["passed"] != report["cases"])


if __name__ == "__main__":
    raise SystemExit(main())
