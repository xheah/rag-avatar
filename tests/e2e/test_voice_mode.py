"""Browser checks for microphone controls and recovery before a voice turn.

Practice-session browser tests cover real WebRTC, VAD and spoken interruptions.
The backend suite covers the legacy control WebSocket independently.
"""

import pytest
from playwright.sync_api import expect

pytestmark = [pytest.mark.e2e, pytest.mark.voice]


def test_microphone_permission_denial_keeps_keyboard_available(text_page):
    text_page.evaluate("""() => {
        navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('Permission denied', 'NotAllowedError');
        };
    }""")
    mic = text_page.get_by_role("button", name="Turn mic on")
    expect(mic).to_have_attribute("aria-pressed", "false")
    text_page.get_by_role("button", name="Turn mic on").click()
    expect(text_page.get_by_role("alert")).to_contain_text("Microphone access was denied.")
    expect(text_page.get_by_role("status")).to_have_text("Connection issue")
    expect(mic).to_have_attribute("aria-pressed", "false")
    text_page.get_by_role("button", name="Type a response").click()
    expect(text_page.get_by_role("textbox", name="Your response")).to_be_focused()


def test_turning_mic_off_during_connect_cancels_capture(text_page):
    text_page.evaluate("""() => {
        navigator.mediaDevices.getUserMedia = () =>
            new Promise(resolve => {
                window.deliverMicStream = () => resolve({
                    getTracks: () => [{ stop: () => { window.captureReleased = true; } }],
                });
            });
    }""")
    text_page.get_by_role("button", name="Turn mic on").click()
    expect(text_page.get_by_role("status")).to_have_text("Connecting microphone")
    text_page.wait_for_function("typeof window.deliverMicStream === 'function'")
    text_page.get_by_role("button", name="Turn mic off").click()
    text_page.evaluate("window.deliverMicStream()")
    text_page.wait_for_function("window.captureReleased === true")
    expect(text_page.get_by_role("status")).to_have_text("Ready")
    expect(text_page.get_by_role("button", name="Turn mic on")).to_have_attribute("aria-pressed", "false")
    expect(text_page.get_by_role("alert")).to_have_count(0)
