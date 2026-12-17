import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from playwright.sync_api import expect

from src.adaptive import assessment
from tests.backend.test_adaptive import EVIDENCE_PROPOSAL, PRICE_QUESTION, ROI_QUESTION, roi_reference, selected_review
from tests.e2e.test_practice_session import open_transcript, practice_server, send_text, voice_practice_page


@pytest.fixture
def adaptive_enabled(monkeypatch):
    monkeypatch.setenv("TUTOR_ADAPTIVE_ENABLED", "1")
    monkeypatch.setenv("TUTOR_ADAPTIVE_BUYER", "rules")


def select_roleplay(page, *, start=False):
    page.get_by_role("button", name="Adaptive Role-play (experimental)").click()
    if start:
        setup = page.get_by_role("dialog", name="Adaptive Role-play")
        expect(setup).to_contain_text("Operations Director")
        expect(setup.get_by_label("Difficulty")).to_have_value("intermediate")
        assert setup.get_by_label("Scenario").locator("option").count() == 3
        setup.get_by_role("button", name="Start role-play").click()
        expect(setup).to_have_count(0)


def test_adaptive_text_conversation_resumes_and_links_independent_coaching(practice_server, adaptive_enabled,
                                                                          text_browser, monkeypatch):
    url, _, _ = practice_server
    async def respond(**request):
        content = json.dumps(selected_review(roi_reference(request)))
        return SimpleNamespace(model="fixture", usage=None, choices=[
            SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=content)),
        ])

    grade = AsyncMock(side_effect=respond)
    monkeypatch.setattr(assessment, "get_async_llm_client",
                        lambda: SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=grade))))
    page = text_browser.new_page(viewport={"width": 320, "height": 620}, reduced_motion="reduce")
    try:
        page.goto(url)
        page.get_by_role("button", name="Spoken replies").click()
        select_roleplay(page, start=True)
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("comes in quite a bit cheaper")
        expect(page.get_by_role("button", name="Open transcript")).to_be_in_viewport(ratio=1)
        assert page.evaluate("document.documentElement.scrollWidth") == 320
        send_text(page, ROI_QUESTION)
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("agreed on a baseline")
        grade.assert_not_awaited()

        page.reload()
        select_roleplay(page)
        transcript = open_transcript(page)
        expect(transcript.get_by_role("article", name="You").get_by_text(ROI_QUESTION, exact=True)).to_be_visible()
        expect(transcript.get_by_role("article", name="Nathan · Prospect")).to_have_count(2)
        expect(transcript.get_by_text("Our finance director signs off.", exact=False)).to_have_count(0)
        page.keyboard.press("Escape")
        send_text(page, PRICE_QUESTION)
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("have an allocation")
        send_text(page, EVIDENCE_PROPOSAL)
        expect(page.get_by_role("button", name="Review coaching")).to_be_visible()
        grade.assert_awaited_once()
        page.get_by_role("button", name="Review coaching").click()
        review = page.get_by_role("dialog", name="Role-play coaching")
        expect(review).to_contain_text("Evidence requirements agreed")
        expect(review).to_contain_text("75%")
        review.get_by_role("button", name="View turn 2").click()
        expect(page.get_by_role("dialog", name="Transcript").locator("#adaptive-event-2")).to_be_focused()
        page.keyboard.press("Escape")

        page.get_by_role("button", name="Ask Nathan", exact=True).click()
        send_text(page, "How do I handle a price objection?")
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("justify a higher price")
        page.get_by_role("button", name="Practice", exact=True).click()
        page.get_by_role("button", name="Start practice").click()
        expect(page.get_by_text("Scenario 1 of 10", exact=True)).to_be_visible()
        select_roleplay(page)
        page.get_by_role("button", name="Retry scenario").click()
        expect(page.get_by_label("Nathan’s speech captions")).to_contain_text("comes in quite a bit cheaper")
        expect(open_transcript(page).get_by_role("article", name="Nathan · Prospect")).to_have_count(1)
    finally:
        page.close()


def test_adaptive_voice_interrupt_clears_audio_and_simli_failure_keeps_rive(
    practice_server, adaptive_enabled, voice_practice_page,
):
    _, utterances, _ = practice_server
    page = voice_practice_page
    select_roleplay(page, start=True)
    expect(page.get_by_role("status")).to_have_text("Prospect speaking")
    expect(page.get_by_label("Nathan’s speech captions")).to_be_visible()
    page.get_by_role("button", name="Stop reply").click()
    expect(page.get_by_label("Nathan’s speech captions")).to_have_count(0)
    expect(page.get_by_role("status")).to_have_text("Your turn")

    page.route("**/api/avatar/video", lambda route: route.fulfill(status=502, json={"detail": "Fixture disconnect"}))
    page.get_by_label("Call settings").click()
    page.get_by_role("button", name="Photorealistic").click()
    expect(page.get_by_text("Couldn’t start the video avatar. The animated avatar is ready.")).to_be_visible()
    expect(page.locator(".avatar-frame__video")).to_be_hidden()

    page.get_by_role("button", name="Turn mic on").click()
    expect(page.get_by_role("status")).to_have_text("Listening", timeout=15_000)
    utterances.put(ROI_QUESTION)
    expect(page.get_by_role("status")).to_have_text("Prospect speaking")
    expect(page.get_by_label("Nathan’s speech captions")).to_be_visible()
    before = page.evaluate("window.replyAudio.stopped")
    page.evaluate("window.interrupt()")
    expect(page.get_by_role("status")).to_have_text("You’re speaking", timeout=1500)
    expect(page.get_by_label("Nathan’s speech captions")).to_have_count(0)
    assert page.evaluate("window.replyAudio.stopped") > before
    transcript = open_transcript(page)
    expect(transcript.get_by_role("article", name="You")).to_contain_text(ROI_QUESTION)
    expect(transcript.get_by_role("article", name="Nathan · Prospect").last).to_contain_text("agreed on a baseline")
