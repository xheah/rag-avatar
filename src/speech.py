import asyncio
from contextlib import suppress
import json
import logging
import os
import re
from time import perf_counter
from uuid import uuid4

import websockets

from src.config import CARTESIA_MODEL
from src.presentation import Language, voice_for

logger = logging.getLogger(__name__)
SENTENCE = re.compile(r"[.!?](?:\s|$)|[。！？\n]")
SCORE_PREFIX = re.compile(r"^(\s*Score:\s*)(\d{1,3})%", re.IGNORECASE)
PROVIDER_ERROR_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}")


class CartesiaResponseError(RuntimeError):
    """Cartesia rejected a generation on an open socket."""


class SpeechBatch:
    def __init__(self, language: Language = "en"):
        self.language = language
        self.pending = ""
        self.started = False

    def add(self, text: str):
        self.pending += text
        limit = 105 if self.started else 48
        while self.pending:
            sentence = SENTENCE.search(self.pending)
            if sentence and sentence.end() <= limit + 28:
                end = sentence.end()
            elif len(self.pending) >= limit:
                end = self.pending.rfind(" ", 0, limit + 1) + 1
                if not end and self.language == "zh":
                    end = limit
                if not end:
                    break
            else:
                break
            ready, self.pending = self.pending[:end], self.pending[end:]
            if ready.strip():
                self.started = True
                limit = 105
                yield ready


async def speak(
    text_queue: asyncio.Queue, emit, metrics: dict, *, video_audio: bool = False,
    language: Language = "en", voice_id: str | None = None,
):
    key = os.getenv("CARTESIA_API_KEY")
    if not key:
        metrics["tts_fallback"] = "missing_key"
        await emit({"type": "audio_unavailable"})
        return
    version = os.getenv("CARTESIA_VERSION", "2026-03-01")
    try:
        sample_rate = 16000 if video_audio else int(os.getenv("TUTOR_AUDIO_SAMPLE_RATE", "44100"))
    except ValueError:
        sample_rate = None
    encoding = "pcm_s16le" if video_audio else os.getenv("TUTOR_AUDIO_ENCODING", "pcm_f32le")
    if sample_rate not in (16000, 22050, 24000, 44100, 48000) or encoding not in ("pcm_f32le", "pcm_s16le"):
        metrics["tts_fallback"] = "invalid_format"
        logger.error("Invalid speech audio format configuration")
        await emit({"type": "audio_unavailable"})
        return
    metrics["tts_model"] = CARTESIA_MODEL
    voice_id = voice_id or voice_for(language, None)
    # The avatar can animate from PCM when Mandarin word timings are requested.
    timing = {"add_timestamps": True}
    if language == "en":
        timing["add_phoneme_timestamps"] = True
    context_id = str(uuid4())
    connect_start = perf_counter()
    sent_at = None
    synthesis_finished = False

    try:
        async with websockets.connect(
            f"wss://api.cartesia.ai/tts/websocket?cartesia_version={version}",
            additional_headers={"X-API-Key": key}, open_timeout=3, close_timeout=1,
        ) as socket:
            metrics["tts_connect_ms"] = round(1000 * (perf_counter() - connect_start), 1)

            async def send():
                nonlocal sent_at
                while True:
                    batch = await text_queue.get()
                    if sent_at is None:
                        sent_at = perf_counter()
                    transcript = SCORE_PREFIX.sub(
                        lambda match: f"{match[1]}{'zero' if match[2] == '0' else match[2]} percent",
                        batch or "",
                    )
                    await socket.send(json.dumps({
                        "context_id": context_id, "model_id": CARTESIA_MODEL, "transcript": transcript,
                        "language": language,
                        "voice": {"mode": "id", "id": voice_id},
                        "output_format": {"container": "raw", "encoding": encoding, "sample_rate": sample_rate},
                        **timing, "continue": batch is not None,
                    }))
                    if batch is None:
                        return
                    metrics["tts_characters"] = metrics.get("tts_characters", 0) + len(transcript)

            async def receive():
                nonlocal synthesis_finished
                async for packet in socket:
                    event = json.loads(packet)
                    if event.get("context_id", context_id) != context_id:
                        continue
                    match event.get("type"):
                        case "chunk" if event.get("data"):
                            if "tts_first_pcm_ms" not in metrics:
                                metrics["tts_usable_ms"] = round(1000 * (perf_counter() - metrics.get("turn_started", connect_start)), 1)
                                metrics["tts_first_pcm_ms"] = round(1000 * (perf_counter() - (sent_at or connect_start)), 1)
                            await emit({
                                "type": "audio_chunk", "content": event["data"],
                                "sample_rate": sample_rate, "encoding": encoding,
                            })
                        case "phoneme_timestamps" if event.get("phoneme_timestamps"):
                            await emit({"type": "phoneme_timestamps", "content": event["phoneme_timestamps"]})
                        case "timestamps" if event.get("word_timestamps"):
                            await emit({"type": "word_timestamps", "content": event["word_timestamps"]})
                        case "done":
                            synthesis_finished = True
                            return
                        case "error":
                            code, status = event.get("error_code"), event.get("status_code")
                            if isinstance(code, str) and PROVIDER_ERROR_CODE.fullmatch(code):
                                metrics["tts_provider_code"] = code
                            if type(status) is int and 400 <= status < 600:
                                metrics["tts_provider_status"] = status
                            raise CartesiaResponseError()

            sender, receiver = asyncio.create_task(send()), asyncio.create_task(receive())
            try:
                try:
                    finished, _ = await asyncio.wait((sender, receiver), return_when=asyncio.FIRST_COMPLETED)
                    if sender in finished:
                        await sender
                        await asyncio.wait_for(receiver, timeout=8)
                    else:
                        await receiver
                finally:
                    for task in (sender, receiver):
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(sender, receiver, return_exceptions=True)
            except asyncio.CancelledError:
                if sent_at is not None and not synthesis_finished:
                    with suppress(Exception):
                        await asyncio.wait_for(socket.send(json.dumps({"context_id": context_id, "cancel": True})), 0.25)
                        metrics["tts_context_canceled"] = True
                raise
            if "tts_first_pcm_ms" not in metrics:
                metrics["tts_fallback"] = "no_audio"
                await emit({"type": "audio_unavailable"})
            elif not synthesis_finished:
                metrics["tts_fallback"] = "incomplete_audio"
                logger.warning("Speech synthesis stream closed before completion")
                await emit({"type": "audio_unavailable"})
    except Exception as error:
        metrics["tts_fallback"] = type(error).__name__
        logger.warning(
            "Speech synthesis stopped: %s language=%s provider_status=%s provider_code=%s",
            type(error).__name__, language, metrics.get("tts_provider_status"), metrics.get("tts_provider_code"),
        )
        await emit({"type": "audio_unavailable"})
