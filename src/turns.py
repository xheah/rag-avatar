"""Turn lifecycle and transport events shared by both chat endpoints."""

import asyncio
from contextlib import aclosing
import logging
from time import perf_counter, time
from uuid import uuid4

from groq import APIConnectionError, APIStatusError, APITimeoutError, RateLimitError

from src import practice_store
from src.adaptive import service as adaptive_service, store as adaptive_store
from src.adaptive.assessment import AssessmentUnavailable
from src.llm.diagnostics import provider_error
from src.presentation import AvatarId, Language, voice_for
from src.telemetry import emit as telemetry
from src.speech import SpeechBatch, speak
from src.tutor import TurnAction, choose_action, practice_state_key, tutor_events
from src.utils.state import app_state

logger = logging.getLogger("uvicorn.error").getChild("sales_tutor")
MAX_ACTIVE_TURNS = 24
active_turns = 0


class TurnConflict(ValueError):
    pass


def turn_error(error: Exception) -> str:
    if practice_store.is_busy(error):
        return "Practice storage is busy. Try the same action again shortly."
    if isinstance(error, RateLimitError):
        return "The tutor is busy. Try again in a moment."
    if isinstance(error, (APITimeoutError, TimeoutError)):
        return "The tutor took too long. Try sending your reply again."
    if isinstance(error, TurnConflict):
        return "That reply no longer matches this turn. Send it as a new reply."
    if isinstance(error, adaptive_store.Conflict):
        return "This role-play has moved on. Review the current turn before replying."
    if isinstance(error, AssessmentUnavailable):
        return "Nathan couldn’t complete the coaching review. Your conversation is saved. Try Get coaching again."
    if isinstance(error, (APIConnectionError, APIStatusError)):
        return "The tutor service is temporarily unavailable. Try again shortly."
    return "The tutor couldn’t reply. Please try again."


async def turn_events(
    query: str,
    session_id: str,
    *,
    action: TurnAction = "auto",
    audio: bool = False,
    turn_id: str | None = None,
    video_audio: bool = False,
    expected_practice: str | None = None,
    ignore_saved_practice: bool = False,
    adaptive: adaptive_service.Command | None = None,
    language: Language = "en",
    avatar_id: AvatarId | None = None,
):
    global active_turns
    trace = uuid4().hex
    if active_turns >= MAX_ACTIVE_TURNS:
        yield {"type": "error", "message": "The tutor is busy. Try again in a moment."}
        yield {"type": "done", "trace_id": trace, "status": "error", "server_metrics": {}}
        return

    active_turns += 1
    started = perf_counter()
    canceled = app_state.start_turn(session_id, turn_id)
    output: asyncio.Queue = asyncio.Queue(maxsize=96)
    metrics: dict = {"turn_started": started}
    wall_started = time()
    context = {"language": language}
    route = "RAG"
    media_tags = {}

    async def produce():
        nonlocal route
        speech_input: asyncio.Queue = asyncio.Queue(maxsize=64)
        speech = None
        batch = SpeechBatch(language)

        def start_speech():
            nonlocal speech
            if audio and speech is None:
                speech = asyncio.create_task(speak(
                    speech_input, output.put, metrics, video_audio=video_audio,
                    language=language, voice_id=voice_for(language, avatar_id),
                ))

        def offer_speech(text):
            if not speech or speech.done():
                return
            try:
                speech_input.put_nowait(text)
            except asyncio.QueueFull:
                # A stalled speech consumer cannot block readable text.
                speech.cancel()
                metrics["tts_backlog"] = True

        async def publish_text(value: str):
            if "t_first_token" not in metrics and value.strip():
                metrics["t_first_token"] = perf_counter() - started
            await output.put({"type": "chunk", "format": "text", "content": value})
            start_speech()
            if speech and not speech.done():
                for complete in batch.add(value):
                    offer_speech(complete)

        async def finish_speech():
            if speech and not speech.done():
                if batch.pending.strip():
                    offer_speech(batch.pending)
                offer_speech(None)
                await asyncio.gather(speech, return_exceptions=True)

        try:
            if adaptive is not None:
                route = "ADAPTIVE"
                media_tags.update(client_turn_id=turn_id, conversation_id=adaptive.conversation_id)
                context.update(adaptive_conversation=adaptive.conversation_id, action=adaptive.operation)
                if adaptive.operation == "assess":
                    await output.put({"type": "evaluating"})
                public, reply = await adaptive_service.run(session_id, adaptive, turn_id, query, metrics, canceled, language)
                media_tags["revision"] = public["revision"]
                context.update(adaptive_difficulty=public["difficulty"], scenario=public["scenario"]["id"],
                               adaptive_termination=public["termination"])
                await output.put({"type": "adaptive", "content": public})
                if reply:
                    await publish_text(reply)
                metrics["t_llm_done"] = perf_counter() - started
                await finish_speech()
                return
            durable = practice_store.replay(session_id, turn_id)
            if durable and not durable[1]:
                raise TurnConflict()
            replay = durable[0] if durable else app_state.get_replay(session_id, turn_id)
            if replay:
                previous_action, previous_query, result = replay
                if (action, query, language) != (previous_action, previous_query, result.get("language", "en")):
                    raise TurnConflict()
                route = result["route"]
                metrics["replayed"] = True
                await publish_text(result["text"])
            else:
                result = {"text": "", "explanation": None, "quiz": None, "language": language}
                revision, previous_progress = app_state.practice_snapshot(session_id)
                next_progress = previous_progress
                attempt = None
                pending_coaching = []
                history = app_state.get_history(session_id)
                routing_progress = None if ignore_saved_practice and not expected_practice else previous_progress
                resolved_action = choose_action(action, query, routing_progress)
                if expected_practice and resolved_action not in {"ask", "start"} and (
                    expected_practice != practice_state_key(previous_progress)
                ):
                    raise TurnConflict()
                if resolved_action != "answer":
                    start_speech()
                if previous_progress and resolved_action != "ask":
                    context.update(round=previous_progress.round_id, scenario=previous_progress.active_id,
                                   attempt=previous_progress.attempt_number, action=resolved_action)
                async with aclosing(tutor_events(query, resolved_action, next_progress, history, metrics, language)) as events:
                    async for event in events:
                        match event["type"]:
                            case "chunk":
                                result["text"] += event["content"]
                                if resolved_action == "answer":
                                    pending_coaching.append(event["content"])
                                else:
                                    await publish_text(event["content"])
                            case "outcome":
                                next_progress, route = event["progress"], event["route"]
                                attempt = event.get("attempt")
                            case "evaluating":
                                await output.put(event)
                            case "explanation" | "quiz":
                                result[event["type"]] = event["content"]
                if not result["text"].strip():
                    raise ValueError("Empty tutor response")
                result["route"] = route
                if not app_state.commit_turn(
                    session_id, canceled, turn_id, action, query, next_progress, result,
                    expected_revision=revision, previous_progress=previous_progress, attempt=attempt,
                    resolved_action=resolved_action,
                ):
                    if not canceled.is_set():
                        raise TurnConflict()
                    return
                if result["quiz"] and resolved_action in {"start", "next", "retry"}:
                    quiz = result["quiz"]
                    context.update(round=quiz["round_id"], scenario=quiz["scenario_id"],
                                   attempt=quiz["attempt_number"], action=resolved_action, phase=quiz["phase"])
                for text in pending_coaching:
                    await publish_text(text)

            metrics["t_llm_done"] = perf_counter() - started
            for kind in ("quiz", "explanation"):
                if result[kind] is not None:
                    await output.put({"type": kind, "content": result[kind]})

            await finish_speech()
        finally:
            if speech:
                if not speech.done():
                    speech.cancel()
                await asyncio.gather(speech, return_exceptions=True)

    async def orchestrate():
        work = asyncio.create_task(produce())
        interrupt = asyncio.create_task(canceled.wait())
        status = "complete"
        try:
            await asyncio.wait((work, interrupt), return_when=asyncio.FIRST_COMPLETED)
            if canceled.is_set():
                status = "canceled"
            else:
                await work
        except Exception as error:
            status = "error"
            metrics["turn_error"] = type(error).__name__
            if isinstance(error, APIStatusError):
                metrics["groq_error"] = provider_error(error)
            logger.warning("Tutor turn failed trace=%s error=%s", trace, type(error).__name__)
            event = {"type": "error", "message": turn_error(error)}
            if isinstance(error, TurnConflict):
                event["code"] = "practice_conflict"
            if isinstance(error, adaptive_store.Conflict):
                event["code"] = "adaptive_conflict"
            if isinstance(error, AssessmentUnavailable):
                event["code"] = "adaptive_assessment_unavailable"
            await output.put(event)
        finally:
            for task in (work, interrupt):
                if not task.done():
                    task.cancel()
            await asyncio.gather(work, interrupt, return_exceptions=True)
        report(status)
        await output.put({"type": "done", "status": status, "route": route, "trace_id": trace, "server_metrics": metrics})

    reported = False

    def report(status):
        nonlocal reported
        if reported:
            return
        reported = True
        metrics.pop("turn_started", None)
        metrics["turn_ms"] = round((perf_counter() - started) * 1000, 1)
        telemetry("server_turn", session_id=session_id, trace_id=trace, client_turn_id=turn_id, started=wall_started,
                  status=status, route=route, metrics=metrics, **context)

    orchestrator = asyncio.create_task(orchestrate())
    try:
        while True:
            event = await output.get()
            if event["type"] == "done":
                yield {**event, **media_tags}
                break
            if not canceled.is_set():
                yield {**event, **media_tags, "trace_id": trace}
    finally:
        if not orchestrator.done():
            canceled.set()
            orchestrator.cancel()
        try:
            await asyncio.gather(orchestrator, return_exceptions=True)
        finally:
            # A disconnected SSE client can cancel the cleanup await as well.
            active_turns -= 1
            report("disconnected")
