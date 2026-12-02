import sys
import os
import json
import asyncio
import re
from contextlib import aclosing
from dataclasses import dataclass
import websockets
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect, Query
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse, StreamingResponse
from groq import APIConnectionError, APIStatusError, APITimeoutError, AuthenticationError, RateLimitError
from httpx import TimeoutException
from pydantic import BaseModel
from typing import Dict, Optional
import aiortc
from aiortc import RTCPeerConnection, RTCSessionDescription, MediaStreamTrack, RTCIceServer, RTCConfiguration
from aiortc.contrib.media import MediaRelay
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.config import get_embedding_model, CARTESIA_VOICE_ID
from src.utils.state import QuizProgress, app_state
from src.vectorstore.retriever import get_closest_matches
from src.vectorstore.database_creation import initialize_database, load_sales_scenarios
from src.llm.prompts import (
    adaptive_router, generate_chat_response, generate_rag_response_v4, rewrite_query,
    generate_chat_response_stream, generate_rag_response_v4_stream, parse_quiz_turn, QuizTurn
)

app = FastAPI(title="RAG Avatar API")

# Mount Static Files
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
static_dir = os.path.join(BASE_DIR, "static")
if not os.path.exists(static_dir):
    os.makedirs(static_dir)
app.mount("/static", StaticFiles(directory=static_dir), name="static")

class ChatRequest(BaseModel):
    message: str
    session_id: str = "default_session"

class Offer(BaseModel):
    sdp: str
    type: str

class DualAgentTelemetry(BaseModel):
    query: str
    t_llm_1st_ms: float
    t_llm_done_ms: float
    t_filler_start_ms: float
    t_filler_end_ms: float
    t_audio_start_ms: float

@app.on_event("startup")
async def startup_event():
    print("==================================================")
    print("FastAPI Backend Initializing")
    
    # Boot validation
    if not os.getenv("CARTESIA_API_KEY"):
        raise ValueError("CARTESIA_API_KEY is missing from environment variables")
    if not os.getenv("DEEPGRAM_API_KEY"):
        raise ValueError("DEEPGRAM_API_KEY is missing from environment variables")
    if not os.getenv("GROQ_API_KEY"):
        raise ValueError("GROQ_API_KEY is missing from environment variables")
        
    print("Verifying database and model structures...")
    initialize_database()
    print("Warming up embedding model (this may take a second)...")
    get_embedding_model() # Trigger the lazy load here
    print("System Ready!")
    print("==================================================\n")

@app.websocket("/ws/control")
async def control_socket(ws: WebSocket, session_id: str = Query(default="react_user")):
    """Control channel for barge-in interrupts and turn lifecycle signals."""
    await ws.accept()
    print(f"[Control WS] Connected for session={session_id}")
    try:
        while True:
            data = await ws.receive_text()
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                print(f"[Control WS] Ignored malformed JSON from session={session_id}")
                continue
            if msg.get("type") == "barge_in":
                print(f"[BARGE-IN] Interrupting session={session_id}")
                app_state.get_cancel_event(session_id).set()
            elif msg.get("type") == "turn_start":
                print(f"[TURN-START] Resetting cancel event for session={session_id}")
                app_state.get_cancel_event(session_id).clear()
    except WebSocketDisconnect:
        print(f"[Control WS] Disconnected for session={session_id}")

@app.post("/api/telemetry")
async def receive_telemetry(data: DualAgentTelemetry):
    """Prints a unified Dual-Agent Latency Report to the terminal."""
    def fmt(ms_val):
        return f"{ms_val:.0f}ms"

    print("\n" + "═" * 60)
    print(f"  DUAL-AGENT LATENCY REPORT  │  query: \"{data.query[:35]}...\"")
    print("═" * 60)
    print(f"  1. Filler Start (Agent 1) │ {fmt(data.t_filler_start_ms)}  (Target: 200ms)")
    print(f"  2. First LLM Token        │ {fmt(data.t_llm_1st_ms)}")
    print(f"  3. Response Start (Agent 2)│ {fmt(data.t_audio_start_ms)}  (End-to-End)")
    print("─" * 60)
    print(f"  4. Full LLM Finished      │ {fmt(data.t_llm_done_ms)}")
    print("═" * 60)
    
    # Calculate Gaps
    filler_to_response_gap = data.t_audio_start_ms - data.t_filler_end_ms
    print(f"  GAP: Filler → Response    │ {fmt(filler_to_response_gap)}")
    if filler_to_response_gap < 0:
        print(f"  (Note: Real response overlapped filler by {fmt(abs(filler_to_response_gap))})")
    print("═" * 60 + "\n")
    return {"status": "ok"}

@app.get("/", response_class=HTMLResponse)
async def get_index():
    with open(os.path.join(BASE_DIR, "static", "index.html"), "r") as f:
        return f.read()

# Helper classes to decouple the complex logic inside chat_stream_generator
class TTSOrchestrator:
    def __init__(self, session_id: str, output_queue: asyncio.Queue, cancel_event: asyncio.Event):
        self.session_id = session_id
        self.output_queue = output_queue
        self.cancel_event = cancel_event
        self.cartesia_api_key = os.getenv("CARTESIA_API_KEY")
        self.ws = None
        self.context_id = None
        self.receiver_task = None
        self.watcher_task = None
        self.timestamps = {"t_first_audio": None}

    async def connect(self):
        if not self.cartesia_api_key:
            return
        import uuid
        self.context_id = str(uuid.uuid4())
        try:
            self.ws = await websockets.connect(
                f"wss://api.cartesia.ai/tts/websocket?api_key={self.cartesia_api_key}&cartesia_version=2026-03-01",
                open_timeout=4.0,
                close_timeout=2.0,
            )
            self.receiver_task = asyncio.create_task(self._receiver_loop())
            self.watcher_task = asyncio.create_task(self._cancel_watcher())
        except Exception as e:
            print(f"Cartesia WebSocket connection failed: {type(e).__name__}")
            self.ws = None

    async def _receiver_loop(self):
        recv_seg = {'idx': 0}
        try:
            async for msg in self.ws:
                if type(msg) == str:
                    data = json.loads(msg)
                    if data.get("type") == "done":
                        break
                    elif data.get("type") == "chunk" and "data" in data:
                        if self.timestamps["t_first_audio"] is None:
                            import time
                            self.timestamps["t_first_audio"] = time.perf_counter()
                        await self.output_queue.put(
                            f"data: {json.dumps({'type': 'audio_chunk', 'content': data['data'], 'seg': recv_seg['idx']})}\n\n"
                        )
                    elif data.get("type") == "phoneme_timestamps" and "phoneme_timestamps" in data:
                        pt = data["phoneme_timestamps"]
                        await self.output_queue.put(
                            f"data: {json.dumps({'type': 'phoneme_timestamps', 'content': pt, 'seg': recv_seg['idx']})}\n\n"
                        )
                        recv_seg['idx'] += 1
                    elif data.get("type") == "error":
                        print(f"Cartesia Error: {data.get('error')}")
                        break
        except Exception as e:
            print(f"Cartesia receiver error: {e}")

    async def _cancel_watcher(self):
        await self.cancel_event.wait()
        if self.ws:
            try:
                await self.ws.close()
            except Exception:
                pass

    async def send_text(self, text: str, continue_flag: bool = True):
        if not self.ws:
            return
        req = {
            "context_id": self.context_id,
            "model_id": "sonic-3.6-2026-08-27",
            "transcript": text,
            "voice": {
                "mode": "id",
                "id": CARTESIA_VOICE_ID
            },
            "output_format": {
                "container": "raw",
                "encoding": "pcm_f32le",
                "sample_rate": 44100
            },
            "add_phoneme_timestamps": True,
            "continue": continue_flag
        }
        try:
            if not self.cancel_event.is_set():
                await self.ws.send(json.dumps(req))
        except Exception as e:
            print(f"Cartesia send error: {e}")

    async def close(self, drain: bool):
        if self.watcher_task:
            self.watcher_task.cancel()
        if self.ws:
            try:
                if self.receiver_task and drain and not self.cancel_event.is_set():
                    await asyncio.wait_for(self.receiver_task, timeout=8.0)
            except TimeoutError:
                print("Cartesia did not finish streaming audio in time")
            finally:
                if self.receiver_task:
                    self.receiver_task.cancel()
                await self.ws.close()

class SpeechTagParser:
    def __init__(self):
        self.is_in_speech = False
        self.finished = False
        self.parser_buffer = ""
        self.speech_buffer = ""

    def process_chunk(self, chunk: str) -> str:
        """Returns completed text ready for synthesis, if any."""
        if self.finished:
            return ""
        self.parser_buffer += chunk
        ready_text = ""

        if not self.is_in_speech:
            _, opening, speech = self.parser_buffer.partition("<speech>")
            if not opening:
                self.parser_buffer = self.parser_buffer[-7:]
                return ""
            self.is_in_speech = True
            self.parser_buffer = speech

        speech, closing, _ = self.parser_buffer.partition("</speech>")
        if closing:
            self.speech_buffer += speech
            self.finished = True
            self.parser_buffer = ""
        elif len(self.parser_buffer) > 8:
            self.speech_buffer += self.parser_buffer[:-8]
            self.parser_buffer = self.parser_buffer[-8:]

        if len(self.speech_buffer.split(" ")) >= 2:
            words = self.speech_buffer.split(" ")
            ready_text = " ".join(words[:-1]) + " "
            self.speech_buffer = words[-1]

        return ready_text

    def flush(self) -> str:
        final_text = self.speech_buffer
        if self.is_in_speech:
            final_text += self.parser_buffer
        return final_text


@dataclass(frozen=True)
class QuizReply:
    progress: QuizProgress | None
    text: str
    question: str | None = None
    rubric_document: dict | None = None


def scenario_question(scenario: dict) -> str:
    return scenario["document"].partition("Rubric/Key Points:")[0].removeprefix("Question:").strip()


def plan_quiz_reply(user_query: str, session_id: str) -> QuizReply | None:
    command = user_query.strip().rstrip(".!?").casefold().replace("’", "'")
    starts = bool(re.fullmatch(r"(?:(?:please|let's) )?start (?:(?:a|the) )?(?:sales )?quiz", command))
    skips = bool(re.search(
        r"^(?:please )?(?:skip(?: this (?:scenario|question))?|(?:the )?next (?:scenario|question))$"
        r"|^(?:can|could|would|will) you (?:give|ask|show)\b.*\bnext (?:scenario|question)\b"
        r"|\bsupposed to (?:give|ask|show)\b.*\bnext (?:scenario|question)\b", command,
    ))
    previous = app_state.get_quiz_progress(session_id)
    if previous and command in {"stop", "stop quiz", "end quiz", "quit quiz"}:
        return QuizReply(None, "Quiz stopped. Say Start quiz to begin again.")
    if not (starts or skips or (previous and previous.active_id)):
        return None

    scenarios = {row["id"]: row for row in load_sales_scenarios()}
    asked = () if starts or previous is None else previous.asked_ids
    next_id = next((scenario_id for scenario_id in scenarios if scenario_id not in asked), None)
    rubric = scenarios.get(previous.active_id) if previous and not (starts or skips) else None
    if next_id is None:
        return QuizReply(QuizProgress(asked, None), "You’ve completed the quiz. Say Start quiz to practise again.", rubric_document=rubric)

    question = scenario_question(scenarios[next_id])
    introduction = "First scenario" if not asked else "Next scenario"
    text = f"{introduction}: {question} How would you respond?"
    return QuizReply(QuizProgress((*asked, next_id), next_id), text, question, rubric)


async def stream_quiz_reply(user_query: str, plan: QuizReply):
    opening = "<speech>"
    feedback = None
    coaching_tail = ""
    if plan.rubric_document:
        question = scenario_question(plan.rubric_document)
        parser = SpeechTagParser()
        raw = ""
        async with aclosing(generate_rag_response_v4_stream(
            user_query=user_query, retrieved_documents=[plan.rubric_document], active_scenario=question,
        )) as grading:
            async for chunk in grading:
                raw += chunk
                if ready := parser.process_chunk(chunk):
                    yield opening + ready
                    opening = ""

        metadata = parse_quiz_turn(raw)
        feedback = metadata.feedback if metadata else None
        if parser.is_in_speech:
            coaching_tail = parser.flush().rstrip()
        elif raw.strip() and not raw.lstrip().startswith("<"):
            coaching_tail = raw.strip()
        if opening and not coaching_tail:
            coaching_tail = "I couldn’t grade that answer."

    separator = "\n\n" if plan.rubric_document else ""
    yield f"{opening}{coaching_tail}{separator}{plan.text}</speech>"
    yield f"<quiz>{QuizTurn(scenario=plan.question, feedback=feedback).model_dump_json()}</quiz>"


async def chat_stream_generator(user_query: str, session_id: str):
    import time
    t0 = time.perf_counter()

    cancel_event = app_state.start_turn(session_id)

    chat_history = app_state.get_session(session_id)
    output_queue = asyncio.Queue()

    timestamps = {
        "t_first_token": None,
        "t_llm_done": None
    }

    async def orchestrate():
        tts = TTSOrchestrator(session_id, output_queue, cancel_event)
        speech_connection = asyncio.create_task(tts.connect())
        drain_audio = False
        try:
            full_response = ""
            parser = SpeechTagParser()
            quiz_plan = plan_quiz_reply(user_query, session_id)
            if quiz_plan:
                llm_stream = stream_quiz_reply(user_query, quiz_plan)
            else:
                try:
                    retrieved = await asyncio.to_thread(get_closest_matches, user_query=user_query, k=5)
                except Exception as error:
                    print(f"Retriever Error: {error}")
                    retrieved = []
                llm_stream = generate_rag_response_v4_stream(
                    user_query=user_query, retrieved_documents=retrieved, chat_history=chat_history,
                )
            
            sent_seg_idx = 0
            
            async with aclosing(llm_stream):
                async for chunk in llm_stream:
                    if cancel_event.is_set():
                        print(f"[CANCELLED] LLM stream aborted for session={session_id}")
                        break
                    if timestamps["t_first_token"] is None:
                        timestamps["t_first_token"] = time.perf_counter()

                    full_response += chunk
                    await output_queue.put(f"data: {json.dumps({'type': 'chunk', 'content': chunk})}\n\n")

                    ready_text = parser.process_chunk(chunk)
                    if ready_text:
                        await speech_connection
                        if tts.ws:
                            await output_queue.put(f"data: {json.dumps({'type': 'word_mapping', 'seg': sent_seg_idx, 'word': ready_text})}\n\n")
                            await tts.send_text(ready_text, continue_flag=True)
                            sent_seg_idx += 1

            timestamps["t_llm_done"] = time.perf_counter()

            final_text = parser.flush()
            if final_text and not cancel_event.is_set():
                await speech_connection
            if tts.ws and not cancel_event.is_set():
                if final_text:
                    await output_queue.put(f"data: {json.dumps({'type': 'word_mapping', 'seg': sent_seg_idx, 'word': final_text})}\n\n")
                await tts.send_text(final_text, continue_flag=False)
                drain_audio = bool(full_response)

            if full_response and not cancel_event.is_set():
                quiz = parse_quiz_turn(full_response)
                if quiz_plan:
                    app_state.set_quiz_progress(session_id, quiz_plan.progress)
                if quiz and (quiz.scenario or quiz.feedback):
                    await output_queue.put(f"data: {json.dumps({'type': 'quiz', 'content': quiz.model_dump()})}\n\n")
                app_state.update_session(session_id, f"User: {user_query}\nAvatar: {full_response}\n")

        except Exception as e:
            message = "The tutor couldn’t reply. Please try again."
            if isinstance(e, AuthenticationError):
                message = "Groq rejected the API key. Check GROQ_API_KEY and restart the backend."
            elif isinstance(e, RateLimitError):
                message = "Groq is rate limiting requests. Please try again shortly."
            elif isinstance(e, (APITimeoutError, TimeoutException)):
                message = "Groq took too long to reply. Please try again."
            elif isinstance(e, APIConnectionError):
                message = "The backend couldn’t connect to Groq. Check the connection and API key format."
            elif isinstance(e, APIStatusError):
                message = f"Groq rejected the request (HTTP {e.status_code})."
            status = e.status_code if isinstance(e, APIStatusError) else None
            print(f"Chat stream failed: {type(e).__name__} (HTTP status: {status})")
            await output_queue.put(f"data: {json.dumps({'type': 'error', 'content': message, 'message': message})}\n\n")
        finally:
            speech_connection.cancel()
            await asyncio.gather(speech_connection, return_exceptions=True)
            try:
                await tts.close(drain=drain_audio)
            except Exception as e:
                print(f"Cartesia cleanup failed: {type(e).__name__}")
            server_metrics = {
                "t_first_token": timestamps["t_first_token"] - t0 if timestamps["t_first_token"] else 0,
                "t_llm_done": timestamps["t_llm_done"] - t0 if timestamps["t_llm_done"] else 0
            }
            await output_queue.put(f"data: {json.dumps({'type': 'done', 'server_metrics': server_metrics})}\n\n")
            await output_queue.put(None) 

    orchestrator = asyncio.create_task(orchestrate())
    try:
        while True:
            msg = await output_queue.get()
            if msg is None:
                break
            if cancel_event.is_set():
                try:
                    payload_str = msg[6:].strip()
                    if payload_str and json.loads(payload_str).get('type') == 'audio_chunk':
                        continue
                except Exception:
                    pass
            yield msg
    finally:
        if not orchestrator.done():
            orchestrator.cancel()
        await asyncio.gather(orchestrator, return_exceptions=True)

async def process_audio_track(track, get_channel):
    import av
    api_key = os.getenv("DEEPGRAM_API_KEY")
    if not api_key:
        print("Missing DEEPGRAM_API_KEY")
        return

    DEEPGRAM_URL = 'wss://api.deepgram.com/v1/listen?model=nova-2&encoding=linear16&sample_rate=16000&channels=1&smart_format=true&interim_results=true&endpointing=500'
    
    resampler = av.AudioResampler(
        format='s16',
        layout='mono',
        rate=16000,
    )

    try:
        async with websockets.connect(
            DEEPGRAM_URL, 
            additional_headers={"Authorization": f"Token {api_key}"}
        ) as dg_socket:
            
            async def dg_receiver():
                try:
                    while True:
                        result = await dg_socket.recv()
                        channel = get_channel()
                        if channel and channel.readyState == "open":
                            channel.send(result)
                except Exception as e:
                    print(f"Deepgram WebRTC Receiver Error: {e}")

            receiver_task = asyncio.create_task(dg_receiver())

            try:
                while True:
                    frame = await track.recv()
                    resampled_frames = resampler.resample(frame)
                    for f in resampled_frames:
                        await dg_socket.send(f.to_ndarray().tobytes())
            except Exception as e:
                print(f"Audio track processing ended: {e}")
            finally:
                receiver_task.cancel()
    except Exception as e:
        print(f"Deepgram WebRTC Connection Error: {e}")

@app.post("/api/offer")
async def offer(params: Offer):
    offer = RTCSessionDescription(sdp=params.sdp, type=params.type)
    pc = RTCPeerConnection()
    app_state.add_pc(pc)

    data_channel = None

    @pc.on("datachannel")
    def on_datachannel(channel):
        nonlocal data_channel
        data_channel = channel
        print(f"Data channel established: {channel.label}")

    @pc.on("track")
    def on_track(track):
        if track.kind == "audio":
            print("Audio track received via WebRTC")
            async def start_processing():
                await process_audio_track(track, lambda: data_channel)
            asyncio.create_task(start_processing())

    @pc.on("iceconnectionstatechange")
    async def on_iceconnectionstatechange():
        if pc.iceConnectionState == "failed" or pc.iceConnectionState == "closed":
            await pc.close()
            app_state.remove_pc(pc)

    await pc.setRemoteDescription(offer)
    answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)

    return {
        "sdp": pc.localDescription.sdp,
        "type": pc.localDescription.type
    }

@app.post("/api/chat_stream")
async def chat_endpoint_stream(req: ChatRequest):
    return StreamingResponse(
        chat_stream_generator(req.message, req.session_id),
        media_type="text/event-stream"
    )

@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest):
    user_query = req.message
    session_id = req.session_id
    
    chat_history = app_state.get_session(session_id)
    
    try:
        route = adaptive_router(chat_history=chat_history, latest_user_query=user_query)
        
        if route == "CHAT":
            response = generate_chat_response(user_query=user_query, chat_history=chat_history)
            thoughts = "No thoughts needed for casual chat."
        else:
            new_prompt = rewrite_query(chat_history=chat_history, latest_user_query=user_query)
            try:
                retrieved = get_closest_matches(user_query=new_prompt, k=3)
            except Exception as re:
                print(f"Retriever Error: {re}")
                retrieved = []
            
            response, thoughts = generate_rag_response_v4(user_query=new_prompt, retrieved_documents=retrieved, chat_history=chat_history)
            
        app_state.update_session(session_id, f"User: {user_query}\nAvatar: {response}\n")
        
        return {
            "response": response,
            "thoughts": thoughts,
            "route": route
        }
    except Exception as e:
        return {
            "error": str(e)
        }

@app.post("/api/clear")
async def clear_session(req: ChatRequest):
    app_state.get_cancel_event(req.session_id).set()
    app_state.clear_session(req.session_id)
    return {"status": "cleared"}
