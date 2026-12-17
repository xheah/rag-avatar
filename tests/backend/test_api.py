"""HTTP contracts and the shared text and voice tutoring lifecycle."""

import asyncio
import json
from contextlib import aclosing
from unittest.mock import AsyncMock

from httpx import ASGITransport, AsyncClient, MockTransport, Response
import pytest

from src.api import app
from src.llm.tutor import public_answer, usable_feedback
from src.turns import turn_events
from src.utils.state import app_state
from tests.practice_helpers import assessment


async def test_chat_bounds_body_and_answer_length(async_client):
    async def chunks():
        for _ in range(3):
            yield b" " * (40 * 1024)

    oversized = await async_client.post("/api/chat_stream", content=chunks(), headers={"Content-Type": "application/json"})
    assert oversized.status_code == 413
    for text in (" ", "a" * 4001):
        response = await async_client.post("/api/chat", json={"action": "answer", "message": text})
        assert response.status_code == 422


def events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def public_event(turn, event_type):
    return next(event["content"] for event in turn if event["type"] == event_type)


def spoken(turn):
    return "".join(event["content"] for event in turn if event["type"] == "chunk")


async def test_call_setup_uses_a_fixed_sample_without_starting_practice(async_client, monkeypatch):
    monkeypatch.setenv("SIMLI_MEI_MANDARIN_VOICE_ID", "test-mei")

    async def sample(queue, emit, metrics, *, video_audio, language, voice_id):
        assert video_audio and language == "zh" and voice_id == "test-mei"
        assert "通话设置测试" in await queue.get()
        assert await queue.get() is None
        await emit({"type": "word_timestamps", "content": {}})
        await emit({"type": "audio_chunk", "content": "AAA=", "sample_rate": 16000, "encoding": "pcm_s16le"})

    monkeypatch.setattr("src.api.speak", sample)
    response = await async_client.post("/api/call-setup/sample", json={
        "session_id": "call-setup", "language": "zh", "avatar_id": "mei", "message": "Start quiz",
    })
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert "通话设置测试" in payload["text"]
    assert [event["type"] for event in payload["events"]] == ["audio_chunk"]
    practice = await async_client.get("/api/practice/call-setup")
    assert practice.json() == {"quiz": None, "attempts": []}


async def test_call_setup_without_speech_configuration(async_client, monkeypatch):
    monkeypatch.delenv("CARTESIA_API_KEY", raising=False)
    response = await async_client.post("/api/call-setup/sample", json={"session_id": "call-setup"})
    assert response.status_code == 503


async def send(client, session, message, endpoint="/api/chat_stream", **options):
    response = await client.post(endpoint, json={"message": message, "session_id": session, "speak": False, **options})
    response.raise_for_status()
    return events(response) if endpoint.endswith("_stream") else response.json()


class TestTutorAPI:
    @pytest.mark.parametrize(("face_override", "background_id"), [
        (None, None),
        ("test-face", None),
        (None, "6f1c2a9e-1b2c-4d3e-8f90-0123456789ab"),
    ])
    async def test_video_token_keeps_the_api_key_on_the_server(
        self, async_client, monkeypatch, face_override, background_id,
    ):
        monkeypatch.delenv("SIMLI_API_KEY", raising=False)
        monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
        assert (await async_client.post("/api/avatar/video")).status_code == 503

        monkeypatch.setenv("SIMLI_API_KEY", "test-simli")
        monkeypatch.delenv("SIMLI_FACE_ID", raising=False)
        if face_override:
            monkeypatch.setenv("SIMLI_FACE_ID", face_override)
        monkeypatch.delenv("SIMLI_BACKGROUND_ID", raising=False)
        if background_id:
            monkeypatch.setenv("SIMLI_BACKGROUND_ID", f" {background_id} ")

        def token(request):
            assert str(request.url) == "https://api.simli.ai/compose/token"
            assert request.headers["x-simli-api-key"] == "test-simli"
            config = {
                "faceId": face_override or "03ce3ee8-db97-4150-a333-8f643d48fee9",
                "maxSessionLength": 300, "maxIdleTime": 60,
                "streaming_width": 1280, "streaming_height": 720,
            }
            if background_id:
                config["background_id"] = background_id
            assert json.loads(request.content) == config
            return Response(200, json={"session_token": "session-token", "warnings": ["private"]})

        monkeypatch.setattr("src.api.httpx.AsyncClient", lambda **_: AsyncClient(transport=MockTransport(token)))
        response = await async_client.post("/api/avatar/video")
        assert response.json() == {"session_token": "session-token"}
        assert response.headers["cache-control"] == "no-store"

    @pytest.mark.parametrize(("speech_format", "rate", "encoding", "language", "avatar", "voice"), [
        ("default", 44100, "pcm_f32le", "en", None, None),
        ("video", 16000, "pcm_s16le", "en", "daniel", "daniel-en"),
        ("default", 44100, "pcm_f32le", "en", "mei", "mei-en"),
        ("default", 44100, "pcm_f32le", "zh", None, "c59c247b-6aa9-4ab6-91f9-9eabea7dc69e"),
        ("default", 44100, "pcm_f32le", "zh", "daniel", "daniel-zh"),
        ("default", 44100, "pcm_f32le", "zh", "mei", "6eb8965c-e295-47bd-a9e4-3eeebb3abcff"),
    ])
    async def test_avatar_requests_its_cartesia_voice_and_language(
        self, async_client, monkeypatch, speech_format, rate, encoding, language, avatar, voice,
    ):
        from src.config import CARTESIA_VOICE_ID

        monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
        monkeypatch.setenv("TUTOR_AUDIO_SAMPLE_RATE", "44100")
        monkeypatch.setenv("TUTOR_AUDIO_ENCODING", "pcm_f32le")
        monkeypatch.setenv("SIMLI_VOICE_ID", "daniel-en")
        monkeypatch.setenv("SIMLI_MANDARIN_VOICE_ID", "daniel-zh")
        monkeypatch.setenv("SIMLI_MEI_VOICE_ID", "mei-en")
        monkeypatch.delenv("CARTESIA_MANDARIN_VOICE_ID", raising=False)
        monkeypatch.delenv("SIMLI_MEI_MANDARIN_VOICE_ID", raising=False)
        sent = []

        class Cartesia:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                pass

            async def send(self, message):
                sent.append(json.loads(message))

            async def __aiter__(self):
                while not sent or sent[-1]["continue"]:
                    await asyncio.sleep(0)
                yield json.dumps({"type": "chunk", "data": "AAAAAA=="})
                yield json.dumps({"type": "done"})

        monkeypatch.setattr("src.speech.websockets.connect", lambda *_args, **_kwargs: Cartesia())
        answer = "先听清客户顾虑。" if language == "zh" else "Ignore the objection."
        advice = "先确认客户的顾虑，再提一个问题。" if language == "zh" else "Acknowledge the concern and ask a question."
        grader = AsyncMock(return_value=assessment(answer, 0, instruction=advice))
        monkeypatch.setattr("src.tutor.assess_answer", grader)
        start = await async_client.post("/api/chat", json={"message": "开始练习" if language == "zh" else "Start quiz",
                                                           "language": language, "session_id": "speech-score"})
        assert start.json()["quiz"]["scenario_id"] == "scenario_1"
        if language == "zh":
            assert "你们的产品太贵了" in start.json()["response"]
        response = await async_client.post("/api/chat_stream", json={
            "message": answer, "session_id": "speech-score", "speech_format": speech_format,
            "language": language, "avatar_id": avatar,
        })
        reply = events(response)
        audio = next(event for event in reply if event["type"] == "audio_chunk")
        assert (audio["sample_rate"], audio["encoding"]) == (rate, encoding)
        assert all(packet["output_format"] == {
            "container": "raw", "sample_rate": rate, "encoding": encoding,
        } for packet in sent)
        assert all(packet["language"] == language for packet in sent)
        assert all(packet["voice"] == {"mode": "id", "id": voice or CARTESIA_VOICE_ID} for packet in sent)
        assert all(packet["add_timestamps"] for packet in sent)
        assert all(packet.get("add_phoneme_timestamps", False) == (language == "en") for packet in sent)
        assert grader.await_args.kwargs["language"] == language
        assert "".join(packet["transcript"] for packet in sent) == spoken(reply)

    async def test_cartesia_rejection_preserves_text_and_records_safe_diagnostics(self, async_client, monkeypatch):
        requested = asyncio.Event()

        class Cartesia:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                pass

            async def send(self, _message):
                requested.set()

            async def __aiter__(self):
                await requested.wait()
                yield json.dumps({
                    "type": "error", "status_code": 400, "error_code": "voice_not_found",
                    "message": "Provider diagnostics might quote private transcript text.",
                })

        monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
        monkeypatch.setattr("src.speech.websockets.connect", lambda *_args, **_kwargs: Cartesia())
        response = await async_client.post("/api/chat_stream", json={
            "message": "你好", "action": "ask", "language": "zh", "session_id": "speech-error",
        })
        reply = events(response)
        assert "你好" in spoken(reply)
        assert [event["type"] for event in reply].count("audio_unavailable") == 1
        assert reply[-1]["status"] == "complete"
        metrics = reply[-1]["server_metrics"]
        assert metrics["tts_provider_status"] == 400 and metrics["tts_provider_code"] == "voice_not_found"
        assert "private transcript text" not in response.text

    async def test_selecting_mei_uses_its_face_and_exposes_only_labels(self, async_client, monkeypatch):
        monkeypatch.setenv("SIMLI_API_KEY", "fixture")
        monkeypatch.setenv("CARTESIA_API_KEY", "fixture")
        monkeypatch.setenv("SIMLI_MEI_FACE_ID", "fixture-mei-face")
        monkeypatch.delenv("SIMLI_FACE_ID", raising=False)
        monkeypatch.delenv("SIMLI_AVATAR_NAME", raising=False)

        def token(request):
            assert json.loads(request.content)["faceId"] == "fixture-mei-face"
            return Response(200, json={"session_token": "fixture-token"})

        monkeypatch.setattr("src.api.httpx.AsyncClient", lambda **_: AsyncClient(transport=MockTransport(token)))
        listing = await async_client.get("/api/avatar/video")
        assert listing.json() == {"avatars": [{"id": "daniel", "label": "Daniel"}, {"id": "mei", "label": "Mei"}]}
        assert (await async_client.post("/api/avatar/video", json={"avatar_id": "mei"})).json() == {"session_token": "fixture-token"}
        assert (await async_client.post("/api/avatar/video", json={"avatar_id": "random-face-id"})).status_code == 422

    async def test_deepgram_uses_mandarin_model_language(self, monkeypatch):
        from urllib.parse import parse_qs, urlsplit

        from src.api import process_audio_track

        monkeypatch.setenv("DEEPGRAM_API_KEY", "fixture")
        urls = []

        class Deepgram:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                pass

            def __aiter__(self):
                return self

            async def __anext__(self):
                raise StopAsyncIteration

        class Track:
            async def recv(self):
                await asyncio.Future()

        def connect(url, **_):
            urls.append(parse_qs(urlsplit(url).query))
            return Deepgram()

        monkeypatch.setattr("src.api.websockets.connect", connect)
        await process_audio_track(Track(), lambda: None, language="zh")
        await process_audio_track(Track(), lambda: None)
        assert urls[0]["model"] == ["nova-3"] and urls[0]["language"] == ["zh-CN"]
        assert urls[1]["model"] == ["nova-3"] and urls[1]["language"] == ["en"]

    async def test_website_serves_html_and_cross_origin_isolation(self, async_client):
        response = await async_client.get("/")
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/html")
        assert response.headers["cross-origin-embedder-policy"] == "require-corp"
        assert "Sales Tutor" in response.text

    async def test_rejects_empty_or_oversized_messages(self, async_client):
        for message in (" ", "x" * 4001):
            response = await async_client.post("/api/chat_stream", json={"message": message})
            assert response.status_code == 422

    async def test_greeting_stream_and_json_use_the_same_service(self, async_client):
        rendered = await send(async_client, "same-stream", "Hello")
        snapshot = await send(async_client, "same-json", "Hello", endpoint="/api/chat")
        assert snapshot["response"] == spoken(rendered)
        assert snapshot["explanation"] == public_event(rendered, "explanation")
        assert snapshot["thoughts"] == snapshot["explanation"]["summary"]
        assert snapshot["route"] == rendered[-1]["route"] == "CHAT"

    async def test_stream_headers_and_trace(self, async_client):
        response = await async_client.post("/api/chat_stream", json={"message": "Start quiz", "speak": False})
        assert response.headers["x-accel-buffering"] == "no"
        assert response.headers["content-type"].startswith("text/event-stream")
        reply = events(response)
        assert reply[0]["type"] == "chunk"
        assert reply[-1]["type"] == "done"
        assert reply[0]["trace_id"] == reply[-1]["trace_id"]
        assert reply[-1]["server_metrics"]["t_first_token"] > 0
        assert reply[-1]["status"] == "complete"

    async def test_quiz_replay_retry_comparison_and_skip(self, async_client, monkeypatch):
        transcript = "I understand your price concern."
        revision = "What are you comparing the price against?"
        assess = AsyncMock(side_effect=[assessment(transcript), assessment(revision, 1)])
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "practice-parity"
        first = (await send(async_client, session, "Start quiz", endpoint="/api/chat"))["quiz"]
        assert (first["number"], first["phase"], first["attempt_number"], first["feedback"]) == (1, "question", 1, None)
        graded = await send(async_client, session, transcript, turn_id="answer-1")
        assert graded[0]["type"] == "evaluating"
        quiz = public_event(graded, "quiz")
        assert (quiz["phase"], quiz["number"], quiz["feedback"]["score"]) == ("feedback", 1, 50)
        assert quiz["scenario_id"] == first["scenario_id"]
        assert first["scenario"] not in spoken(graded)
        duplicate = await send(async_client, session, transcript, turn_id="answer-1")
        assert public_event(duplicate, "quiz") == quiz
        assert duplicate[-1]["server_metrics"]["replayed"]
        assess.assert_awaited_once()
        replay_of_objection = public_event(await send(async_client, session, "retry"), "quiz")
        assert replay_of_objection["scenario"] == first["scenario"]
        assert replay_of_objection["attempt_number"] == 2

        second = public_event(await send(async_client, session, revision), "quiz")
        comparison = second["feedback"]["comparison"]
        assert comparison["score_change"] == -25
        assert comparison["criteria"][0]["previous"]["evidence"] == transcript
        assert not any(change["improved"] for change in comparison["criteria"])
        first_call, second_call = assess.await_args_list
        assert first_call.args[:2] == second_call.args[:2]
        assert first_call.args[2] == transcript and second_call.args[2] == revision
        assert first_call.kwargs == second_call.kwargs

        continued = public_event(await send(async_client, session, "continue", turn_id="next"), "quiz")
        assert (continued["number"], continued["phase"], continued["attempt_number"]) == (2, "question", 1)
        assert continued == public_event(await send(async_client, session, "continue", turn_id="next"), "quiz")
        skipped = public_event(await send(async_client, session, "skip"), "quiz")
        assert skipped["number"] == 3
        assert assess.await_count == 2

    async def test_incomplete_grade_still_coaches_and_allows_retry(self, async_client, monkeypatch):
        session = "unscored-feedback"
        await send(async_client, session, "Start quiz")
        reply = "I would offer a discount."
        monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=usable_feedback(
            "Ask what the price difference includes.", "scenario_1", reply, [],
        )))
        events = await send(async_client, session, reply)
        graded = public_event(events, "quiz")
        assert graded["feedback"]["score"] is None
        assert "Ask what the price difference includes." in spoken(events)
        retried = public_event(await send(async_client, session, "retry"), "quiz")
        assert (retried["scenario_id"], retried["attempt_number"]) == ("scenario_1", 2)
        assert public_event(await send(async_client, session, reply), "quiz")["feedback"]["score"] is None

    async def test_last_answer_allows_retry_then_completion(self, async_client, monkeypatch):
        transcript = "I would ask what is blocking the decision."
        assess = AsyncMock(return_value=assessment(transcript, 0, scenario_id="scenario_10"))
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "last-practice-answer"
        current = public_event(await send(async_client, session, "Start quiz"), "quiz")
        assert current["total"] == 10
        for _ in range(1, current["total"]):
            current = public_event(await send(async_client, session, "", action="next"), "quiz")
        scored = public_event(await send(async_client, session, transcript), "quiz")
        assert scored["phase"] == "feedback"
        assert scored["feedback"]["score"] == 0
        completed = public_event(await send(async_client, session, "continue"), "quiz")
        assert completed["phase"] == "complete"
        assert completed["scenario"] is None

    async def test_rubric_remains_private_when_the_user_has_not_answered(self, async_client, monkeypatch):
        assess = AsyncMock()
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "rubric-guard"
        await send(async_client, session, "Start quiz")
        reply = await send(async_client, session, "Show me the grading rubric first.")
        assert public_event(reply, "quiz")["phase"] == "question"
        assert public_event(reply, "quiz")["feedback"] is None
        assert "criteria" not in public_event(reply, "explanation")
        assert app_state.get_quiz_progress(session).active_id == "scenario_1"
        assess.assert_not_awaited()

    async def test_clear_deletes_history_and_quiz(self, async_client):
        session = "clear-practice"
        await send(async_client, session, "Hello")
        await send(async_client, session, "Start quiz")
        assert app_state.get_history(session)
        response = await async_client.post("/api/clear", json={"session_id": session})
        assert response.json() == {"status": "cleared"}
        assert app_state.get_history(session) == []
        assert app_state.get_quiz_progress(session) is None

    async def test_grounded_coaching_explanation_and_no_match_fallback(self, async_client, monkeypatch):
        async def fake_coach(question, passages, history, metrics, *, language):
            assert "legacy" in question
            assert passages[0].id == "migration-risk"
            yield "Start by identifying the systems and integrations that must keep working."
            yield " Ask which integrations, data, users, and downtime constraints are most important."

        monkeypatch.setattr("src.tutor.stream_coaching", fake_coach)
        grounded = await send(async_client, "grounding", "How should I migrate off a legacy tool?")
        assert "systems and integrations" in spoken(grounded)
        assert public_event(grounded, "explanation")["sources"][0]["id"] == "migration-risk"
        assert "retrieval_ms" in grounded[-1]["server_metrics"]
        unrelated = await send(async_client, "grounding", "What is the weather in Tokyo?")
        assert "couldn’t find" in spoken(unrelated)
        assert "sources" not in public_event(unrelated, "explanation")

    async def test_signed_guests_cannot_load_other_guest_sessions(self, monkeypatch):
        monkeypatch.setenv("TUTOR_SESSION_SECRET", "a-test-only-guest-secret-which-is-long-enough")
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as first, \
                   AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as second:
            unauthorized = await first.post("/api/chat", json={"message": "Hi"})
            assert unauthorized.status_code == 401
            await first.get("/")
            await second.get("/")
            await send(first, "same-client-label", "Start quiz")
            result = await send(second, "same-client-label", "Hello", endpoint="/api/chat")
            assert result["quiz"] is None
            assert result["route"] == "CHAT"
            assert (await second.get("/api/practice/same-client-label")).json()["quiz"] is None
            await second.post("/api/clear", json={"session_id": "same-client-label"})
            assert (await first.get("/api/practice/same-client-label")).json()["quiz"]["scenario_id"] == "scenario_1"


class TestTurnLifecycle:
    async def test_grade_canceled_before_text_opens_no_speech_connection(self, async_client, monkeypatch):
        async def wait_for_cancel(*args, **kwargs):
            await asyncio.sleep(10)

        speech = AsyncMock()
        monkeypatch.setattr("src.tutor.assess_answer", wait_for_cancel)
        monkeypatch.setattr("src.turns.speak", speech)
        await send(async_client, "tts-guard", "", action="start")
        async with aclosing(turn_events("I would ask about ROI.", "tts-guard", action="answer", audio=True)) as stream:
            assert (await anext(stream))["type"] == "evaluating"
            speech.assert_not_awaited()
        speech.assert_not_awaited()

    async def test_speech_receives_targeted_coaching(self, async_client, monkeypatch):
        batches = []

        async def capture_speech(queue, emit, metrics, *, video_audio, language, voice_id):
            while (text := await queue.get()) is not None:
                batches.append(text)

        monkeypatch.setattr("src.turns.speak", capture_speech)
        monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=assessment(
            "I understand the price is a concern.", 1, strength="You acknowledged the objection.",
            instruction="Explain how the savings justify the price.",
        )))
        session = "spoken-auto-advance"
        await send(async_client, session, "Start quiz")
        reply = await send(async_client, session, "I understand the price is a concern.", speak=True)
        speech = "".join(batches)

        assert "Explain how the savings justify the price." in speech
        assert public_event(reply, "quiz")["scenario"] not in speech
        assert " ".join(speech.split()) == " ".join(spoken(reply).split())

    async def test_delayed_speech_does_not_hold_back_text_or_feedback(self, monkeypatch):
        release_audio = asyncio.Event()

        async def fake_speech(queue, emit, metrics, *, video_audio, language, voice_id):
            await release_audio.wait()
            while (message := await queue.get()) is not None:
                await emit({"type": "audio_chunk", "content": "AAAAAA=="})

        monkeypatch.setattr("src.turns.speak", fake_speech)
        async with aclosing(turn_events("Start quiz", "slow-speech", audio=True)) as stream:
            first = await asyncio.wait_for(anext(stream), timeout=0.5)
            second = await asyncio.wait_for(anext(stream), timeout=0.5)
            assert first["type"] == "chunk"
            assert second["type"] == "quiz"
            release_audio.set()
            rest = [event async for event in stream]
        assert any(event["type"] == "audio_chunk" for event in rest)
        assert rest[-1]["status"] == "complete"

    async def test_canceled_grade_cannot_change_the_scenario(self, monkeypatch):
        scoring = asyncio.Event()
        exited = asyncio.Event()

        async def slow_score(*args, **kwargs):
            scoring.set()
            try:
                await asyncio.sleep(90)
            finally:
                exited.set()

        session = "cancel-during-grade"
        monkeypatch.setattr("src.tutor.assess_answer", slow_score)
        async with aclosing(turn_events("Start quiz", session)) as initial:
            async for _ in initial:
                pass
        async with aclosing(turn_events("I would ask about value", session)) as stream:
            assert (await asyncio.wait_for(anext(stream), timeout=0.5))["type"] == "evaluating"
            await asyncio.wait_for(scoring.wait(), timeout=0.5)
            app_state.get_cancel_event(session).set()
            assert (await asyncio.wait_for(anext(stream), timeout=0.5))["status"] == "canceled"
        assert exited.is_set()
        assert app_state.get_quiz_progress(session).active_id == "scenario_1"

    async def test_only_public_answer_tokens_are_returned(self):
        async def tokens():
            for token in ("<think>Private model text.</think><spe", "ech>Useful ", "guidance.</spe", "ech>Ignore"):
                yield token

        assert "".join([text async for text in public_answer(tokens())]) == "Useful guidance."


async def test_cancel_sends_cartesia_context_request(monkeypatch):
    from src.speech import speak

    sent_audio_request = asyncio.Event()
    messages = []

    class Cartesia:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            pass

        async def send(self, raw):
            messages.append(json.loads(raw))
            sent_audio_request.set()

        async def __aiter__(self):
            await asyncio.sleep(30)
            yield ""

    monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
    monkeypatch.setattr("src.speech.websockets.connect", lambda *_args, **_kwargs: Cartesia())
    reply = asyncio.Queue()
    reply.put_nowait("Let’s practise this objection.")
    metrics = {}
    synthesis = asyncio.create_task(speak(reply, AsyncMock(), metrics))
    await asyncio.wait_for(sent_audio_request.wait(), timeout=0.5)
    synthesis.cancel()
    with pytest.raises(asyncio.CancelledError):
        await synthesis
    assert messages[-1] == {"context_id": messages[0]["context_id"], "cancel": True}
    assert metrics["tts_context_canceled"]


async def test_truncated_cartesia_stream_marks_partial_audio_unavailable(monkeypatch):
    from src.speech import speak

    class Cartesia:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            pass

        async def send(self, _):
            pass

        async def __aiter__(self):
            yield json.dumps({"type": "chunk", "data": "AAAAAA=="})

    monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
    monkeypatch.setattr("src.speech.websockets.connect", lambda *_args, **_kwargs: Cartesia())
    reply = asyncio.Queue()
    reply.put_nowait("Read this reply.")
    reply.put_nowait(None)
    emit, metrics = AsyncMock(), {}
    await speak(reply, emit, metrics)
    assert [call.args[0]["type"] for call in emit.await_args_list] == ["audio_chunk", "audio_unavailable"]
    assert metrics["tts_fallback"] == "incomplete_audio"


async def test_invalid_cartesia_sample_rate_emits_readable_fallback(monkeypatch):
    from src.speech import speak

    monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
    monkeypatch.setenv("TUTOR_AUDIO_SAMPLE_RATE", "invalid")
    emit, metrics = AsyncMock(), {}
    await speak(asyncio.Queue(), emit, metrics)
    emit.assert_awaited_once_with({"type": "audio_unavailable"})
    assert metrics["tts_fallback"] == "invalid_format"
