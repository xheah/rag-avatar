"""
tests/e2e/test_text_flow.py
----------------------------
Layer 6 — E2E tests for the text-input chat flow.

These tests do NOT require voice mode, real API keys, or WAV fixtures.
They drive the app exactly as a user with a keyboard would, verifying the
complete request → SSE stream → UI update cycle in a real Chromium browser.

Prerequisites
  - Backend:  uvicorn src.api:app --port 8000
  - Frontend: cd frontend && npm run dev
  or set BACKEND_URL / FRONTEND_URL env vars.

Marks
  - @pytest.mark.e2e  — can be excluded from fast CI with -m "not e2e"
"""

import os

import pytest
from playwright.sync_api import Page, expect


pytestmark = [pytest.mark.e2e]

# ── Selectors ────────────────────────────────────────────────────────────────
INPUT_SEL = "textarea[aria-label='Your response']"
CLEAR_SEL = "button:has-text('Clear chat')"
VOICE_SEL = "button[aria-label='Turn mic on']"

# ── JS helpers ───────────────────────────────────────────────────────────────
_TUTOR_MESSAGE_SEL = '.chat-log .message-row:not(.message-row--user) .message-copy'
_USER_MESSAGE_SEL = '.chat-log .message-row--user'
_INPUT_EMPTY_JS          = f'() => (document.querySelector("{INPUT_SEL}") || {{value: ""}}).value === ""'


# ── Helpers ───────────────────────────────────────────────────────────────────

def type_and_send(page: Page, text: str) -> None:
    """Fill the text input and press Enter."""
    page.get_by_role("button", name="Type a response").click()
    page.locator(INPUT_SEL).fill(text)
    page.keyboard.press("Enter")


def open_transcript(page: Page) -> None:
    page.get_by_role("button", name="Open transcript").click()


def clear_chat(page: Page) -> None:
    page.get_by_label("Call settings").click()
    page.locator(CLEAR_SEL).click()
    page.get_by_role("alertdialog", name="Clear chat history").get_by_role("button", name="Delete history").click()


def wait_for_ready(page: Page, timeout: int = 90_000) -> None:
    """Wait until the reply and any audio playback finish."""
    expect(page.get_by_role("status")).to_have_text("Ready", timeout=timeout)


# ─────────────────────────────────────────────────────────────────────────────
# 1. Page load
# ─────────────────────────────────────────────────────────────────────────────

class TestPageLoad:

    def test_page_title_is_non_empty(self, text_page: Page):
        assert text_page.title() != ""

    def test_welcome_message_is_visible(self, text_page: Page):
        expect(text_page.get_by_role("button", name="Start practice")).to_be_visible(timeout=8_000)

    def test_text_input_is_present_and_editable(self, text_page: Page):
        text_page.get_by_role("button", name="Type a response").click()
        inp = text_page.locator(INPUT_SEL)
        expect(inp).to_be_visible(timeout=5_000)
        expect(inp).to_be_editable()

    def test_clear_button_is_present(self, text_page: Page):
        text_page.get_by_label("Call settings").click()
        expect(text_page.locator(CLEAR_SEL)).to_be_visible(timeout=5_000)

    def test_voice_mode_button_is_present(self, text_page: Page):
        expect(text_page.locator(VOICE_SEL)).to_be_visible(timeout=5_000)

    def test_mobile_composer_fits_on_both_pages(self, text_page: Page):
        text_page.set_viewport_size({"width": 320, "height": 568})
        text_page.get_by_role("button", name="Type a response").click()
        expect(text_page.get_by_role("textbox", name="Your response")).to_be_in_viewport(ratio=1)
        text_page.goto(os.getenv("BACKEND_URL", "http://127.0.0.1:8000"))
        text_page.get_by_role("button", name="Type a response").click()
        expect(text_page.get_by_role("textbox", name="Your response")).to_be_in_viewport(ratio=1)
        expect(text_page.get_by_role("button", name="Send response")).to_be_in_viewport(ratio=1)


# ─────────────────────────────────────────────────────────────────────────────
# 2. Text send & response — requires live Groq API (rate-limit sensitive)
# ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.api
class TestTextSendAndResponse:

    def test_user_message_appears_in_chat(self, text_page: Page):
        type_and_send(text_page, "Hello from the test suite")
        expect(text_page.get_by_text("Hello from the test suite")).to_be_visible(
            timeout=10_000
        )

    def test_avatar_reply_appears_after_send(self, text_page: Page):
        """The tutor must add a reply to the transcript."""
        type_and_send(text_page, "What is SPIN selling?")
        open_transcript(text_page)
        text_page.wait_for_function(
            f"""() => {{
                const bubbles = document.querySelectorAll('{_TUTOR_MESSAGE_SEL}');
                if (!bubbles.length) return false;
                return bubbles[bubbles.length - 1].textContent.trim().length > 5;
            }}""",
            timeout=30_000,
        )

    def test_input_is_cleared_after_send(self, text_page: Page):
        type_and_send(text_page, "Testing input clearing")
        text_page.wait_for_function(_INPUT_EMPTY_JS, timeout=5_000)

    def test_status_shows_preparation_after_send(self, text_page: Page):
        type_and_send(text_page, "Short answer question")
        expect(text_page.get_by_role("status")).to_have_text("Preparing reply", timeout=10_000)


# ─────────────────────────────────────────────────────────────────────────────
# 3. Session clear — requires live Groq API (rate-limit sensitive)
# ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.api
class TestSessionClear:

    def test_clear_resets_chat(self, text_page: Page):
        type_and_send(text_page, "Something before clear")
        expect(text_page.get_by_text("Something before clear")).to_be_visible(
            timeout=10_000
        )
        clear_chat(text_page)
        expect(text_page.get_by_text("Chat history cleared")).to_be_visible(
            timeout=5_000
        )

    def test_user_can_send_after_clear(self, text_page: Page):
        clear_chat(text_page)
        expect(text_page.get_by_text("Chat history cleared")).to_be_visible(
            timeout=5_000
        )
        type_and_send(text_page, "Post-clear message")
        expect(text_page.get_by_label("Your speech captions")).to_have_text("Post-clear message")
        open_transcript(text_page)
        expect(text_page.get_by_role("log").get_by_text("Post-clear message")).to_be_visible()


# ─────────────────────────────────────────────────────────────────────────────
# 4. SSE stream integrity — requires live Groq API (rate-limit sensitive)
# ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.api
class TestSSEStreamIntegrity:

    def test_multiple_turns_accumulate(self, text_page: Page):
        """The transcript retains both messages across two turns."""
        # ── First turn ──────────────────────────────────────────────────────
        type_and_send(text_page, "First turn question")
        open_transcript(text_page)
        expect(text_page.get_by_role("log").get_by_text("First turn question")).to_be_visible(
            timeout=10_000
        )
        text_page.wait_for_function(
            f"""() => {{
                const b = document.querySelectorAll('{_TUTOR_MESSAGE_SEL}');
                return b.length >= 1 && b[b.length-1].textContent.trim().length > 5;
            }}""",
            timeout=30_000,
        )

        text_page.keyboard.press("Escape")
        wait_for_ready(text_page)

        # ── Second turn ──────────────────────────────────────────────────────
        type_and_send(text_page, "Second turn question")
        expect(text_page.get_by_text("Second turn question")).to_be_visible(
            timeout=10_000
        )
        open_transcript(text_page)
        text_page.wait_for_function(
            f"() => document.querySelectorAll('{_USER_MESSAGE_SEL}').length >= 2",
            timeout=30_000,
        )

    def test_no_javascript_error_on_complete_turn(self, text_page: Page):
        """A full request → SSE → done cycle must not produce uncaught JS errors."""
        js_errors = []
        text_page.on("pageerror", lambda exc: js_errors.append(str(exc)))

        type_and_send(text_page, "Error-free turn")
        open_transcript(text_page)
        text_page.wait_for_function(
            f"""() => {{
                const b = document.querySelectorAll('{_TUTOR_MESSAGE_SEL}');
                return b.length >= 1 && b[b.length-1].textContent.trim().length > 5;
            }}""",
            timeout=30_000,
        )
        assert js_errors == [], f"Unexpected JS errors: {js_errors}"
