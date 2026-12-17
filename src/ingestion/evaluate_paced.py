"""Run the existing synthetic live evaluators in one paced, capped batch."""

import argparse
import asyncio
from collections import Counter, deque
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import gettempdir
from time import monotonic

from groq import RateLimitError

from src.adaptive.service import END_REQUEST
from src.config import BASE_DIR, get_async_llm_client
from src.ingestion import evaluate_adaptive, evaluate_answers, evaluate_grades
from src.llm.diagnostics import provider_error

MAX_DESKTOP_CALLS = 186
INTERRUPTED = {"RateLimitError", "BatchStopped"}


class BatchStopped(RuntimeError):
    """The remaining provider calls cannot run inside the batch constraints."""

@contextmanager
def benchmark_slot():
    """Share one local Groq benchmark slot for this workspace."""
    identity = sha256(BASE_DIR.encode()).hexdigest()[:16]
    path = Path(gettempdir()) / f"sales-tutor-groq-{os.getuid()}-{identity}.lock"
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BatchStopped("A Groq benchmark is already running in this workspace.") from None
        yield
    finally:
        os.close(descriptor)


class Pacer:
    def __init__(self, create, *, max_calls, tokens_per_minute, requests_per_minute=10, progress=None):
        self.create = create
        self.max_calls = max_calls
        self.tokens_per_minute = tokens_per_minute
        self.requests_per_minute = requests_per_minute
        self.reservations = deque()
        self.attempts = 0
        self.rate_limited = 0
        self.last_rate_limit = None
        self.wait_seconds = 0.0
        self.resume_at = 0.0
        self.stop_reason = None
        self.prepared = False
        self.progress = progress

    async def wait_for_capacity(self, estimate):
        if estimate > self.tokens_per_minute:
            self.stop_reason = "request_exceeds_token_window"
        while not self.stop_reason:
            now = monotonic()
            while self.reservations and self.reservations[0][0] <= now - 62:
                self.reservations.popleft()
            wait = self.resume_at - now
            if self.reservations and (
                len(self.reservations) >= self.requests_per_minute
                or sum(entry[1] for entry in self.reservations) + estimate > self.tokens_per_minute
            ):
                wait = max(wait, self.reservations[0][0] + 62 - now)
            if wait <= 0:
                return
            await asyncio.sleep(wait)
            self.wait_seconds += monotonic() - now

    async def prepare(self, estimate):
        # Wait outside the learner-facing model deadlines used by these runners.
        await self.wait_for_capacity(estimate)
        self.prepared = True

    async def __call__(self, **request):
        if self.stop_reason:
            raise BatchStopped(self.stop_reason)
        if self.attempts >= self.max_calls:
            self.stop_reason = "request_ceiling"
            raise BatchStopped(self.stop_reason)
        # Reserve for both the prompt and configured output ceiling. Use the
        # provider's actual total when it is already available on the response.
        prompt_size = len(json.dumps(request.get("messages", []), ensure_ascii=False).encode())
        estimate = (prompt_size + 2) // 3 + (request.get("max_completion_tokens") or request.get("max_tokens") or 0)
        if not self.prepared:
            await self.wait_for_capacity(estimate)
        self.prepared = False
        if self.stop_reason:
            raise BatchStopped(self.stop_reason)
        if estimate > self.tokens_per_minute:
            self.stop_reason = "request_exceeds_token_window"
            raise BatchStopped(self.stop_reason)

        reservation = [monotonic(), estimate]
        self.reservations.append(reservation)
        self.attempts += 1
        if self.progress:
            self.progress(self)
        try:
            result = await self.create(**request)
        except RateLimitError as error:
            self.rate_limited += 1
            self.last_rate_limit = provider_error(error)["quota"]
            try:
                wait = float(error.response.headers.get("retry-after", "62"))
            except ValueError:
                wait = 62
            if self.rate_limited >= 2 or wait > 120 or error.response.headers.get("x-ratelimit-remaining-requests") == "0":
                self.stop_reason = "provider_rate_limit"
            else:
                self.resume_at = monotonic() + max(62, wait)
            if self.progress:
                self.progress(self)
            raise

        usage = getattr(result, "usage", None)
        if usage and usage.total_tokens is not None:
            reservation[1] = usage.total_tokens
        return result


def read_progress(previous):
    progress = json.loads((previous / "progress.json").read_text(encoding="utf-8"))
    attempts = progress["attempts"] + progress.get("prior_attempts", 0)
    ceiling = progress.get("ceiling", MAX_DESKTOP_CALLS)
    if (ceiling not in {60, MAX_DESKTOP_CALLS} or progress["stop_reason"] != "provider_rate_limit"
            or type(attempts) is not int or not 0 < attempts < ceiling):
        raise BatchStopped("The earlier run has no valid remaining request allocation.")
    return progress["batch"], attempts, ceiling


def resume_adaptive(previous, roleplay):
    """Find the interrupted fixture sequences and preserve the earlier request count."""
    batch, attempts, _ = read_progress(previous)
    if batch != "adaptive-fixture":
        raise BatchStopped("The earlier run must have stopped during the adaptive fixture.")
    report = json.loads((previous / "adaptive-fixture.json").read_text(encoding="utf-8"))
    interrupted = {row["id"] for row in report["case_results"] if INTERRUPTED.intersection(row["issues"])}
    remaining = [row for row in roleplay if row["id"] in interrupted]
    if not remaining or len(remaining) != len(interrupted):
        raise BatchStopped("The interrupted cases do not match the current adaptive fixture.")
    return remaining, attempts


def resume_grading(previous, name):
    report = json.loads((previous / f"{name}.json").read_text(encoding="utf-8"))
    if report["grading_prompt_version"] != evaluate_grades.GRADING_PROMPT_VERSION:
        raise BatchStopped("The interrupted grading run used a different grading version.")
    return {
        row["case"]: sum(outcome == "unattempted" or (feedback or {}).get("error") == "RateLimitError"
                         for outcome, feedback in zip(row["outcomes"], row["feedback_runs"], strict=True))
        for row in report["case_results"]
    }


def resume_answers(previous, name, questions):
    report = json.loads((previous / f"{name}.json").read_text(encoding="utf-8"))
    completed = {row["id"]: row for row in report["cases"] if row.get("error") not in INTERRUPTED}
    remaining = [row for row in questions if row.get("id", row["question"]) not in completed]
    return remaining, completed


def merge_answers(report, completed, questions):
    cases = completed | {row["id"]: row for row in report["cases"]}
    report["cases"] = [cases[row.get("id", row["question"])] for row in questions]
    usage = Counter()
    for row in report["cases"]:
        usage.update(row["usage"])
    report["usage"] = dict(usage)
    report["provider_or_output_errors"] = sum("error" in row for row in report["cases"])


async def run(output, tokens_per_minute, *, requests_per_minute=10, resume_after=None, grading_only=False):
    data = Path(BASE_DIR) / "data"

    def load(name):
        return json.loads((data / f"{name}.json").read_text(encoding="utf-8"))

    roleplay = load("adaptive_behaviour_eval")
    earlier_attempts = 0
    batches = []
    resume_batch = None
    completed_answers = {}
    questions = load("playbook_challenge_eval")
    ceiling = 60 if grading_only else MAX_DESKTOP_CALLS
    if resume_after:
        resume_batch, earlier_attempts, ceiling = read_progress(resume_after)
        if resume_batch == "adaptive-fixture":
            roleplay, earlier_attempts = resume_adaptive(resume_after, roleplay)
        elif resume_batch not in {"grading-original", "grading-challenge", *(f"ask-{approach}" for approach in evaluate_answers.APPROACHES)}:
            raise BatchStopped("The earlier progress names an unknown stage.")
    if resume_batch in {None, "grading-original", "grading-challenge"}:
        for name, dataset, repeats in (
            ("grading-original", "eval_qa_dataset", 1), ("grading-challenge", "grading_challenge_eval", 3),
        ):
            if name == "grading-original" and resume_batch == "grading-challenge":
                continue
            rows = load(dataset)
            options = {}
            cap = len(rows) * repeats
            if name == resume_batch:
                remaining = resume_grading(resume_after, name)
                cap = sum(remaining.values())
                options["remaining_repeats"] = remaining
            batches.append((name, cap, evaluate_grades.evaluate, (rows, repeats), options))
    if ceiling != 60:
        if resume_batch is None or not resume_batch.startswith("ask-"):
            buyer_calls = sum(not END_REQUEST.fullmatch(step["text"]) for row in roleplay for step in row["steps"])
            batches.append(("adaptive-fixture", buyer_calls, evaluate_adaptive.evaluate, (roleplay,), {"live": True}))
        ask_start = evaluate_answers.APPROACHES.index(resume_batch.removeprefix("ask-")) if resume_batch and resume_batch.startswith("ask-") else 0
        for approach in evaluate_answers.APPROACHES[ask_start:]:
            name = f"ask-{approach}"
            rows = questions
            if name == resume_batch:
                rows, completed_answers = resume_answers(resume_after, name, questions)
            cap = len(rows) * (2 if approach in {"llm-select", "llm-verify"} else 1)
            batches.append((name, cap, evaluate_answers.evaluate, (rows, approach), {}))
    if not resume_after and sum(batch[1] for batch in batches) > ceiling:
        raise BatchStopped(f"The current fixtures exceed the {ceiling}-request desktop ceiling.")
    allowance = ceiling - earlier_attempts

    completions = get_async_llm_client().chat.completions
    original_create = completions.create
    def write_progress(pace):
        temporary = output / ".progress.json"
        temporary.write_text(json.dumps({
            "batch": name, "attempts": pace.attempts, "rate_limited": pace.rate_limited,
            "stop_reason": pace.stop_reason, "prior_attempts": earlier_attempts, "ceiling": ceiling,
            "last_rate_limit": pace.last_rate_limit,
        }, indent=2), encoding="utf-8")
        temporary.replace(output / "progress.json")

    pace = Pacer(original_create, max_calls=allowance, tokens_per_minute=tokens_per_minute,
                 requests_per_minute=requests_per_minute, progress=write_progress)
    async def before_grade():
        await pace.prepare(5500)

    async def before_buyer():
        await pace.prepare(3500)

    output.mkdir(mode=0o700)
    completions.create = pace
    try:
        for name, cap, evaluate, args, options in batches:
            print(f"Starting {name}, up to {cap} requests", flush=True)
            before, limited, wait = pace.attempts, pace.rate_limited, pace.wait_seconds
            pace.max_calls = min(allowance, before + cap)
            if evaluate is evaluate_grades.evaluate:
                options["before_request"] = before_grade
                options["capture_feedback"] = True
            elif evaluate is evaluate_adaptive.evaluate:
                options["before_request"] = before_buyer
            elif evaluate is evaluate_answers.evaluate:
                options["pacing_wait"] = lambda: pace.wait_seconds
            result = await evaluate(*args, **options)
            if name == resume_batch and completed_answers:
                merge_answers(result, completed_answers, questions)
            result["pacing"] = {
                "attempts": pace.attempts - before, "rate_limited": pace.rate_limited - limited,
                "wait_seconds": round(pace.wait_seconds - wait, 2), "stop_reason": pace.stop_reason,
                "evaluator_elapsed_includes_pacing": evaluate is evaluate_answers.evaluate,
            }
            (output / f"{name}.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
            write_progress(pace)
            print(f"Saved {name}: {pace.attempts - before} attempts", flush=True)
            if pace.stop_reason:
                print(f"Stopped: {pace.stop_reason}", flush=True)
                return 1
    finally:
        completions.create = original_create
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="A new private output directory")
    parser.add_argument("--tokens-per-minute", type=int, default=7000)
    parser.add_argument("--requests-per-minute", type=int, default=10)
    parser.add_argument("--expect-prompt-version", help="Verify the local grader version before opening the provider client")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--resume-after", type=Path, help="Prior paced batch stopped by a provider limit")
    selection.add_argument("--grading-only", action="store_true", help="Run both grading suites, at most 60 requests")
    args = parser.parse_args()
    if args.expect_prompt_version and args.expect_prompt_version != evaluate_grades.GRADING_PROMPT_VERSION:
        parser.error(f"Loaded {evaluate_grades.GRADING_PROMPT_VERSION}, expected {args.expect_prompt_version}.")
    if args.output.exists() or min(args.tokens_per_minute, args.requests_per_minute) < 1:
        parser.error("Supply a new output directory and positive pacing limits.")
    try:
        with benchmark_slot():
            return asyncio.run(run(args.output, args.tokens_per_minute, requests_per_minute=args.requests_per_minute,
                                   resume_after=args.resume_after, grading_only=args.grading_only))
    except BatchStopped as error:
        parser.error(str(error))


if __name__ == "__main__":
    raise SystemExit(main())
