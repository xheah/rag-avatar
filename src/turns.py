"""Turn lifecycle and transport events shared by both chat endpoints."""

import asyncio
from contextlib import aclosing
import logging
from time import perf_counter
from uuid import uuid4

from groq import APIConnectionError, APIStatusError, APITimeoutError, RateLimitError

from src.llm.tutor import InvalidAssessment
from src.speech import SpeechBatch, speak
from src.tutor import TurnAction, tutor_events
from src.utils.state import app_state

logger = logging.getLogger("uvicorn.error").getChild("sales_tutor")
MAX_ACTIVE_TURNS = 24
active_turns = 0


class TurnConflict(ValueError):
    pass


def turn_error(error: Exception) -> str:
    if isinstance(error, RateLimitError):
        return "The tutor is busy. Try again in a moment."
    if isinstance(error, (APITimeoutError, TimeoutError)):
        return "The tutor took too long. Try sending your reply again."
    if isinstance(error, InvalidAssessment):
        return "I couldn’t score that answer reliably. Try again and I’ll use the same scenario."
    if isinstance(error, TurnConflict):
        return "That reply no longer matches this turn. Send it as a new reply."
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
):
    global active_turns
    trace = uuid4().hex
    if active_turns >= MAX_ACTIVE_TURNS:
        yield {"type": "error", "message": "The tutor is busy. Try again in a moment."}
        yield {"type": "done", "trace_id": trace, "status": "error", "server_metrics": {}}
        return

    active_turns += 1
    started = perf_counter()
    canceled = app_state.start_turn(session_id)
    output: asyncio.Queue = asyncio.Queue(maxsize=96)
    metrics: dict = {}
    route = "RAG"

    async def produce():
        nonlocal route
        speech_input: asyncio.Queue = asyncio.Queue(maxsize=64)
        speech = asyncio.create_task(
            speak(speech_input, output.put, metrics, video_audio=video_audio)
        ) if audio else None
        batch = SpeechBatch()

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
            if speech and not speech.done():
                for complete in batch.add(value):
                    offer_speech(complete)

        try:
            replay = app_state.get_replay(session_id, turn_id)
            if replay:
                previous_action, previous_query, result = replay
                if (action, query) != (previous_action, previous_query):
                    raise TurnConflict()
                route = result["route"]
                metrics["replayed"] = True
                await publish_text(result["text"])
            else:
                result = {"text": "", "explanation": None, "quiz": None}
                next_progress = app_state.get_quiz_progress(session_id)
                history = app_state.get_history(session_id)
                async with aclosing(tutor_events(query, action, next_progress, history, metrics)) as events:
                    async for event in events:
                        match event["type"]:
                            case "chunk":
                                result["text"] += event["content"]
                                await publish_text(event["content"])
                            case "outcome":
                                next_progress, route = event["progress"], event["route"]
                            case "evaluating":
                                await output.put(event)
                            case "explanation" | "quiz":
                                result[event["type"]] = event["content"]
                if not result["text"].strip():
                    raise ValueError("Empty tutor response")
                result["route"] = route
                if not app_state.commit_turn(session_id, canceled, turn_id, action, query, next_progress, result):
                    return

            metrics["t_llm_done"] = perf_counter() - started
            for kind in ("quiz", "explanation"):
                if result[kind] is not None:
                    await output.put({"type": kind, "content": result[kind]})

            if speech and not speech.done():
                if batch.pending.strip():
                    offer_speech(batch.pending)
                offer_speech(None)
                await asyncio.gather(speech, return_exceptions=True)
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
            logger.warning("Tutor turn failed trace=%s error=%s", trace, type(error).__name__)
            await output.put({"type": "error", "message": turn_error(error)})
        finally:
            for task in (work, interrupt):
                if not task.done():
                    task.cancel()
            await asyncio.gather(work, interrupt, return_exceptions=True)
        metrics["turn_ms"] = round((perf_counter() - started) * 1000, 1)
        logger.info("Tutor turn trace=%s route=%s status=%s metrics=%s", trace, route, status, metrics)
        await output.put({"type": "done", "status": status, "route": route, "trace_id": trace, "server_metrics": metrics})

    orchestrator = asyncio.create_task(orchestrate())
    try:
        while True:
            event = await output.get()
            if event["type"] == "done":
                yield event
                break
            if not canceled.is_set():
                yield {**event, "trace_id": trace}
    finally:
        if not orchestrator.done():
            canceled.set()
            orchestrator.cancel()
        try:
            await asyncio.gather(orchestrator, return_exceptions=True)
        finally:
            # A disconnected SSE client can cancel the cleanup await as well.
            active_turns -= 1
