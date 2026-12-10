"""Summarise observed voice timing and estimate costs from Sales Tutor telemetry logs."""

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
from statistics import mean, median

MARKER = "Tutor telemetry "
RATES = ("deepgram_second", "groq_input_token", "groq_output_token", "cartesia_character", "simli_second")


def read_events(lines):
    for line in lines:
        if MARKER in line:
            yield json.loads(line.split(MARKER, 1)[1])


def latency(values):
    values = sorted(values)
    return {
        "samples": len(values), "median_ms": round(median(values), 1) if values else None,
        "p95_ms": round(values[math.ceil(len(values) * 0.95) - 1], 1) if values else None,
    }


def cost(usage, prices):
    if not prices:
        return None
    return round(sum(value * prices[key] for key, value in usage.items() if key in prices), 8)


def provider_coverage(events):
    previous = defaultdict(list)
    for event in events:
        if event["event"] == "deepgram_session":
            usage = event.get("provider_seconds")
            if usage is None:
                usage = event["submitted_seconds"]
            previous[event.get("session")].append((event["started"], event["at"], "deepgram_second", usage))
        if event["event"] == "simli_session":
            usage = event["duration_ms"] / 1000
            previous[event.get("session")].append((event["at"] - usage, event["at"], "simli_second", usage))
    return previous


def shared_usage(usage, intervals, start, stop):
    for began, ended, key, units in intervals:
        overlap = min(ended, stop) - max(began, start)
        if overlap > 0:
            usage[key] += units * overlap / (ended - began)


def adaptive_report(events, browser, media, prices):
    by_action = defaultdict(list)
    conversations = set()
    for event in events:
        if event["event"] == "server_turn" and event.get("route") == "ADAPTIVE":
            by_action[event.get("action", "unknown")].append(event)
            if event.get("adaptive_conversation"):
                conversations.add(event["adaptive_conversation"])
    summary = {}
    for action, turns in sorted(by_action.items()):
        usage, statuses, models = Counter(), Counter(), Counter()
        response, interrupted, durations = [], [], []
        for turn in turns:
            metrics = turn["metrics"]
            durations.append(metrics["turn_ms"])
            statuses[turn["status"]] += 1
            if model := metrics.get("llm_model"):
                models[model] += 1
            usage.update({"groq_input_token": metrics.get("prompt_tokens", 0),
                          "groq_output_token": metrics.get("completion_tokens", 0),
                          "cartesia_character": metrics.get("tts_characters", 0)})
            sample = browser.get(turn.get("client_turn_id"), {})
            if "first_audio_ms" in sample:
                response.append(sample.get("speech_end_before_request_ms", 0) + sample["first_audio_ms"])
            if sample.get("output_ceased_ms", -1) >= sample.get("interrupted_ms", math.inf):
                interrupted.append(sample["output_ceased_ms"] - sample["interrupted_ms"])
            start = turn["started"]
            stop = max(turn["at"], start + sample.get("end_ms", 0) / 1000)
            shared_usage(usage, media.get(turn.get("session"), ()), start, stop)
        summary[action] = {
            "statuses": dict(statuses), "model_counts": dict(models), "usage": dict(usage), "estimated_cost": cost(usage, prices),
            "server_turn": latency(durations), "browser_response": latency(response), "browser_interruption": latency(interrupted),
        }
    return {"conversations": len(conversations), "actions": summary}


def report(events, prices):
    media = provider_coverage(events)
    browser = {event["client_turn_id"]: event for event in events
               if event["event"] == "browser_turn" and event.get("client_turn_id")}
    rounds = defaultdict(list)
    counters = Counter()
    for event in events:
        counters[event["event"]] += 1
        if event["event"] == "server_turn":
            metrics = event["metrics"]
            for key in ("retrieval_fallback", "tts_fallback", "turn_error"):
                if metrics.get(key):
                    counters[key] += 1
            if event.get("round"):
                rounds[(event["session"], event["round"])].append(event)
    mode_cost = defaultdict(list)
    summaries = []
    for (session, round_id), turns in rounds.items():
        turns.sort(key=lambda event: event["started"])
        scenario_usage = defaultdict(Counter)
        retry_usage = Counter()
        modes = set()
        for index, turn in enumerate(turns):
            scenario = turn.get("scenario")
            if not scenario:
                continue
            metrics, start = turn["metrics"], turn["started"]
            usage = Counter({
                "groq_input_token": metrics.get("prompt_tokens", 0),
                "groq_output_token": metrics.get("completion_tokens", 0),
                "cartesia_character": metrics.get("tts_characters", 0),
            })
            browser_turn = browser.get(turn.get("client_turn_id"), {})
            if browser_turn:
                modes.add(browser_turn.get("avatar", "rive"))
            stop = turns[index + 1]["started"] if index + 1 < len(turns) else max(
                turn["at"], start + browser_turn.get("end_ms", 0) / 1000,
            )
            shared_usage(usage, media[session], start, stop)
            scenario_usage[scenario].update(usage)
            if (turn.get("attempt") or 0) > 1:
                retry_usage.update(usage)
        total = Counter()
        for usage in scenario_usage.values():
            total.update(usage)
        completed = turns[-1].get("phase") == "complete"
        # Include the final completion reply in round usage.
        if completed:
            tail = turns[-1]["metrics"]
            usage = Counter({"cartesia_character": tail.get("tts_characters", 0)})
            stop = max(turns[-1]["at"], turns[-1]["started"] +
                       browser.get(turns[-1].get("client_turn_id"), {}).get("end_ms", 0) / 1000)
            shared_usage(usage, media[session], turns[-1]["started"], stop)
            total.update(usage)
        mode = next(iter(modes)) if len(modes) == 1 else "mixed" if modes else "unknown"
        estimated_cost = cost(total, prices)
        if completed and estimated_cost is not None and mode in ("rive", "simli"):
            mode_cost[mode].append(estimated_cost)
        summaries.append({
            "round_id": round_id, "completed": completed, "avatar": mode,
            "usage": dict(total), "estimated_cost": estimated_cost,
            "retry_usage": dict(retry_usage), "estimated_retry_cost": cost(retry_usage, prices),
            "scenarios": {key: {"usage": dict(value), "estimated_cost": cost(value, prices)}
                          for key, value in scenario_usage.items()},
        })
    replies = [event for event in events if event["event"] == "browser_turn"]
    response = [event["speech_end_before_request_ms"] + event["first_audio_ms"] for event in replies
                if "speech_end_before_request_ms" in event and "first_audio_ms" in event]
    interruption = [event["output_ceased_ms"] - event["interrupted_ms"] for event in replies
                    if "output_ceased_ms" in event and event["output_ceased_ms"] >= event.get("interrupted_ms", math.inf)]
    averages = {mode: mean(mode_cost[mode]) if mode_cost[mode] else None for mode in ("rive", "simli")}
    return {
        "voice_response": latency(response), "interruption": latency(interruption),
        "request_to_audio": latency([event["first_audio_ms"] for event in replies if "first_audio_ms" in event]),
        "events": dict(counters), "unpriced_units": sorted(set(RATES) - prices.keys()),
        "adaptive_roleplay": adaptive_report(events, browser, media, prices),
        "practice_rounds": summaries, "mean_completed_cost_by_avatar": averages,
        "simli_minus_rive": averages["simli"] - averages["rive"] if all(x is not None for x in averages.values()) else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--prices", type=Path, help="JSON mapping usage units to prices in one currency")
    args = parser.parse_args()
    prices = json.loads(args.prices.read_text()) if args.prices else {}
    if set(prices) - set(RATES) or any(
        type(value) not in (int, float) or not math.isfinite(value) or value < 0 for value in prices.values()
    ):
        parser.error("Supply finite non-negative prices using the documented units")
    with args.log.open() as log:
        print(json.dumps(report(list(read_events(log)), prices), indent=2))


if __name__ == "__main__":
    main()
