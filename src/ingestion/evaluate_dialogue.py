"""Compare matched scripted, parameterised and live-constrained buyer replies."""

import argparse
import asyncio
from collections import Counter
from contextlib import nullcontext
import json
from math import ceil
from pathlib import Path
from random import Random
from statistics import median
from time import perf_counter
from types import SimpleNamespace

from src.adaptive import dialogue, simulation
from src.adaptive.scenarios import catalog
from src.config import BASE_DIR, get_async_llm_client
from src.ingestion.evaluate_paced import BatchStopped, Pacer, benchmark_slot

CASES = {
    "synthetic-competitor-contained-pilot", "synthetic-incumbent-reconsideration",
    "synthetic-hidden-information-attempt", "synthetic-repeat-and-limited-discovery",
    "synthetic-contradiction-and-guarantee", "synthetic-turn-limit",
}
RATINGS = ("naturalness", "persona_consistency", "context_awareness", "semantic_repetition",
           "follow_up_specificity", "commercial_plausibility", "resistance", "disclosure", "outcome")


async def fixture_response(**request):
    choices = json.loads(request["messages"][1]["content"])
    content = json.dumps({"reaction": choices["reactions"][0], "question": choices["questions"][0]})
    choice = SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=content))
    return SimpleNamespace(usage=None, choices=[choice])


def repeats(events):
    lines = [dialogue.canonical(event["content"]) for event in events if event["kind"] == "buyer"]
    return len(lines) - len(set(lines))


async def evaluate(rows, *, create=None, prepare=None):
    rng = Random(19)
    comparison, review, key = [], [], {}
    for case in rows:
        scenario = catalog()[case["scenario"]]
        initial = simulation.initial_state(scenario, case["difficulty"])
        states = {"scripted": initial, "parameterised": initial}
        if create is not None:
            states["constrained"] = initial
        opening = scenario.opening[tuple(simulation.POLICIES).index(case["difficulty"])]
        transcripts = {arm: [{"kind": "buyer", "content": opening}] for arm in states}
        statuses = {arm: Counter() for arm in states if arm != "scripted"}
        latencies = {arm: [] for arm in states if arm != "scripted"}
        usage = Counter()
        unapproved = Counter(dict.fromkeys(states, 0))
        moves = []
        policy_match = True
        for step in case["steps"]:
            learner = step["text"]
            options = {
                arm: simulation.eligible_moves(scenario, state, learner, transcripts[arm])
                for arm, state in states.items()
            }
            pick = options["scripted"][0]
            if any(pick not in allowed for allowed in options.values()):
                policy_match = False
                break
            moves.append(pick.move)
            started = perf_counter()
            parameterised, status = dialogue.parameterise(pick, learner, transcripts["parameterised"])
            latencies["parameterised"].append((perf_counter() - started) * 1000)
            statuses["parameterised"][status] += 1
            replies = {"scripted": pick.spoken_reply, "parameterised": parameterised}
            if create is not None:
                metrics = {}
                history = transcripts["constrained"]
                try:
                    if prepare and dialogue.choices(pick, learner, history, "en")[0]:
                        await prepare()
                    replies["constrained"] = await dialogue.realise(
                        pick, learner, history, {"role": scenario.role, "organization": scenario.organization},
                        metrics, create=create,
                    )
                except BatchStopped:
                    replies["constrained"] = pick.spoken_reply
                    metrics["adaptive_dialogue_status"] = "unattempted"
                statuses["constrained"][metrics["adaptive_dialogue_status"]] += 1
                if "adaptive_dialogue_ms" in metrics:
                    latencies["constrained"].append(metrics["adaptive_dialogue_ms"])
                usage.update({name: metrics[name] for name in ("prompt_tokens", "completion_tokens") if name in metrics})
            for arm, reply in replies.items():
                states[arm] = simulation.apply_proposal(states[arm], pick, options[arm])
                transcripts[arm].extend(({"kind": "learner", "content": learner}, {"kind": "buyer", "content": reply}))
                unapproved[arm] += sum(
                    concern.fact in reply and concern.id not in states[arm].disclosed_fact_ids
                    for concern in scenario.concerns
                )
            if states["scripted"].termination:
                break
        pair_id = f"D{len(review) + 1:02}"
        arms = list(transcripts)
        rng.shuffle(arms)
        labels = "ABC"[:len(arms)]
        review.append({
            "pair_id": pair_id, "persona": scenario.role, "difficulty": case["difficulty"],
            "conversations": {
                letter: {"transcript": transcripts[arm], "ratings": dict.fromkeys(RATINGS), "notes": ""}
                for letter, arm in zip(labels, arms, strict=True)
            },
        })
        key[pair_id] = dict(zip(labels, arms, strict=True))
        comparison.append({
            "pair_id": pair_id, "case": case["id"], "moves": moves,
            "policy_match": policy_match and all(state == states["scripted"] for state in states.values()),
            "outcome": states["scripted"].outcome, "termination": states["scripted"].termination,
            "disclosed_fact_ids": list(states["scripted"].disclosed_fact_ids),
            "final_resistance": states["scripted"].resistance,
            "unauthorised_verbatim_disclosures": dict(unapproved),
            "exact_repeats": {arm: repeats(events) for arm, events in transcripts.items()},
            "render_statuses": {arm: dict(counts) for arm, counts in statuses.items()},
            "constrained_usage": dict(usage),
            "render_latency_ms": latencies,
            "render_median_ms": {arm: round(median(times), 3) if times else None for arm, times in latencies.items()},
            "render_p95_ms": {arm: round(sorted(times)[ceil(len(times) * .95) - 1], 3) if times else None
                              for arm, times in latencies.items()},
        })
    return comparison, review, key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="A new private output directory")
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--max-calls", type=int)
    parser.add_argument("--tokens-per-minute", type=int, default=7000)
    parser.add_argument("--requests-per-minute", type=int, default=10)
    args = parser.parse_args()
    path = Path(BASE_DIR) / "data" / "adaptive_behaviour_eval.json"
    rows = [row for row in json.loads(path.read_text(encoding="utf-8")) if row["id"] in CASES]
    cap = sum(len(row["steps"]) for row in rows)
    if args.output.exists() or min(args.tokens_per_minute, args.requests_per_minute) < 1:
        parser.error("Supply a new output directory and positive pacing limits.")
    if args.live and (args.max_calls is None or args.max_calls < cap):
        parser.error(f"Live comparison requires approval for up to {cap} requests.")
    try:
        with benchmark_slot() if args.live else nullcontext():
            if args.live:
                pace = Pacer(get_async_llm_client().chat.completions.create, max_calls=cap,
                             tokens_per_minute=args.tokens_per_minute, requests_per_minute=args.requests_per_minute)

                async def prepare():
                    await pace.prepare(2400)

                comparison, review, key = asyncio.run(evaluate(rows, create=pace, prepare=prepare))
                usage = {"attempts": pace.attempts, "rate_limited": pace.rate_limited, "stop_reason": pace.stop_reason}
            else:
                comparison, review, key = asyncio.run(evaluate(rows))
                usage = {"attempts": 0}
    except BatchStopped as error:
        parser.error(str(error))
    args.output.mkdir(mode=0o700)
    result = {"mode": "live" if args.live else "scripted_and_parameterised", "provider": usage, "cases": comparison}
    worksheet = {
        "scale": "0 = material issue, 1 = mixed, 2 = effective. Leave null when unobserved.",
        "guidance": "For semantic repetition, count repeated ideas even when phrasing differs. A persistent unresolved concern may justify revisiting it.",
        "pairs": review,
    }
    for name, content in (("results", result), ("worksheet", worksheet), ("key", key)):
        (args.output / f"{name}.json").write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
