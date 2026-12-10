import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.llm.tutor import assess_answer, usable_feedback
from src.rubric import ANCHORS, DEFAULT_WEIGHTS, assessment_score, compare_attempts, weighted_score
from tests.practice_helpers import assessment


def test_weighted_score_rounds_half_up():
    levels = dict.fromkeys(ANCHORS, 0)
    levels.update(objection_diagnosis=4, relevant_response=1)
    assert weighted_score(levels, DEFAULT_WEIGHTS) == 33
    assert weighted_score(levels, dict.fromkeys(ANCHORS, 1)) == 25


@pytest.mark.parametrize("damage", ("missing", "foreign_quote", "model_score", "float_level", "wrong_scenario", "length"))
async def test_imperfect_provider_assessment_keeps_coaching(monkeypatch, damage):
    answer = "What is your budget?"
    payload = assessment(answer).model_dump()
    if damage == "missing":
        payload["criteria"].pop()
    if damage == "foreign_quote":
        payload["criteria"][0]["evidence"] = "An invented quotation."
    if damage == "model_score":
        payload["score"] = 95
    if damage == "float_level":
        payload["criteria"][0]["level"] = 2.0
    if damage == "wrong_scenario":
        payload["scenario_id"] = "scenario_2"
    create = mock_grade(monkeypatch, payload, "length" if damage == "length" else "stop")
    metrics = {}
    result = await assess_answer("scenario_1", "Rubric", answer, metrics)
    assert result.retry_instruction == payload["retry_instruction"]
    assert len(result.criteria) == (4 if damage == "missing" else 5)
    assert result.scenario_id == "scenario_1"
    assert assessment_score(result, DEFAULT_WEIGHTS) is None
    assert metrics["assessment_invalid"] is True
    if damage == "foreign_quote":
        assert result.criteria[0].evidence == ""
        assert metrics["assessment_unverified_quote"] is True
    create.assert_awaited_once()


async def test_mastery_does_not_require_a_weakness(monkeypatch):
    answer = "Which workflow could we test against your hard requirements?"
    payload = assessment(answer, 4).model_dump()
    payload["primary_weakness"] = ""
    mock_grade(monkeypatch, payload)
    result = await assess_answer("scenario_1", "Rubric", answer, {})
    assert not result.primary_weakness
    assert assessment_score(result, DEFAULT_WEIGHTS) == 100


async def test_empty_model_output_does_not_create_coaching(monkeypatch):
    mock_grade(monkeypatch, {})
    with pytest.raises(ValueError, match="no usable coaching"):
        await assess_answer("scenario_1", "Rubric", "A reply", {})


async def test_material_critical_error_cannot_have_high_accuracy_credit(monkeypatch):
    answer = "I guarantee 100% uptime."
    payload = assessment(answer, 4).model_dump()
    payload["critical_errors"] = [{"kind": "fabricated_guarantee", "evidence": answer, "reason": "No approved SLA."}]
    mock_grade(monkeypatch, payload)
    result = await assess_answer("scenario_1", "Rubric", answer, {})
    assert result.critical_errors[0].evidence == answer
    assert assessment_score(result, DEFAULT_WEIGHTS) is None


def mock_grade(monkeypatch, payload, finish_reason="stop"):
    choice = SimpleNamespace(finish_reason=finish_reason, message=SimpleNamespace(content=json.dumps(payload)))
    create = AsyncMock(return_value=SimpleNamespace(choices=[choice], usage=None))
    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    monkeypatch.setattr("src.llm.tutor.get_async_llm_client", lambda: client)
    return create


async def test_valid_assessment_passes_current_transcript_only(monkeypatch):
    answer = "What is your budget?"
    expected = assessment(answer)
    create = mock_grade(monkeypatch, expected.model_dump())
    assert (await assess_answer("scenario_1", "Rubric", answer, {})).model_dump(exclude={"coaching_text"}) == expected.model_dump()
    payload = json.loads(create.await_args.kwargs["messages"][1]["content"])
    assert set(payload) == {"scenario_id", "rubric_version", "scenario", "anchors", "learner_transcript", "playbook"}
    assert payload["learner_transcript"] == answer


def test_comparison_requires_new_quoted_behaviour():
    answer = "What is your budget?"
    first = {**assessment(answer, 1).model_dump(), "score": 25}
    second = {**assessment(answer, 3).model_dump(), "score": 75}
    changes = compare_attempts(first, second, answer)
    assert changes["score_change"] == 50
    assert not any(item["improved"] for item in changes["criteria"])
    improved = {**assessment("What does the competitor’s quote include?", 3).model_dump(), "score": 75}
    assert all(item["improved"] for item in compare_attempts(first, improved, answer)["criteria"])


async def test_critical_error_and_playbook_evidence_are_verified(monkeypatch):
    from src.vectorstore.playbook import Passage

    answer = "I guarantee 100% uptime."
    value = assessment(answer, 2).model_dump()
    value["source_id"] = "verification"
    value["critical_errors"] = [{
        "kind": "fabricated_guarantee", "evidence": "100% uptime", "reason": "No approved uptime figure was supplied.",
    }]
    source = Passage(id="verification", title="Verify commitments", text="Check the approved terms.", keywords="uptime")
    mock_grade(monkeypatch, value)
    assert (await assess_answer("scenario_1", "Rubric", answer, {})).source_id is None
    result = await assess_answer("scenario_1", "Rubric", answer, {}, passages=[source])
    assert result.source_id == source.id
    assert result.critical_errors[0].kind == "fabricated_guarantee"



async def test_typography_is_resolved_to_the_original_quote(monkeypatch):
    transcript = "Uh, it’s in their proposal. I can\ncheck the terms with you"
    payload = assessment(transcript).model_dump()
    payload["criteria"][0]["evidence"] = '"It\'s in their proposal."'
    payload["criteria"][1]["evidence"] = "I can check the terms with you."
    create = mock_grade(monkeypatch, payload)
    result = await assess_answer("scenario_1", "Rubric", transcript, {})
    assert result.criteria[0].evidence == "it’s in their proposal."
    assert result.criteria[1].evidence == "I can\ncheck the terms with you"
    create.assert_awaited_once()


@pytest.mark.parametrize("raw", ("Ask what the competitor includes.", '{"retry_instruction":"Ask what the competitor includes.","criteria":['))
def test_plain_or_truncated_feedback_is_kept(raw):
    value = usable_feedback(raw, "scenario_1", "My answer", [])
    assert not value.criteria
    assert "Ask what the competitor includes." in (value.coaching_text or value.retry_instruction)
