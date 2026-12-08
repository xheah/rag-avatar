"""HTTP contracts and the shared text and voice tutoring lifecycle."""

import asyncio
import json
from contextlib import aclosing
from unittest.mock import AsyncMock

from httpx import ASGITransport, AsyncClient, MockTransport, Response
import pytest

from src.api import app
from src.llm.prompts import QuizFeedback
from src.llm.tutor import GradeAssessment, InvalidAssessment, public_answer
from src.turns import turn_events
from src.utils.state import app_state


def events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def public_event(turn, event_type):
    return next(event["content"] for event in turn if event["type"] == event_type)


def spoken(turn):
    return "".join(event["content"] for event in turn if event["type"] == "chunk")


async def send(client, session, message, endpoint="/api/chat_stream", **options):
    response = await client.post(endpoint, json={"message": message, "session_id": session, "speak": False, **options})
    response.raise_for_status()
    return events(response) if endpoint.endswith("_stream") else response.json()


def assessment(score, strength, next_step):
    return GradeAssessment(
        speech=f"Score: {score}%. {strength} {next_step}",
        feedback=QuizFeedback(score=score, strength=strength, next_step=next_step),
    )


class TestTutorAPI:
    @pytest.mark.parametrize("face_override", [None, "test-face"])
    async def test_video_token_keeps_the_api_key_on_the_server(self, async_client, monkeypatch, face_override):
        monkeypatch.delenv("SIMLI_API_KEY", raising=False)
        monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
        assert (await async_client.post("/api/avatar/video")).status_code == 503

        monkeypatch.setenv("SIMLI_API_KEY", "test-simli")
        monkeypatch.delenv("SIMLI_FACE_ID", raising=False)
        if face_override:
            monkeypatch.setenv("SIMLI_FACE_ID", face_override)

        def token(request):
            assert str(request.url) == "https://api.simli.ai/compose/token"
            assert request.headers["x-simli-api-key"] == "test-simli"
            assert json.loads(request.content) == {
                "faceId": face_override or "03ce3ee8-db97-4150-a333-8f643d48fee9",
                "maxSessionLength": 300, "maxIdleTime": 60,
                "streaming_width": 1280, "streaming_height": 720,
            }
            return Response(200, json={"session_token": "session-token", "warnings": ["private"]})

        monkeypatch.setattr("src.api.httpx.AsyncClient", lambda **_: AsyncClient(transport=MockTransport(token)))
        response = await async_client.post("/api/avatar/video")
        assert response.json() == {"session_token": "session-token"}
        assert response.headers["cache-control"] == "no-store"

    @pytest.mark.parametrize(("speech_format", "rate", "encoding"), [
        ("default", 44100, "pcm_f32le"),
        ("video", 16000, "pcm_s16le"),
    ])
    async def test_avatar_requests_english_scores_in_the_correct_cartesia_format(
        self, async_client, monkeypatch, speech_format, rate, encoding,
    ):
        monkeypatch.setenv("CARTESIA_API_KEY", "test-cartesia")
        monkeypatch.setenv("TUTOR_AUDIO_SAMPLE_RATE", "44100")
        monkeypatch.setenv("TUTOR_AUDIO_ENCODING", "pcm_f32le")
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
        monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=assessment(
            0, "You did not address the objection.", "Acknowledge the concern and ask a question.",
        )))
        await send(async_client, "speech-score", "Start quiz", endpoint="/api/chat")
        response = await async_client.post("/api/chat_stream", json={
            "message": "Ignore the objection.", "session_id": "speech-score", "speech_format": speech_format,
        })
        reply = events(response)
        audio = next(event for event in reply if event["type"] == "audio_chunk")
        assert (audio["sample_rate"], audio["encoding"]) == (rate, encoding)
        assert all(packet["output_format"] == {
            "container": "raw", "sample_rate": rate, "encoding": encoding,
        } for packet in sent)
        assert all(packet["language"] == "en" for packet in sent)
        assert "".join(packet["transcript"] for packet in sent).startswith("Score: zero percent.")
        assert spoken(reply).startswith("Score: 0%.")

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

    async def test_quiz_is_shared_between_endpoints_and_does_not_advance_on_replay(self, async_client, monkeypatch):
        assess = AsyncMock(return_value=assessment(
            50, "You acknowledged the price concern.", "Ask which savings would justify the investment.",
        ))
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "practice-parity"
        first = await send(async_client, session, "Start quiz", endpoint="/api/chat")
        assert first["quiz"]["number"] == 1
        assert first["quiz"]["phase"] == "question"
        assert "criteria" not in first["explanation"]
        assert first["quiz"]["feedback"] is None

        graded = await send(async_client, session, "I’d acknowledge the cost and ask about value.", turn_id="answer-1")
        assert graded[0]["type"] == "evaluating"
        quiz = public_event(graded, "quiz")
        assert quiz["phase"] == "question"
        assert quiz["number"] == 2
        assert quiz["feedback"]["scenario_id"] == first["quiz"]["scenario_id"]
        assert quiz["feedback"]["score"] == 50
        text = spoken(graded)
        assert text.index("Score: 50%.") < text.index("Ask which savings") < text.index(quiz["scenario"])
        assert "Ask which savings" in public_event(graded, "explanation")["summary"]
        assert assess.await_args.args[0] == first["quiz"]["scenario"]

        duplicate = await send(async_client, session, "I’d acknowledge the cost and ask about value.", turn_id="answer-1")
        assert public_event(duplicate, "quiz") == quiz
        assert spoken(duplicate) == text
        assess.assert_awaited_once()
        assert duplicate[-1]["server_metrics"]["replayed"]

        repeated = await send(async_client, session, "", action="retry")
        assert public_event(repeated, "quiz")["phase"] == "question"
        assert public_event(repeated, "quiz")["scenario_id"] == quiz["scenario_id"]
        following = await send(async_client, session, "I would compare verified features against their needs.")
        assert public_event(following, "quiz")["number"] == 3
        assert assess.await_args.args[0] == quiz["scenario"]

        new_question = await send(async_client, session, "", action="next", turn_id="next")
        replay = await send(async_client, session, "", action="next", turn_id="next")
        assert public_event(new_question, "quiz")["number"] == 4
        assert public_event(replay, "quiz") == public_event(new_question, "quiz")

    async def test_grade_failure_keeps_current_scenario(self, async_client, monkeypatch):
        session = "failed-grade"
        await send(async_client, session, "Start quiz")
        monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(side_effect=InvalidAssessment()))
        reply = await send(async_client, session, "I would offer a discount.")
        assert reply[-1]["status"] == "error"
        assert not any(event["type"] == "quiz" for event in reply)
        assert app_state.get_quiz_progress(session).active_id == "scenario_1"

    @pytest.mark.parametrize("answer", (
        "my product has native api",
        "my product is just better",
        "my product is better " * 6,
    ))
    async def test_zero_score_advances_after_feedback(self, async_client, monkeypatch, answer):
        assess = AsyncMock(return_value=assessment(
            0, "Your answer didn’t address the price concern.", "Acknowledge and validate the objection.",
        ))
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "weak-answer"
        await send(async_client, session, "Start quiz")
        reply = await send(async_client, session, answer)

        quiz = public_event(reply, "quiz")
        assert quiz["phase"] == "question"
        assert quiz["number"] == 2
        assert quiz["feedback"]["score"] == 0
        assert "Score: 0%." in spoken(reply)
        assert spoken(reply).index("Acknowledge and validate the objection.") < spoken(reply).index(quiz["scenario"])
        assert "criteria" not in public_event(reply, "explanation")
        assess.assert_awaited_once()

    async def test_last_answer_gives_feedback_then_completes_practice(self, async_client, monkeypatch):
        assess = AsyncMock(return_value=assessment(
            50, "You clarified what was blocking the decision.", "Ask for a mutual commitment.",
        ))
        monkeypatch.setattr("src.tutor.assess_answer", assess)
        session = "last-practice-answer"
        current = public_event(await send(async_client, session, "Start quiz"), "quiz")
        for _ in range(1, current["total"]):
            current = public_event(await send(async_client, session, "", action="next"), "quiz")

        reply = await send(async_client, session, "I would ask what is blocking the decision.")
        completed = public_event(reply, "quiz")
        assert completed["phase"] == "complete"
        assert completed["scenario"] is None
        assert completed["feedback"]["scenario_id"] == current["scenario_id"]
        assert spoken(reply).index("Ask for a mutual commitment.") < spoken(reply).index("You’ve completed all")
        assert app_state.get_quiz_progress(session).active_id is None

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
        await send(async_client, session, "Start quiz")
        assert app_state.get_history(session)
        response = await async_client.post("/api/clear", json={"session_id": session})
        assert response.json() == {"status": "cleared"}
        assert app_state.get_history(session) == []
        assert app_state.get_quiz_progress(session) is None

    async def test_grounded_coaching_explanation_and_no_match_fallback(self, async_client, monkeypatch):
        async def fake_coach(question, passages, history, metrics):
            assert "legacy" in question
            assert passages[0].id == "migration-risk"
            yield "Start by identifying the systems and integrations that must keep working."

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


class TestTurnLifecycle:
    async def test_speech_receives_feedback_followed_by_next_question(self, async_client, monkeypatch):
        batches = []

        async def capture_speech(queue, emit, metrics, *, video_audio):
            while (text := await queue.get()) is not None:
                batches.append(text)

        monkeypatch.setattr("src.turns.speak", capture_speech)
        monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=assessment(
            25, "You acknowledged the objection.", "Explain how the savings justify the price.",
        )))
        session = "spoken-auto-advance"
        await send(async_client, session, "Start quiz")
        reply = await send(async_client, session, "I understand the price is a concern.", speak=True)
        speech = "".join(batches)

        assert speech.index("Explain how the savings justify the price.") < speech.index(public_event(reply, "quiz")["scenario"])
        assert " ".join(speech.split()) == " ".join(spoken(reply).split())

    async def test_delayed_speech_does_not_hold_back_text_or_feedback(self, monkeypatch):
        release_audio = asyncio.Event()

        async def fake_speech(queue, emit, metrics, *, video_audio):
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

        async def slow_score(*args):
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
