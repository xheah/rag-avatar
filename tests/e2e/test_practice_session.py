"""Browser practice against FastAPI with fixture grading, synthesis, and transcription."""

import asyncio
import base64
import json
import math
from queue import Empty, SimpleQueue
import socket
import struct
from threading import Thread
import time
from unittest.mock import patch

from playwright.sync_api import expect
import pytest
import uvicorn

from src.llm.prompts import QuizFeedback
from src.llm.tutor import GradeAssessment


@pytest.fixture
def practice_server():
    from src.api import FRONTEND, app

    if not (FRONTEND / "index.html").exists():
        pytest.skip("Build the React site before running the browser practice tests.")
    utterances = SimpleQueue()
    rate = 24_000
    samples = [0.15 * math.sin(i * 2 * math.pi * 180 / rate) for i in range(rate // 5)]
    packet = base64.b64encode(struct.pack(f"<{len(samples)}f", *samples)).decode()

    async def grade(question, document, answer, metrics):
        assert "Rubric/Key Points:" in document
        if "Competitor X" in question:
            assert "verified features" in answer
            score, strength, next_step = (
                67, "You compared features fairly.", "Tie that comparison to the buyer’s workflow.",
            )
        else:
            assert "too expensive" in question
            if answer == "my product has native api":
                score, strength, next_step = (
                    0, "You mentioned a feature.", "Acknowledge and validate the objection.",
                )
            else:
                assert "value" in answer
                score, strength, next_step = (
                    50, "You acknowledged the price concern.", "Ask what outcome would justify the cost.",
                )
        return GradeAssessment(
            f"Score: {score}%. {strength} {next_step}",
            QuizFeedback(score=score, strength=strength, next_step=next_step),
        )

    async def talk(text_queue, emit, metrics, *, video_audio):
        await text_queue.get()
        await emit({"type": "phoneme_timestamps", "content": {
            "phonemes": ["ɑ", "m"], "start": [0.02, 0.15], "end": [0.14, 0.19],
        }})
        for _ in range(6):
            await emit({"type": "audio_chunk", "content": packet, "sample_rate": rate, "encoding": "pcm_f32le"})
            await asyncio.sleep(0.07)

    async def transcribe(track, get_channel):
        # Wait for microphone data to traverse the real WebRTC connection.
        await track.recv()
        while True:
            channel = get_channel()
            if channel and channel.readyState == "open":
                try:
                    reply = utterances.get_nowait()
                except Empty:
                    pass
                else:
                    channel.send(json.dumps({"type": "Results", "is_final": True, "speech_final": True,
                                             "channel": {"alternatives": [{"transcript": reply}]}}))
            await asyncio.sleep(0.02)

    async def coach(question, passages, history, metrics):
        assert passages[0].id == "price-objection"
        yield "Ask what outcome would justify a higher price."

    with (
        patch.dict("os.environ", {"DEEPGRAM_API_KEY": "local-browser-fixture", "TUTOR_SESSION_SECRET": ""}),
        patch("src.tutor.assess_answer", grade),
        patch("src.turns.speak", talk),
        patch("src.api.process_audio_track", transcribe),
        patch("src.tutor.stream_coaching", coach),
        socket.socket() as listener,
    ):
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", ws="websockets-sansio"))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            yield f"http://127.0.0.1:{port}", utterances
        finally:
            server.should_exit = True
            thread.join(timeout=5)


def send_text(page, text):
    box = page.get_by_role("textbox", name="Your response")
    box.fill(text)
    expect(page.get_by_role("button", name="Send response")).to_be_enabled()
    box.press("Enter")


def test_text_practice_uses_score_and_expandable_explanation(practice_server, text_browser):
    url, _ = practice_server
    page = text_browser.new_page(viewport={"width": 1280, "height": 800})
    try:
        page.goto(url)
        expect(page.locator(".avatar-frame__canvas[data-ready=true]")).to_be_visible(timeout=8000)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Start quiz").click()
        expect(page.get_by_role("heading", name="Scenario 1 of 10")).to_be_visible()

        send_text(page, "my product has native api")
        answer = page.get_by_role("article", name="Tutor").last.locator(".message-copy")
        expect(answer).to_contain_text("Score: 0%.")
        expect(answer).to_contain_text("Acknowledge and validate the objection.")
        expect(answer).to_contain_text("How does your product differ from Competitor X?")
        expect(page.get_by_role("heading", name="Scenario 2 of 10")).to_be_visible()

        send_text(page, "I would compare verified features and discuss their value for the buyer.")
        expect(answer).to_contain_text("Score: 67%.")
        expect(answer).to_contain_text("You compared features fairly.")
        expect(page.get_by_role("heading", name="Scenario 3 of 10")).to_be_visible()
        thinking = page.get_by_text("Thinking", exact=True).last
        details = thinking.locator("xpath=..")
        expect(details).to_have_js_property("open", False)
        thinking.focus()
        page.keyboard.press("Enter")
        expect(details).to_have_js_property("open", True)
        expect(details.get_by_text("I graded your answer to scenario 2", exact=False)).to_be_visible()
        page.keyboard.press("Space")
        expect(details).to_have_js_property("open", False)

        page.get_by_role("button", name="Ask Nathan").click()
        send_text(page, "How do I handle a price objection?")
        expect(page.get_by_text("Ask what outcome would justify a higher price.")).to_be_visible()
        page.get_by_text("Thinking", exact=True).last.click()
        expect(page.get_by_text("Responding to a price objection")).to_be_visible()

        page.set_viewport_size({"width": 320, "height": 500})
        expect(page.get_by_role("textbox", name="Your response")).to_be_in_viewport(ratio=1.0)
        page.get_by_role("button", name="Clear chat").click()
        expect(page.get_by_role("log")).to_be_empty()
    finally:
        page.close()


def test_voice_practice_uses_the_same_feedback_and_can_stop_audio(practice_server, playwright_ctx):
    url, utterances = practice_server
    browser = playwright_ctx.chromium.launch(args=[
        "--no-sandbox", "--disable-features=WebRtcHideLocalIpsWithMdns",
    ])
    context = browser.new_context(permissions=["microphone"], viewport={"width": 390, "height": 844},
                                  reduced_motion="reduce")
    try:
        page = context.new_page()
        # A real silent audio track keeps this test independent of microphone
        # devices and headless Chromium's audio-capture support.
        page.add_init_script("""navigator.mediaDevices.getUserMedia = async () => {
            const context = new AudioContext();
            const destination = context.createMediaStreamDestination();
            const source = context.createConstantSource();
            source.offset.value = 0;
            source.connect(destination);
            source.start();
            await context.resume();
            const [track] = destination.stream.getAudioTracks();
            const stop = track.stop.bind(track);
            track.stop = () => { stop(); void context.close(); };
            return destination.stream;
        };""")
        diagnostics = []
        page.on("pageerror", lambda error: diagnostics.append(str(error)))
        page.on("response", lambda response: diagnostics.append(f"{response.status} {response.url}")
                if "/api/" in response.url else None)
        page.goto(url)
        page.get_by_role("button", name="Turn mic on").click()
        try:
            expect(page.get_by_role("status")).to_have_text("Listening", timeout=15_000)
        except AssertionError as error:
            raise AssertionError(f"{diagnostics} {page.get_by_role('alert').all_text_contents()}") from error
        utterances.put("Start quiz")
        expect(page.get_by_role("heading", name="Scenario 1 of 10")).to_be_visible()
        expect(page.get_by_role("status")).to_have_text("Speaking")
        page.get_by_role("button", name="Stop reply").click()
        expect(page.get_by_role("status")).to_have_text("Listening")

        utterances.put("I would acknowledge the price and ask about value.")
        expect(page.get_by_role("article", name="Tutor").last.locator(".message-copy")).to_contain_text(
            "How does your product differ from Competitor X?",
        )
        expect(page.get_by_role("article", name="Tutor").last.locator(".message-copy")).to_contain_text(
            "Score: 50%.",
        )
        expect(page.get_by_role("heading", name="Scenario 2 of 10")).to_be_visible()
        expect(page.get_by_role("button", name="Stop reply")).to_be_visible()
        page.get_by_role("button", name="Stop reply").click()
        expect(page.get_by_role("status")).to_have_text("Listening")
        page.get_by_text("Thinking", exact=True).last.click()
        expect(page.get_by_text("I graded your answer to scenario 1", exact=False)).to_be_visible()
    finally:
        context.close()
        browser.close()
