"""Browser practice against FastAPI with fixture grading, synthesis, and transcription."""

import asyncio
import base64
import json
import math
from pathlib import Path
from queue import Empty, SimpleQueue
import socket
import struct
from threading import Event, Thread
import time
from unittest.mock import patch

from playwright.sync_api import TimeoutError as BrowserTimeout, expect
import pytest
import uvicorn

from src.llm.prompts import QuizFeedback
from src.llm.tutor import GradeAssessment


@pytest.fixture
def practice_server():
    from src import turns
    from src.api import FRONTEND, app

    if not (FRONTEND / "index.html").exists():
        pytest.skip("Build the React site before running the browser practice tests.")
    utterances = SimpleQueue()
    grading_disconnected = Event()
    rate = 24_000
    samples = [0.15 * math.sin(i * 2 * math.pi * 180 / rate) for i in range(rate // 5)]
    packet = base64.b64encode(struct.pack(f"<{len(samples)}f", *samples)).decode()

    async def grade(question, document, answer, metrics):
        assert "Rubric/Key Points:" in document
        if answer == "I would still be thinking about value.":
            try:
                await asyncio.sleep(30)
            finally:
                grading_disconnected.set()
            raise AssertionError("Interrupted grade was allowed to finish")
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
        await emit({"type": "word_timestamps", "content": {
            "words": ["Your", "product"], "start": [0.02, 0.15], "end": [0.14, 0.4],
        }})
        for _ in range(15):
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
        starting_turns = turns.active_turns
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            yield f"http://127.0.0.1:{port}", utterances, grading_disconnected
        finally:
            server.should_exit = True
            thread.join(timeout=5)
            assert not thread.is_alive()
            assert turns.active_turns == starting_turns, "A disconnected client leaked a turn slot"


def send_text(page, text):
    page.get_by_role("button", name="Type a response").click()
    box = page.get_by_role("textbox", name="Your response")
    expect(box).to_be_focused()
    box.fill(text)
    expect(page.get_by_role("button", name="Send response")).to_be_enabled()
    box.press("Enter")
    expect(box).to_have_count(0)


def open_transcript(page):
    page.get_by_role("button", name="Open transcript").click()
    return page.get_by_role("dialog", name="Transcript")


def test_text_practice_drawers_and_completed_round(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page(viewport={"width": 1280, "height": 800})
    try:
        page.goto(url)
        expect(page.locator(".avatar-frame__canvas[data-ready=true]")).to_be_visible(timeout=8000)
        expect(page.get_by_role("dialog")).to_have_count(0)
        expect(page.get_by_role("textbox")).to_have_count(0)
        stage = page.locator(".avatar-stage")
        bounds = stage.bounding_box()
        assert bounds["width"] / 1280 > 0.95
        assert 0.85 <= bounds["height"] / 800 <= 0.95
        backdrop = page.locator(".avatar-stage__backdrop")
        assert backdrop.evaluate("(image) => image.decode().then(() => image.naturalWidth)") > 0

        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_role("button", name="Scenario 1 of 10")).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")

        send_text(page, "my product has native api")
        expect(page.get_by_role("button", name="Scenario 2 of 10")).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Score: 0%.")
        page.get_by_role("button", name="0% View feedback").click()
        assessment = page.get_by_role("dialog", name="Assessment feedback")
        expect(assessment).to_contain_text("0%")
        expect(assessment).to_contain_text("Acknowledge and validate the objection.")
        assessment.get_by_text("Rubric criteria", exact=True).click()
        expect(assessment.get_by_role("listitem").filter(has_text="Acknowledge and validate the objection.")).to_be_visible()
        page.keyboard.press("Escape")
        expect(assessment).to_have_count(0)
        expect(page.get_by_role("button", name="0% View feedback")).to_be_focused()

        send_text(page, "I would compare verified features and discuss their value for the buyer.")
        expect(page.get_by_role("button", name="Scenario 3 of 10")).to_be_visible()
        drawer = open_transcript(page)
        expect(drawer).to_be_visible()
        assert stage.bounding_box() == bounds
        answer = drawer.get_by_role("article", name="Tutor").last.locator(".message-copy")
        expect(answer).to_contain_text("Score: 67%.")
        expect(answer).to_contain_text("You compared features fairly.")
        thinking = drawer.get_by_text("Thinking", exact=True).last
        details = thinking.locator("xpath=..")
        expect(details).to_have_js_property("open", False)
        thinking.focus()
        page.keyboard.press("Enter")
        expect(details.get_by_text("I graded your answer to scenario 2", exact=False)).to_be_visible()
        page.keyboard.press("Space")
        expect(details).to_have_js_property("open", False)
        drawer.get_by_role("button", name="Close transcript").click()
        expect(page.get_by_role("button", name="Open transcript")).to_be_focused()

        page.get_by_role("button", name="Ask Nathan").click()
        expect(page.get_by_role("button", name="Scenario 3 of 10")).to_have_count(0)
        send_text(page, "How do I handle a price objection?")
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Ask what outcome would justify a higher price.")
        page.get_by_role("button", name="Practice", exact=True).click()
        for number in range(3, 11):
            page.get_by_role("button", name=f"Scenario {number} of 10").click()
            scenario = page.get_by_role("dialog", name="Current scenario")
            expect(scenario).to_be_visible()
            scenario.get_by_role("button", name="Skip scenario").click()
        summary = page.get_by_role("dialog", name="Practice summary")
        expect(summary).to_be_visible()
        expect(summary).to_contain_text("Practice complete")
        expect(summary).to_contain_text("2 responses assessed")
        expect(summary).to_contain_text("0%")
        expect(summary).to_contain_text("67%")
        expect(summary.get_by_text("Scenario 3", exact=False)).to_have_count(0)
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_role("button", name="Scenario 1 of 10")).to_be_visible()
        expect(page.get_by_role("button", name="View feedback")).to_have_count(0)

        page.set_viewport_size({"width": 320, "height": 500})
        page.get_by_role("button", name="Type a response").click()
        expect(page.get_by_role("textbox", name="Your response")).to_be_in_viewport(ratio=1.0)
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name="Type a response")).to_be_focused()
        page.get_by_label("Call settings").click()
        page.get_by_role("button", name="Clear chat").click()
        expect(page.get_by_text("Chat history cleared.")).to_be_visible()
        expect(open_transcript(page).get_by_role("article")).to_have_count(0)
    finally:
        page.close()


@pytest.fixture
def voice_practice_page(practice_server, playwright_ctx):
    url, _, _ = practice_server
    browser = playwright_ctx.chromium.launch(args=[
        "--no-sandbox", "--disable-features=WebRtcHideLocalIpsWithMdns",
    ])
    context = browser.new_context(permissions=["microphone"], viewport={"width": 390, "height": 844},
                                  reduced_motion="reduce")
    try:
        page = context.new_page()
        # Inject audio into a real WebRTC track and run the shipping VAD model.
        page.add_init_script("""
        window.replyAudio = { started: 0, stopped: 0 };
        const start = AudioBufferSourceNode.prototype.start;
        const stopSource = AudioBufferSourceNode.prototype.stop;
        AudioBufferSourceNode.prototype.start = function (...args) {
            if (!this.micFixture) window.replyAudio.started++;
            return start.apply(this, args);
        };
        AudioBufferSourceNode.prototype.stop = function (...args) {
            if (!this.micFixture) window.replyAudio.stopped++;
            return stopSource.apply(this, args);
        };
        const WorkletNode = window.AudioWorkletNode;
        window.AudioWorkletNode = class extends WorkletNode {
            constructor(...args) {
                super(...args);
                if (args[1] === 'vad-helper-worklet') window.vadReady = true;
            }
        };
        navigator.mediaDevices.getUserMedia = async () => {
            const context = new AudioContext();
            const destination = context.createMediaStreamDestination();
            const source = context.createConstantSource();
            source.offset.value = 0;
            source.connect(destination);
            source.start();
            await context.resume();
            const recording = Uint8Array.from(atob(window.micRecording), char => char.charCodeAt(0)).buffer;
            const speech = await context.decodeAudioData(recording);
            window.interrupt = () => {
                const input = context.createBufferSource();
                input.micFixture = true;
                input.buffer = speech;
                input.connect(destination);
                window.micUtteranceEndedAt = null;
                input.onended = () => { window.micUtteranceEndedAt = performance.now(); };
                // Skip the pause before the last spoken phrase in the recording.
                input.start(0, 1.86);
                return performance.now();
            };
            const [track] = destination.stream.getAudioTracks();
            const stop = track.stop.bind(track);
            track.stop = () => { stop(); void context.close(); };
            return destination.stream;
        };""")
        diagnostics = []
        page.on("pageerror", lambda error: diagnostics.append(str(error)))
        page.on("console", lambda message: diagnostics.append(message.text))
        page.on("response", lambda response: diagnostics.append(f"{response.status} {response.url}")
                if "/api/" in response.url or "vad" in response.url or "ort-" in response.url else None)
        page.goto(url)
        recording = Path(__file__).resolve().parents[2] / "frontend/public/hmm-letsseee.wav"
        page.evaluate("recording => { window.micRecording = recording; }",
                      base64.b64encode(recording.read_bytes()).decode())
        page.get_by_role("button", name="Turn mic on").click()
        try:
            expect(page.get_by_role("status")).to_have_text("Listening", timeout=15_000)
            page.wait_for_function("window.vadReady", timeout=5000)
        except (AssertionError, BrowserTimeout) as error:
            raise AssertionError(f"{diagnostics} {page.get_by_role('alert').all_text_contents()}") from error
        yield page
    finally:
        context.close()
        browser.close()


def test_voice_practice_uses_the_same_feedback_and_can_stop_audio(practice_server, voice_practice_page):
    _, utterances, _ = practice_server
    page = voice_practice_page
    utterances.put("Start practice")
    expect(page.get_by_role("button", name="Scenario 1 of 10")).to_be_visible()
    expect(page.get_by_role("status")).to_have_text("Nathan speaking")
    expect(page.get_by_label("Nathan’s speech captions")).to_have_text("Your product")
    page.get_by_role("button", name="Stop reply").click()
    expect(page.get_by_role("status")).to_have_text("Listening")

    utterances.put("I would acknowledge the price and ask about value.")
    expect(page.get_by_label("Your speech captions")).to_contain_text("I would acknowledge the price")
    expect(page.get_by_role("button", name="Scenario 2 of 10")).to_be_visible()
    expect(page.get_by_role("button", name="Stop reply")).to_be_visible()
    page.get_by_role("button", name="Stop reply").click()
    expect(page.get_by_role("status")).to_have_text("Listening")
    drawer = open_transcript(page)
    answer = drawer.get_by_role("article", name="Tutor").last.locator(".message-copy")
    expect(answer).to_contain_text("How does your product differ from Competitor X?")
    expect(answer).to_contain_text("Score: 50%.")
    drawer.get_by_text("Thinking", exact=True).last.click()
    expect(drawer.get_by_text("I graded your answer to scenario 1", exact=False)).to_be_visible()



def test_spoken_interrupt_cancels_audio_then_a_pending_grade(practice_server, voice_practice_page):
    _, utterances, grading_disconnected = practice_server
    page = voice_practice_page
    status = page.get_by_role("status")
    captions = page.get_by_label("Nathan’s speech captions")
    utterances.put("Start practice")
    expect(page.get_by_role("button", name="Scenario 1 of 10")).to_be_visible()
    expect(captions).to_have_text("Your product")
    initial = page.evaluate("window.replyAudio")
    started_at = page.evaluate("window.interrupt()")
    # VAD must stop already queued audio before any transcript arrives.
    expect(status).to_have_text("You’re speaking", timeout=1000)
    assert page.evaluate("performance.now()") - started_at < 1000
    expect(captions).to_have_count(0)
    audio = page.evaluate("window.replyAudio")
    assert audio["stopped"] > initial["stopped"]
    expect(page.get_by_role("dialog")).to_have_count(0)
    # Match Deepgram's default silence window before delivering a final result.
    page.wait_for_function("window.micUtteranceEndedAt && performance.now() - window.micUtteranceEndedAt >= 500")
    assert page.evaluate("window.replyAudio") == audio

    utterances.put("I would still be thinking about value.")
    expect(status).to_have_text("Evaluating response")
    assert not grading_disconnected.is_set()
    page.evaluate("window.interrupt()")
    expect(status).to_have_text("You’re speaking", timeout=1000)
    assert grading_disconnected.wait(timeout=2), "The interrupted browser request left the grader running"
    expect(page.get_by_role("button", name="Scenario 1 of 10")).to_be_visible()
    expect(page.get_by_role("button", name="View feedback")).to_have_count(0)
    assert page.evaluate("window.replyAudio") == audio

    page.wait_for_function("window.micUtteranceEndedAt && performance.now() - window.micUtteranceEndedAt >= 500")
    utterances.put("I would acknowledge the price and ask about value.")
    expect(page.get_by_role("button", name="Scenario 2 of 10")).to_be_visible()
    expect(page.get_by_role("button", name="50% View feedback")).to_be_visible()
    expect(status).to_have_text("Nathan speaking")
    expect(status).to_have_text("Listening", timeout=7000)
    drawer = open_transcript(page)
    expect(drawer.get_by_role("article", name="You")).to_have_count(3)
    expect(drawer.get_by_text("Score: 50%.", exact=False)).to_have_count(1)
