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

from tests.practice_helpers import assessment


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

    async def grade(scenario_id, document, answer, metrics, *, passages, language):
        assert "Rubric/Key Points:" in document
        if answer == "I would still be thinking about value.":
            try:
                await asyncio.sleep(30)
            finally:
                grading_disconnected.set()
            raise AssertionError("Interrupted grade was allowed to finish")
        if answer == "my product has native api":
            return assessment(answer, 0, instruction="Acknowledge and validate the objection.")
        if scenario_id == "scenario_2":
            assert "verified features" in answer
            return assessment("verified features", 3, scenario_id=scenario_id, strength="You compared features fairly.")
        assert "too expensive" in document and "value" in answer
        return assessment(answer, 2, strength="You acknowledged the price concern.",
                          instruction="Ask what outcome would justify the cost.")

    async def talk(text_queue, emit, metrics, *, video_audio, language, voice_id):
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

    async def transcribe(track, get_channel, *, session_id=None, language="en"):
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

    async def coach(question, passages, history, metrics, *, language):
        assert passages[0].id == "price-objection"
        yield "Ask what outcome would justify a higher price."

    with (
        patch.dict("os.environ", {"DEEPGRAM_API_KEY": "local-browser-fixture", "TUTOR_SESSION_SECRET": ""}),
        patch("src.tutor.assess_answer", grade),
        patch("src.turns.speak", talk),
        patch("src.api.speak", talk),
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


def test_call_setup_checks_voice_without_adding_a_tutor_turn(practice_server, voice_practice_page):
    _, utterances, _ = practice_server
    page = voice_practice_page
    page.get_by_label("Call settings").click()
    page.get_by_role("button", name="Call setup").click()
    setup = page.get_by_role("dialog", name="Call setup")
    setup.get_by_role("button", name="Test microphone").click()
    expect(setup.get_by_label("Microphone input level")).to_be_visible()
    page.evaluate("window.playBackgroundNoise()")
    page.wait_for_function("document.querySelector('meter').value > 0")
    setup.get_by_role("button", name="Test transcription").click()
    expect(setup.get_by_text("Say the test phrase now.")).to_be_visible()
    utterances.put("My microphone works.")
    expect(setup.get_by_text("My microphone works.")).to_be_visible()
    expect(setup.get_by_text("Transcription received.")).to_be_visible()
    setup.get_by_role("button", name="Play sample reply").click()
    expect(setup.get_by_text("Voice sample finished.")).to_be_visible(timeout=8000)
    page.keyboard.press("Escape")
    expect(setup).to_have_count(0)
    expect(page.get_by_label("Call settings")).to_be_focused()
    expect(page.get_by_role("button", name="Turn mic on")).to_be_visible()
    expect(open_transcript(page).get_by_role("article")).to_have_count(0)


def test_transcript_download_and_bookmarks_survive_reload(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page()
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Ask Nathan").click()
        send_text(page, "How do I handle a price objection?")
        transcript = open_transcript(page)
        transcript.get_by_role("searchbox", name="Search transcript").fill("justify a higher price")
        response = transcript.get_by_role("article", name="Tutor")
        response.get_by_role("button", name="Bookmark excerpt").click()
        response.get_by_role("checkbox", name="Select excerpt").check()
        with page.expect_download() as downloaded:
            transcript.get_by_role("button", name="Export selected (1)").click()
        assert downloaded.value.path().read_text(encoding="utf-8") == (
            "Nathan\nAsk what outcome would justify a higher price.\n"
        )

        page.reload()
        transcript = open_transcript(page)
        transcript.get_by_role("button", name="Bookmarks").click()
        expect(transcript.get_by_role("article", name="Tutor")).to_contain_text("justify a higher price")
    finally:
        page.close()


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
        expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")

        send_text(page, "my product has native api")
        expect(page.get_by_role("group", name="Practice progress").get_by_text("Attempt 1", exact=True)).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Acknowledge and validate the objection.")
        actions = page.get_by_role("group", name="After your attempt")
        retry = actions.get_by_role("button", name="Retry objection")
        expect(retry).to_be_focused()
        expect(retry).to_have_css("background-color", "rgb(197, 235, 209)")
        page.set_viewport_size({"width": 320, "height": 500})
        expect(actions).to_be_in_viewport(ratio=1)
        expect(page.get_by_role("button", name="Read objection")).to_be_in_viewport(ratio=1)
        for name in ("Retry objection", "Next scenario", "Review feedback"):
            expect(actions.get_by_role("button", name=name)).to_be_in_viewport(ratio=1)
        page.set_viewport_size({"width": 1280, "height": 800})
        page.get_by_role("button", name="Review feedback").click()
        feedback = page.get_by_role("dialog", name="Assessment feedback")
        expect(feedback).to_contain_text("0%")
        requirements = feedback.get_by_role("button", name="Scenario requirements")
        requirements.evaluate("""button => {
            const panel = document.getElementById(button.getAttribute('aria-controls'));
            window.requirementsTransitions = 0;
            panel.addEventListener('transitionrun', event => {
                if (event.target === panel && event.propertyName === 'grid-template-rows') {
                    window.requirementsTransitions++;
                }
            });
        }""")
        requirements.press("Enter")
        expect(requirements).to_have_attribute("aria-expanded", "true")
        requirements_panel = feedback.get_by_role("region", name="Scenario requirements")
        expect(requirements_panel.get_by_role("listitem").filter(
            has_text="Acknowledge and validate the objection.",
        )).to_be_visible()
        page.wait_for_function("window.requirementsTransitions === 1")
        requirements.press("Space")
        page.wait_for_function("window.requirementsTransitions === 2")
        expect(requirements).to_have_attribute("aria-expanded", "false")
        expect(requirements).to_be_focused()
        page.emulate_media(reduced_motion="reduce")
        requirements.press("Enter")
        expect(requirements_panel).to_have_css("transition-property", "none")
        page.emulate_media(reduced_motion="no-preference")
        page.keyboard.press("Escape")
        expect(feedback).to_have_count(0)
        expect(page.get_by_role("button", name="Review feedback")).to_be_focused()

        page.get_by_role("button", name="Retry objection").click()
        expect(page.get_by_role("group", name="Practice progress").get_by_text("Attempt 2", exact=True)).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        send_text(page, "I understand the cost. Which outcomes would justify the value?")
        page.get_by_role("button", name="Review feedback").click()
        feedback.get_by_role("button", name="Compare attempts").click()
        comparison = feedback.get_by_role("region", name="Compare attempts")
        expect(comparison).to_contain_text("0% → 50% (+50 points)")
        expect(comparison).to_contain_text("Which outcomes would justify the value?")
        feedback.get_by_role("button", name="Previous attempts").click()
        history = feedback.get_by_role("region", name="Previous attempts")
        history.get_by_role("button", name="Scenario 1 · Attempt 1 0%").click()
        expect(history.get_by_role("region", name="Scenario 1 · Attempt 1 0%")).to_contain_text(
            "Acknowledge and validate the objection.",
        )
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Next scenario").click()
        expect(page.get_by_text("Scenario 2 of 10", exact=True)).to_be_visible()

        send_text(page, "I would compare verified features and discuss their value for the buyer. " * 22)
        expect(page.get_by_role("button", name="Review feedback")).to_be_visible()
        expect(page.get_by_role("button", name="Next scenario")).to_be_enabled()
        drawer = open_transcript(page)
        expect(drawer).to_be_visible()
        assert stage.bounding_box() == bounds
        for width, height in ((1280, 800), (360, 640)):
            page.set_viewport_size({"width": width, "height": height})
            log = drawer.get_by_role("log", name="Chat messages")
            toolbar = drawer.get_by_role("button", name="Practice history").bounding_box()
            log_box = log.bounding_box()
            assert 0 <= log_box["y"] - toolbar["y"] - toolbar["height"] < 24
            assert log.evaluate("node => node.scrollHeight > node.clientHeight && node.scrollTop === 0")
            expect(log.get_by_role("article").first).to_be_in_viewport()
        page.set_viewport_size({"width": 1280, "height": 800})
        answer = drawer.get_by_role("article", name="Tutor").last.locator(".message-copy")
        expect(answer).to_contain_text("You compared features fairly.")
        thinking = drawer.get_by_text("Reply details", exact=True).last
        details = thinking.locator("xpath=..")
        expect(details).to_have_js_property("open", False)
        thinking.focus()
        page.keyboard.press("Enter")
        expect(details.get_by_text("Clarify what the prospect needs.", exact=True)).to_be_visible()
        page.keyboard.press("Space")
        expect(details).to_have_js_property("open", False)
        drawer.get_by_role("button", name="Close transcript").click()
        expect(page.get_by_role("button", name="Open transcript")).to_be_focused()

        page.get_by_role("button", name="Next scenario").click()
        expect(page.get_by_text("Scenario 3 of 10", exact=True)).to_be_visible()
        page.get_by_role("button", name="Ask Nathan").click()
        expect(page.get_by_text("Scenario 3 of 10", exact=True)).to_have_count(0)
        send_text(page, "How do I handle a price objection?")
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Ask what outcome would justify a higher price.")
        page.get_by_role("button", name="Practice", exact=True).click()
        for number in range(3, 11):
            progress = page.locator(".practice-progress")
            expect(progress.get_by_text(f"Scenario {number} of 10", exact=True)).to_be_visible()
            page.get_by_role("button", name="Read objection").click()
            scenario = page.get_by_role("dialog", name="Current scenario")
            expect(scenario).to_be_visible()
            scenario.get_by_role("button", name="Skip scenario").click()
        page.get_by_role("button", name="Practice summary").click()
        summary = page.get_by_role("dialog", name="Practice summary")
        expect(summary).to_be_visible()
        expect(summary).to_contain_text("Practice complete")
        expect(summary).to_contain_text("3 responses assessed")
        expect(summary).to_contain_text("2 completed · 8 skipped · 0 unfinished")
        expect(summary).to_contain_text("0%")
        expect(summary).to_contain_text("75%")
        expect(summary.get_by_text("Scenario 3", exact=False)).to_have_count(0)
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="Review feedback")).to_have_count(0)

        page.set_viewport_size({"width": 320, "height": 500})
        page.get_by_role("button", name="Type a response").click()
        expect(page.get_by_role("textbox", name="Your response")).to_be_in_viewport(ratio=1.0)
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name="Type a response")).to_be_focused()
        page.get_by_label("Call settings").click()
        page.get_by_role("button", name="Clear chat").click()
        page.get_by_role("alertdialog", name="Clear chat history").get_by_role("button", name="Delete history").click()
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
            window.playBackgroundNoise = () => {
                const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
                const data = buffer.getChannelData(0);
                let seed = 101;
                for (let i = 0; i < data.length; i++) {
                    seed = (seed * 16807) % 2147483647;
                    data[i] = (seed / 2147483647 - 0.5) * 0.016;
                }
                const noise = context.createBufferSource();
                noise.micFixture = true;
                noise.buffer = buffer;
                noise.connect(destination);
                noise.start();
            };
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


def test_push_to_talk_releases_one_transcribed_turn(practice_server, voice_practice_page):
    _, utterances, _ = practice_server
    page = voice_practice_page
    page.get_by_label("Call settings").click()
    page.get_by_label("Microphone mode").select_option("push")
    page.keyboard.press("Escape")
    page.get_by_role("button", name="Enable push-to-talk").click()
    hold = page.get_by_role("button", name="Hold to talk")
    expect(hold).to_have_attribute("aria-disabled", "false", timeout=15_000)
    requests = []
    page.on("request", lambda request: requests.append(request) if request.url.endswith("/api/chat_stream") else None)

    hold.hover()
    page.mouse.down()
    try:
        expect(hold).to_have_attribute("aria-pressed", "true")
        utterances.put("How do I handle a price objection?")
        expect(page.get_by_label("Live transcript")).to_contain_text("price objection")
        assert not requests
    finally:
        page.mouse.up()

    page.wait_for_event("request", predicate=lambda request: request.url.endswith("/api/chat_stream"))
    assert [request.post_data_json["message"] for request in requests] == ["How do I handle a price objection?"]
    expect(hold).to_have_attribute("aria-pressed", "false")


def test_voice_practice_uses_the_same_feedback_and_can_stop_audio(practice_server, voice_practice_page):
    _, utterances, _ = practice_server
    page = voice_practice_page
    utterances.put("Start practice")
    expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
    expect(page.get_by_role("status")).to_have_text("Prospect speaking")
    expect(page.get_by_label("Nathan’s speech captions")).to_have_text("Your product")
    page.get_by_role("button", name="Stop reply").click()
    expect(page.get_by_role("status")).to_have_text("Listening")

    utterances.put("I would acknowledge the price and ask about value.")
    expect(page.get_by_label("Your speech captions")).to_contain_text("I would acknowledge the price")
    expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Stop reply")).to_be_visible()
    page.get_by_role("button", name="Stop reply").click()
    expect(page.get_by_role("status")).to_have_text("Listening")
    drawer = open_transcript(page)
    answer = drawer.get_by_role("article", name="Tutor").last.locator(".message-copy")
    expect(answer).to_contain_text("Ask what outcome would justify the cost.")
    drawer.get_by_text("Reply details", exact=True).last.click()
    expect(drawer.get_by_text("Clarify what the prospect needs.", exact=True)).to_be_visible()



def test_spoken_interrupt_cancels_audio_then_a_pending_grade(practice_server, voice_practice_page):
    _, utterances, grading_disconnected = practice_server
    page = voice_practice_page
    status = page.get_by_role("status")
    captions = page.get_by_label("Nathan’s speech captions")
    utterances.put("Start practice")
    expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
    expect(captions).to_have_text("Your product")
    initial = page.evaluate("window.replyAudio")
    page.evaluate("window.playBackgroundNoise()")
    page.wait_for_timeout(450)
    assert page.evaluate("window.replyAudio.stopped") == initial["stopped"]
    expect(status).to_have_text("Prospect speaking")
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
    expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Review feedback")).to_have_count(0)
    assert page.evaluate("window.replyAudio") == audio

    page.wait_for_function("window.micUtteranceEndedAt && performance.now() - window.micUtteranceEndedAt >= 500")
    utterances.put("I would acknowledge the price and ask about value.")
    expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Review feedback")).to_be_visible()
    expect(status).to_have_text("Nathan is coaching")
    expect(status).to_have_text("Listening", timeout=7000)
    drawer = open_transcript(page)
    expect(drawer.get_by_role("article", name="You")).to_have_count(3)
    expect(drawer.get_by_text("Ask what outcome would justify the cost.", exact=False)).to_have_count(1)


def test_reload_opens_ready_screen_and_keeps_practice_history(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page()
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        send_text(page, "I would acknowledge the price and ask about value.")
        expect(page.get_by_role("button", name="Review feedback")).to_be_visible()

        page.reload()
        transcript = open_transcript(page)
        transcript.get_by_role("button", name="Practice history").click()
        history = page.get_by_role("dialog", name="Practice history")
        expect(history.get_by_role("button", name="Scenario 1 · Attempt 1 50%")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name="Start practice")).to_be_enabled()
        expect(page.get_by_role("button", name="End practice")).to_have_count(0)
        expect(page.get_by_label("Nathan’s speech captions")).to_have_count(0)

        page.get_by_role("button", name="Resume practice").click()
        expect(page.get_by_role("button", name="Review feedback")).to_be_visible()
        page.get_by_role("button", name="Retry objection").click()
        expect(page.get_by_text("Attempt 2", exact=True)).to_be_visible()
        page.reload()
        page.get_by_role("button", name="Resume practice").click()
        expect(page.get_by_text("Attempt 2", exact=True)).to_be_visible()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        page.reload()

        send_text(page, "How do I handle a price objection?")
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Ask what outcome would justify a higher price.")
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        expect(page.get_by_role("group", name="Practice progress").get_by_text("Attempt 1", exact=True)).to_be_visible()
    finally:
        page.close()


def test_video_token_failure_keeps_rive_and_practice_available(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page()
    try:
        page.route("**/api/avatar/video", lambda route: route.fulfill(status=502, json={"detail": "Unavailable"}))
        page.goto(url)
        page.get_by_label("Call settings").click()
        page.get_by_role("button", name="Photorealistic").click()
        expect(page.get_by_text("Couldn’t start the video avatar. The animated avatar is ready.")).to_be_visible()
        expect(page.locator(".avatar-frame__video")).to_be_hidden()
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
    finally:
        page.close()


def test_mandarin_practice_resumes_in_same_browser_without_practice_data_menu(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page()
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_label("Call settings").click()
        expect(page.get_by_role("button", name="Practice data")).to_have_count(0)
        expect(page.get_by_role("button", name="Clear chat")).to_be_visible()
        page.get_by_label("Conversation language").select_option("zh")
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("你们的产品太贵了")
        page.reload()
        page.get_by_role("button", name="Resume practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("你们的产品太贵了")
    finally:
        page.close()


def test_drawer_slides_from_screen_edge_and_restores_focus(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page(viewport={"width": 1280, "height": 800}, reduced_motion="no-preference")
    try:
        page.goto(url)
        page.evaluate("""() => {
            window.drawerSlides = [];
            document.addEventListener('transitionrun', event => {
                if (event.propertyName !== 'translate' || event.pseudoElement
                    || !event.target.matches('.conversation-drawer')) return;
                const animation = event.target.getAnimations().find(item => item.transitionProperty === 'translate');
                window.drawerSlides.push(animation.effect.getKeyframes().map(frame => frame.translate));
            });
        }""")
        opener = page.get_by_role("button", name="Open transcript")
        drawer = page.get_by_role("dialog", name="Transcript")
        close = drawer.get_by_role("button", name="Close transcript")

        opener.press("Enter")
        page.wait_for_function("window.drawerSlides.length === 1")
        assert page.evaluate("window.drawerSlides[0][0]").split()[0] == "100%"
        expect(close).to_be_focused()
        page.keyboard.press("Escape")
        page.wait_for_function("window.drawerSlides.length === 2")
        assert page.evaluate("window.drawerSlides[1][1]").split()[0] == "100%"
        expect(drawer).to_have_count(0)
        expect(opener).to_be_focused()

        page.set_viewport_size({"width": 360, "height": 640})
        opener.click()
        page.wait_for_function("window.drawerSlides.length === 3")
        assert page.evaluate("window.drawerSlides[2][0]").split()[-1] == "100%"
        close.click()
        page.wait_for_function("window.drawerSlides.length === 4")
        assert page.evaluate("window.drawerSlides[3][1]").split()[-1] == "100%"
        expect(drawer).to_have_count(0)

        page.emulate_media(reduced_motion="reduce")
        opener.click()
        expect(drawer).to_have_css("transition-property", "none")
        page.keyboard.press("Escape")
        expect(drawer).to_have_count(0)
        expect(opener).to_be_focused()
        assert page.evaluate("window.drawerSlides.length") == 4
    finally:
        page.close()


@pytest.mark.parametrize("viewport", [
    {"width": 1280, "height": 800}, {"width": 320, "height": 400}, {"width": 736, "height": 360},
])
def test_response_input_grows_with_wrapping_and_scrolls_at_its_limit(practice_server, text_browser, viewport):
    url, _, _ = practice_server
    page = text_browser.new_page(viewport=viewport)
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        page.get_by_role("button", name="Type a response").click()
        box = page.get_by_role("textbox", name="Your response")
        initial = box.bounding_box()
        box.fill("This sentence wraps automatically as the learner types. " * 5)
        grown = box.bounding_box()
        assert grown["height"] > initial["height"]
        assert grown["width"] == initial["width"]
        box.fill("draft")
        box.press("Shift+Enter")
        box.press("Shift+Enter")
        expect(box).to_have_value("draft\n\n")
        assert box.bounding_box()["height"] > initial["height"]
        box.fill("A longer draft with more lines. " * 100)
        cap = box.bounding_box()["height"]
        assert box.evaluate("node => node.scrollHeight > node.clientHeight")
        assert cap <= 192
        expect(box).to_be_in_viewport(ratio=1.0)
        expect(page.get_by_role("button", name="Send response")).to_be_in_viewport(ratio=1.0)
        expect(page.get_by_role("button", name="End practice")).to_be_in_viewport(ratio=1.0)
        top = page.locator(".stage-top").bounding_box()
        caption = page.locator(".speech-caption").bounding_box()
        assert top["y"] + top["height"] <= caption["y"]
        box.fill("")
        assert box.bounding_box()["height"] == initial["height"]
    finally:
        page.close()



def test_silent_reply_stays_readable_with_captions_off(practice_server, text_browser):
    url, _, _ = practice_server
    page = text_browser.new_page(viewport={"width": 375, "height": 812})
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        page.get_by_role("button", name="Captions").click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("too expensive")
        expect(page.get_by_role("button", name="Captions")).to_have_attribute("aria-pressed", "false")
        send_text(page, "I would acknowledge the price and ask about value.")
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("Ask what outcome")
        page.get_by_role("button", name="Review feedback").click()
        expect(page.get_by_role("dialog", name="Assessment feedback")).to_contain_text("50%")
    finally:
        page.close()
