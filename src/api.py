import asyncio
from contextlib import aclosing, asynccontextmanager
import json
import logging
import os
from pathlib import Path
import sqlite3
from time import monotonic, time
from typing import Annotated, Literal

import av
import httpx
from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.requests import ClientDisconnect
import websockets

from src import practice_store
from src.adaptive import scenarios as adaptive_scenarios, store as adaptive_store
from src.adaptive.assessment import PROMPT_VERSION as ADAPTIVE_ASSESSOR_VERSION
from src.adaptive.service import Command as AdaptiveCommand
from src.access import COOKIE, GUEST_LIFETIME, guest_secret, limit_requests, read_guest, session_key, sign_guest
from src.config import BASE_DIR, STT_ENDPOINT_MS
from src.presentation import DEFAULT_AVATAR, AvatarId, Language, video_avatars, voice_for
from src.rubric import GRADING_PROMPT_VERSION, configured_weights
from src.speech import speak
from src.telemetry import emit as telemetry
from src.tutor import TurnAction, practice_plan, public_feedback, public_progress, scenarios
from src.turns import turn_events
from src.utils.state import QuizProgress, app_state
from src.vectorstore.playbook import load_playbook

logger = logging.getLogger("uvicorn.error").getChild("sales_tutor")
ROOT = Path(BASE_DIR)
STATIC = ROOT / "src" / "static"
FRONTEND = ROOT / "frontend" / "dist"
PUBLIC_ASSETS = frozenset(json.loads((FRONTEND.parent / "runtime-assets.json").read_text(encoding="utf-8")))
IDENTIFIER = r"^[A-Za-z0-9_-]+$"
SessionId = Annotated[str, Field(min_length=1, max_length=96, pattern=IDENTIFIER)]
Duration = Annotated[float, Field(ge=0, le=300_000, allow_inf_nan=False)]
PAGE_HEADERS = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-cache",
}
MAX_VOICE_CONNECTIONS = 24
VOICE_CONNECT_SECONDS = 20
VOICE_MAX_SECONDS = 45 * 60
MAX_REQUEST_BYTES = 96 * 1024


@asynccontextmanager
async def lifespan(_: FastAPI):
    if os.getenv("TUTOR_ENV") == "production" and len(guest_secret()) < 32:
        raise RuntimeError("Set TUTOR_SESSION_SECRET to a random secret of at least 32 characters")
    practice_plan(scenarios())
    if adaptive_scenarios.enabled():
        adaptive_scenarios.catalog()
        if os.getenv("TUTOR_ADAPTIVE_BUYER", "groq") not in ("groq", "rules"):
            raise RuntimeError("TUTOR_ADAPTIVE_BUYER must be groq or rules")
    configured_weights()
    await asyncio.to_thread(practice_store.purge_expired)
    load_playbook()

    async def expire_idle_sessions():
        next_purge = monotonic() + 3600
        while True:
            await asyncio.sleep(30)
            app_state.expire_sessions()
            if monotonic() >= next_purge:
                try:
                    await asyncio.to_thread(practice_store.purge_expired)
                except Exception:
                    logger.exception("Practice retention cleanup failed")
                next_purge = monotonic() + 3600

    cleanup = asyncio.create_task(expire_idle_sessions())
    try:
        yield
    finally:
        cleanup.cancel()
        await asyncio.gather(cleanup, return_exceptions=True)
        await asyncio.gather(*(peer.close() for peer in app_state.peers()), return_exceptions=True)


class BoundedBodyRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        if "POST" not in self.methods:
            return handler

        async def dispatch(request: Request):
            body = bytearray()
            try:
                async for chunk in request.stream():
                    if len(body) + len(chunk) > MAX_REQUEST_BYTES:
                        raise HTTPException(413, "Request body is too large.")
                    body.extend(chunk)
            except ClientDisconnect:
                return JSONResponse({"detail": "Request disconnected."}, status_code=400)

            sent = False

            async def receive():
                nonlocal sent
                if not sent:
                    sent = True
                    message = {"type": "http.request", "body": bytes(body), "more_body": False}
                    body.clear()
                    return message
                return await request.receive()

            return await handler(Request(request.scope, receive))

        return dispatch


class RedactSessionPaths(logging.Filter):
    def filter(self, record):
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            path = args[2]
            if args[1] == "GET" and path.startswith("/api/practice/"):
                record.args = (*args[:2], "/api/practice/[session]", *args[3:])
        if (isinstance(args, tuple) and len(args) >= 2 and "WebSocket %s" in str(record.msg)
                and isinstance(args[1], str) and args[1].startswith("/ws/control?")):
            record.args = (args[0], "/ws/control", *args[2:])
        return True


class RequireSecureTransport:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if os.getenv("TUTOR_ENV") == "production":
            if scope["type"] == "http" and scope["scheme"] != "https" and scope["path"] not in ("/healthz", "/readyz"):
                await JSONResponse({"detail": "Use the HTTPS origin for Sales Tutor."}, status_code=400)(scope, receive, send)
                return
            if scope["type"] == "websocket" and scope["scheme"] != "wss":
                await send({"type": "websocket.close", "code": 1008})
                return
        await self.app(scope, receive, send)


app = FastAPI(title="Sales Tutor", lifespan=lifespan)
app.router.route_class = BoundedBodyRoute
app.add_middleware(RequireSecureTransport)
logging.getLogger("uvicorn.access").addFilter(RedactSessionPaths())
logging.getLogger("uvicorn.error").addFilter(RedactSessionPaths())


@app.exception_handler(sqlite3.OperationalError)
async def database_error(_: Request, error: sqlite3.OperationalError):
    if practice_store.is_busy(error):
        return JSONResponse({"detail": "Practice storage is busy. Try again shortly."}, status_code=503)
    logger.error("Practice storage operation failed: %s", type(error).__name__)
    return JSONResponse({"detail": "Practice storage is unavailable."}, status_code=500)
app.mount("/static", StaticFiles(directory=STATIC), name="static")
if (FRONTEND / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND / "assets"), name="assets")


class PresentationRequest(BaseModel):
    language: Language = "en"
    avatar_id: AvatarId | None = None


class ChatRequest(PresentationRequest):
    message: str = Field(default="", max_length=4000)
    session_id: SessionId = "default_session"
    turn_id: SessionId | None = None
    action: TurnAction = "auto"
    speak: bool = True
    speech_format: Literal["default", "video"] = "default"
    expected_practice: Annotated[str, Field(max_length=140)] | None = None
    ignore_saved_practice: bool = False


class ClearRequest(BaseModel):
    session_id: SessionId = "default_session"


class AdaptiveTurnRequest(PresentationRequest):
    session_id: SessionId
    turn_id: SessionId
    message: str = Field(default="", max_length=1500)
    speak: bool = True
    speech_format: Literal["default", "video"] = "default"
    adaptive: AdaptiveCommand


class AdaptiveRestoreRequest(BaseModel):
    session_id: SessionId
    conversation_id: SessionId | None = None
    language: Language = "en"


class VideoAvatarRequest(BaseModel):
    avatar_id: AvatarId = DEFAULT_AVATAR


class CallSetupSampleRequest(PresentationRequest):
    session_id: SessionId


class Offer(BaseModel):
    sdp: str = Field(min_length=1, max_length=65_536)
    type: Literal["offer"]
    session_id: SessionId | None = None
    language: Language = "en"


class ClientTiming(BaseModel):
    event: Literal["browser_turn"] = "browser_turn"
    session_id: SessionId | None = None
    trace_id: Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")] | None = None
    client_turn_id: SessionId | None = None
    input: Literal["text", "voice", "control"]
    avatar: Literal["rive", "simli"] = "rive"
    first_text_ms: Duration | None = None
    first_audio_ms: Duration | None = None
    speech_final_ms: Duration | None = None
    speech_onset_before_request_ms: Duration | None = None
    speech_end_before_request_ms: Duration | None = None
    transcript_final_before_request_ms: Duration | None = None
    end_of_turn_before_request_ms: Duration | None = None
    interrupted_ms: Duration | None = None
    output_ceased_ms: Duration | None = None
    end_ms: Duration
    buffer_underruns: Annotated[int, Field(ge=0, le=10_000)] = 0


class ClientEvent(BaseModel):
    event: Literal["simli_session", "avatar_failure", "voice_failure", "backchannel", "vad_misfire", "transport_failure"]
    session_id: SessionId
    provider: Literal["simli", "rive", "deepgram", "vad", "browser"]
    fallback: Literal["rive", "text", "manual_stop", "static_avatar"] | None = None
    duration_ms: Duration | None = None


@app.get("/", response_class=FileResponse)
async def get_index(request: Request):
    built = FRONTEND / "index.html"
    response = FileResponse(built if built.is_file() else STATIC / "index.html", headers=PAGE_HEADERS)
    secret = guest_secret()
    if secret and not read_guest(request.cookies.get(COOKIE, ""), secret):
        response.set_cookie(COOKIE, sign_guest(secret), httponly=True, samesite="lax",
                            secure=os.getenv("TUTOR_ENV") == "production" or request.url.scheme == "https",
                            max_age=GUEST_LIFETIME)
    return response


@app.get("/healthz")
async def health():
    return {"status": "ok"}


@app.get("/readyz")
async def readiness():
    return {"status": "ready", "coaching_model": bool(os.getenv("GROQ_API_KEY")),
            "mic": bool(os.getenv("DEEPGRAM_API_KEY")), "speech": bool(os.getenv("CARTESIA_API_KEY")),
            "video_avatar": bool(os.getenv("SIMLI_API_KEY") and os.getenv("CARTESIA_API_KEY"))}


@app.get("/api/avatar/video")
async def list_video_avatars(request: Request):
    session_key(request, "video_avatar")
    return {"avatars": [{"id": key, "label": profile.label} for key, profile in video_avatars().items()]}


@app.post("/api/avatar/video")
async def video_avatar(request: Request, selection: VideoAvatarRequest | None = None):
    session_key(request, "video_avatar")
    limit_requests(request, "video_avatar", 4)
    api_key = os.getenv("SIMLI_API_KEY")
    if not api_key or not os.getenv("CARTESIA_API_KEY"):
        raise HTTPException(503, "Video avatar requires Simli and Cartesia keys.")

    config = {
        "faceId": video_avatars()[selection.avatar_id if selection else DEFAULT_AVATAR].face_id,
        "maxSessionLength": 300,
        "maxIdleTime": 60,
        "streaming_width": 1280,
        "streaming_height": 720,
    }
    background_id = os.getenv("SIMLI_BACKGROUND_ID", "").strip()
    if background_id:
        config["background_id"] = background_id

    try:
        async with httpx.AsyncClient(timeout=6) as client:
            response = await client.post(
                "https://api.simli.ai/compose/token",
                headers={"x-simli-api-key": api_key},
                json=config,
            )
            response.raise_for_status()
            payload = response.json()
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("Video avatar token request failed: %s", type(error).__name__)
        raise HTTPException(502, "The video avatar service is unavailable.") from error
    token = payload.get("session_token") if isinstance(payload, dict) else None
    if not isinstance(token, str) or not token:
        raise HTTPException(502, "The video avatar service is unavailable.")
    if background_id and payload.get("warnings"):
        logger.warning("Simli returned setup warnings. Check the configured background ID and face.")
    return JSONResponse({"session_token": token}, headers={"Cache-Control": "no-store"})


@app.post("/api/telemetry", status_code=204)
async def receive_telemetry(request: Request, timing: ClientTiming | ClientEvent):
    key = session_key(request, timing.session_id or "telemetry")
    limit_requests(request, "telemetry", 120)
    telemetry(timing.event, session_id=key, **timing.model_dump(exclude_none=True, exclude={"event", "session_id"}))


@app.websocket("/ws/control")
async def control_socket(ws: WebSocket, session_id: str = Query(default="react_user", max_length=96, pattern=IDENTIFIER)):
    try:
        key = session_key(ws, session_id)
        limit_requests(ws, "control", 24)
    except HTTPException:
        await ws.close(code=1008)
        return
    await ws.accept()
    # This channel also supports clients that cancel before opening a text stream.
    app_state.get_cancel_event(key)
    try:
        while True:
            payload = await ws.receive_text()
            if len(payload) > 1024:
                await ws.close(code=1009)
                return
            try:
                data = json.loads(payload)
            except json.JSONDecodeError:
                continue
            if isinstance(data, dict) and data.get("type") == "barge_in":
                turn_id = data.get("turn_id")
                if turn_id is None or isinstance(turn_id, str):
                    app_state.interrupt_turn(key, turn_id)
    except WebSocketDisconnect:
        pass


def validate_turn(request: Request, turn: ChatRequest) -> str:
    limit_requests(request, "chat", 36)
    if turn.action in ("auto", "ask", "answer") and not turn.message.strip():
        raise HTTPException(422, "Enter a message first.")
    return session_key(request, turn.session_id)


def stream_response(stream):
    async def sse():
        async with aclosing(stream) as events:
            async for event in events:
                yield f"data: {json.dumps(event, separators=(',', ':'))}\n\n"

    return StreamingResponse(
        sse(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@app.post("/api/call-setup/sample")
async def call_setup_sample(request: Request, req: CallSetupSampleRequest):
    session_key(request, req.session_id)
    limit_requests(request, "call_setup_sample", 12)
    phrase = ("你好，这是通话设置测试。请检查声音和口型是否同步。" if req.language == "zh"
              else "Hello, this is a call setup test. Check that you can hear me and that my lips match the audio.")
    queue = asyncio.Queue()
    queue.put_nowait(phrase)
    queue.put_nowait(None)
    events = []
    metrics = {}

    async def collect(event):
        if event["type"] in ("audio_chunk", "phoneme_timestamps"):
            events.append(event)

    try:
        async with asyncio.timeout(10):
            await speak(queue, collect, metrics, video_audio=req.avatar_id is not None,
                        language=req.language, voice_id=voice_for(req.language, req.avatar_id))
    except TimeoutError as error:
        raise HTTPException(504, "The voice sample took too long.") from error
    if metrics.get("tts_fallback") or not any(event["type"] == "audio_chunk" for event in events):
        raise HTTPException(503, "The voice sample is unavailable.")
    return JSONResponse({"text": phrase, "events": events}, headers={"Cache-Control": "no-store"})


@app.post("/api/chat_stream")
async def chat_endpoint_stream(request: Request, req: ChatRequest):
    key = validate_turn(request, req)
    return stream_response(turn_events(
        req.message.strip(), key, action=req.action, audio=req.speak,
        turn_id=req.turn_id, video_audio=req.speech_format == "video", expected_practice=req.expected_practice,
        ignore_saved_practice=req.ignore_saved_practice,
        language=req.language, avatar_id=req.avatar_id,
    ))


@app.get("/api/adaptive/scenarios")
async def get_adaptive_scenarios(language: Language = "en"):
    enabled = adaptive_scenarios.enabled()
    selected = [scenario.public(language) for scenario in adaptive_scenarios.catalog().values()] if enabled else []
    return JSONResponse({"enabled": enabled, "scenarios": selected}, headers={
        "Cache-Control": "no-store", "X-Tutor-Assessment-Version": ADAPTIVE_ASSESSOR_VERSION,
        "X-Tutor-Guided-Assessment-Version": GRADING_PROMPT_VERSION,
        "X-Tutor-Groq-Error-Format": "1",
    })


@app.post("/api/adaptive/session")
async def restore_adaptive(request: Request, req: AdaptiveRestoreRequest):
    if not adaptive_scenarios.enabled():
        raise HTTPException(404, "Adaptive Role-play is unavailable.")
    limit_requests(request, "adaptive_restore", 60)
    key = session_key(request, req.session_id)
    public = await asyncio.to_thread(adaptive_store.load, key, req.conversation_id)
    return JSONResponse({"conversation": public.public(req.language) if public else None}, headers={"Cache-Control": "no-store"})


@app.post("/api/adaptive/turn")
async def adaptive_turn(request: Request, req: AdaptiveTurnRequest):
    if not adaptive_scenarios.enabled():
        raise HTTPException(404, "Adaptive Role-play is unavailable.")
    limit_requests(request, "chat", 36)
    message = req.message.strip()
    if (req.adaptive.operation == "reply") != bool(message):
        raise HTTPException(422, "Enter a response only when replying to the buyer.")
    return stream_response(turn_events(
        message, session_key(request, req.session_id), audio=req.speak, turn_id=req.turn_id,
        video_audio=req.speech_format == "video", adaptive=req.adaptive, language=req.language, avatar_id=req.avatar_id,
    ))


@app.post("/api/chat")
async def chat_endpoint(request: Request, req: ChatRequest):
    key = validate_turn(request, req)
    result = {"response": "", "thoughts": "", "explanation": None, "quiz": None}
    async with aclosing(turn_events(
        req.message.strip(), key, action=req.action, turn_id=req.turn_id, expected_practice=req.expected_practice,
        ignore_saved_practice=req.ignore_saved_practice,
        language=req.language,
    )) as events:
        async for event in events:
            match event["type"]:
                case "chunk":
                    result["response"] += event["content"]
                case "explanation":
                    result["explanation"] = event["content"]
                    result["thoughts"] = event["content"]["summary"]
                case "quiz":
                    result["quiz"] = event["content"]
                case "error":
                    result["error"] = event["message"]
                case "done":
                    result["route"] = event["route"] if "route" in event else "RAG"
                    result["trace_id"] = event["trace_id"]
    return result


@app.post("/api/clear")
async def clear_session(request: Request, req: ClearRequest):
    key = session_key(request, req.session_id)
    limit_requests(request, "clear", 20)
    practice_store.delete_session(key)
    app_state.clear_session(key)
    return {"status": "cleared"}


@app.get("/api/practice/{session_id}")
async def restore_practice(request: Request, session_id: SessionId, language: Language = "en"):
    key = session_key(request, session_id)
    limit_requests(request, "practice", 60)
    progress, attempts = await asyncio.to_thread(practice_store.restore, key)
    quiz = public_progress(QuizProgress(**progress), scenarios(), language) if progress else None
    for attempt in attempts:
        if attempt.get("coaching_condition") == "ordinary":
            attempt["scenario"].pop("document", None)
            attempt.pop("anchors", None)
            attempt["feedback"] = public_feedback(attempt["feedback"])
    return JSONResponse({"quiz": quiz, "attempts": attempts}, headers={"Cache-Control": "no-store"})


async def process_audio_track(track, get_channel, *, session_id=None, language: Language = "en"):
    key = os.getenv("DEEPGRAM_API_KEY")
    if not key:
        return
    deepgram_language = "zh-CN" if language == "zh" else "en"
    url = (
        f"wss://api.deepgram.com/v1/listen?model=nova-3&language={deepgram_language}"
        f"&encoding=linear16&sample_rate=16000&channels=1&smart_format=true"
        f"&interim_results=true&endpointing={STT_ENDPOINT_MS}"
    )
    started, submitted_samples, provider_duration = time(), 0, None
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    try:
        async with websockets.connect(
            url, additional_headers={"Authorization": f"Token {key}"}, open_timeout=4, close_timeout=1,
        ) as socket:
            async def receive():
                nonlocal provider_duration
                async for result in socket:
                    if isinstance(result, str):
                        message = json.loads(result)
                        if message.get("type") == "Metadata" and isinstance(message.get("duration"), (float, int)):
                            provider_duration = message["duration"]
                    channel = get_channel()
                    if channel and channel.readyState == "open" and isinstance(result, str):
                        channel.send(result)

            async def send():
                nonlocal submitted_samples
                while True:
                    frame = await track.recv()
                    for sample in resampler.resample(frame):
                        # Mono signed-16 samples occupy two bytes. Skip any plane padding.
                        await socket.send(bytes(sample.planes[0])[:sample.samples * 2])
                        submitted_samples += sample.samples

            tasks = asyncio.create_task(receive()), asyncio.create_task(send())
            try:
                completed, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in completed:
                    await task
            finally:
                for task in tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
    except Exception as error:
        telemetry("provider_error", session_id=session_id, provider="deepgram", error=type(error).__name__, fallback="text")
    finally:
        telemetry("deepgram_session", session_id=session_id, started=started,
                  submitted_seconds=submitted_samples / 16000, provider_seconds=provider_duration)


@app.get("/api/voice_config")
async def voice_config(request: Request):
    session_key(request, "voice")
    stun = os.getenv("WEBRTC_STUN_URL")
    return {"iceServers": [{"urls": stun}] if stun else [], "endpointingMs": STT_ENDPOINT_MS}


@app.post("/api/offer")
async def offer(request: Request, params: Offer):
    key = session_key(request, params.session_id or "voice")
    limit_requests(request, "voice", 12)
    if not os.getenv("DEEPGRAM_API_KEY"):
        raise HTTPException(503, "Microphone transcription is unavailable. You can still type.")
    if len(app_state.peers()) >= MAX_VOICE_CONNECTIONS:
        raise HTTPException(429, "Voice is busy. You can still type.")
    ice = []
    if stun := os.getenv("WEBRTC_STUN_URL"):
        ice.append(RTCIceServer(urls=stun))
    if turn := os.getenv("WEBRTC_TURN_URL"):
        ice.append(RTCIceServer(urls=turn, username=os.getenv("WEBRTC_TURN_USERNAME"),
                                credential=os.getenv("WEBRTC_TURN_PASSWORD")))
    pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=ice))
    app_state.add_pc(pc)
    channel = None
    track_task = None
    lifetime = None
    closing = False

    async def close():
        nonlocal closing
        if closing:
            return
        closing = True
        for task in (track_task, lifetime):
            if task and task is not asyncio.current_task():
                task.cancel()
        await pc.close()
        app_state.remove_pc(pc)

    async def voice_lifetime():
        await asyncio.sleep(VOICE_CONNECT_SECONDS)
        if pc.connectionState == "connected":
            await asyncio.sleep(VOICE_MAX_SECONDS - VOICE_CONNECT_SECONDS)
        await close()

    @pc.on("datachannel")
    def on_datachannel(data_channel):
        nonlocal channel
        if data_channel.label == "chat":
            channel = data_channel

    @pc.on("track")
    def on_track(track):
        nonlocal track_task
        if track.kind == "audio" and track_task is None:
            async def process():
                try:
                    await process_audio_track(track, lambda: channel, session_id=key, language=params.language)
                finally:
                    await close()
            track_task = asyncio.create_task(process())

    @pc.on("connectionstatechange")
    async def on_connectionstatechange():
        if pc.connectionState in {"failed", "closed"}:
            await close()

    try:
        async with asyncio.timeout(VOICE_CONNECT_SECONDS):
            await pc.setRemoteDescription(RTCSessionDescription(sdp=params.sdp, type=params.type))
            answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
        lifetime = asyncio.create_task(voice_lifetime())
        return {"sdp": pc.localDescription.sdp, "type": pc.localDescription.type}
    except asyncio.CancelledError:
        await close()
        raise
    except Exception as error:
        await close()
        logger.info("Voice offer failed: %s", type(error).__name__)
        raise HTTPException(503, "Microphone connection failed. You can still type.") from error


@app.get("/{asset_name}", include_in_schema=False)
async def public_asset(asset_name: str):
    if asset_name not in PUBLIC_ASSETS or not (FRONTEND / asset_name).is_file():
        raise HTTPException(404)
    return FileResponse(FRONTEND / asset_name, headers={"Cache-Control": "no-cache"})
