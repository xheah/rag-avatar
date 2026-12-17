from copy import deepcopy
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from groq import BadRequestError, RateLimitError

from src.ingestion.evaluate_paced import (
    BatchStopped, Pacer, benchmark_slot, merge_answers, resume_adaptive, resume_answers, resume_grading,
)
from src.ingestion.human_evaluation import absolute_agreement_icc, evaluate, import_ratings, paired_changes, quadratic_kappa, spearman, template
from src.ingestion.report_telemetry import report
from src.llm.diagnostics import provider_error
from src.rubric import ANCHORS, DEFAULT_WEIGHTS


async def test_evaluation_pacer_waits_before_provider_deadline_and_enforces_cap(monkeypatch):
    now = [100.0]

    async def advance(seconds):
        now[0] += seconds

    monkeypatch.setattr("src.ingestion.evaluate_paced.monotonic", lambda: now[0])
    monkeypatch.setattr("src.ingestion.evaluate_paced.asyncio.sleep", advance)
    create = AsyncMock(return_value=SimpleNamespace(usage=SimpleNamespace(total_tokens=3000)))
    pace = Pacer(create, max_calls=2, tokens_per_minute=7000)
    await pace.prepare(5500)
    await pace(messages=[], max_completion_tokens=2400)
    await pace.prepare(5500)
    assert now[0] == 162.0
    await pace(messages=[], max_completion_tokens=2400)
    with pytest.raises(BatchStopped, match="request_ceiling"):
        await pace(messages=[])
    assert create.await_count == 2


async def test_evaluation_pacer_stops_at_long_provider_reset():
    response = httpx.Response(429, headers={"Retry-After": "600"}, request=httpx.Request("POST", "http://fixture"))
    create = AsyncMock(side_effect=RateLimitError("rate limited", response=response, body=None))
    pace = Pacer(create, max_calls=186, tokens_per_minute=7000)
    with pytest.raises(RateLimitError):
        await pace(messages=[])
    with pytest.raises(BatchStopped, match="provider_rate_limit"):
        await pace(messages=[])
    assert create.await_count == 1
    assert pace.last_rate_limit == {"retry-after": "600"}


def test_groq_error_diagnostics_exclude_raw_transcript_and_credentials():
    response = httpx.Response(400, request=httpx.Request("POST", "http://fixture"))
    error = BadRequestError(
        "Provider rejected the output", response=response,
        body={"error": {"code": "json_validate_failed", "param": "response_format",
                        "message": "json_schema rejected a field containing gsk_test_secret and the learner reply",
                        "failed_generation": '{"advice":"private learner text"}'}},
    )
    assert provider_error(error) == {
        "status": 400, "code": "json_validate_failed", "param": "response_format",
        "mentioned_fields": ["json_schema"], "failed_generation_kind": "object",
    }


async def test_evaluation_pacer_applies_request_window_and_serializes_benchmarks(monkeypatch, tmp_path):
    now = [100.0]

    async def advance(seconds):
        now[0] += seconds

    monkeypatch.setattr("src.ingestion.evaluate_paced.monotonic", lambda: now[0])
    monkeypatch.setattr("src.ingestion.evaluate_paced.asyncio.sleep", advance)
    monkeypatch.setattr("src.ingestion.evaluate_paced.gettempdir", lambda: str(tmp_path))
    create = AsyncMock(return_value=SimpleNamespace(usage=None))
    pace = Pacer(create, max_calls=2, tokens_per_minute=7000, requests_per_minute=1)
    await pace(messages=[])
    await pace(messages=[])
    assert now[0] == 162
    with benchmark_slot(), pytest.raises(BatchStopped, match="already running"), benchmark_slot():
        pytest.fail("Two local batches acquired the same provider slot")


async def test_evaluation_pacer_rejects_requests_above_token_window():
    create = AsyncMock()
    pace = Pacer(create, max_calls=1, tokens_per_minute=100)
    with pytest.raises(BatchStopped, match="request_exceeds_token_window"):
        await pace(messages=[], max_completion_tokens=1000)
    assert pace.attempts == 0
    create.assert_not_awaited()


def test_resume_only_runs_interrupted_adaptive_sequences(tmp_path):
    progress = {"batch": "adaptive-fixture", "attempts": 97, "stop_reason": "provider_rate_limit"}
    rows = [
        {"id": "complete", "issues": []},
        {"id": "different-valid-move", "issues": ["Unexpected move at step 4"]},
        {"id": "rate-limited", "issues": ["RateLimitError"]},
        {"id": "unattempted", "issues": ["BatchStopped"]},
    ]
    fixture = [{"id": row["id"]} for row in rows]
    (tmp_path / "progress.json").write_text(json.dumps(progress), encoding="utf-8")
    (tmp_path / "adaptive-fixture.json").write_text(json.dumps({"case_results": rows}), encoding="utf-8")
    assert resume_adaptive(tmp_path, fixture) == (fixture[2:], 97)


def test_resume_merges_completed_ask_answers_without_repeating_them(tmp_path):
    queries = [{"question": question} for question in ("completed", "interrupted", "unattempted")]
    completed = {"id": "completed", "answer": "Existing answer.", "usage": {"prompt_tokens": 10}}
    old = {"cases": [completed, {"id": "interrupted", "error": "RateLimitError"},
                     {"id": "unattempted", "error": "BatchStopped"}]}
    (tmp_path / "ask-keyword.json").write_text(json.dumps(old), encoding="utf-8")
    remaining, saved = resume_answers(tmp_path, "ask-keyword", queries)
    assert remaining == queries[1:]
    new = {"cases": [{"id": row["question"], "usage": {"prompt_tokens": 20}} for row in remaining]}
    merge_answers(new, saved, queries)
    assert new["cases"][0] == completed
    assert new["usage"]["prompt_tokens"] == 50
    assert new["provider_or_output_errors"] == 0


def test_grading_resume_skips_completed_and_invalid_model_responses(tmp_path):
    from src.rubric import GRADING_PROMPT_VERSION

    row = {"case": "partial", "outcomes": ["scored", "provider_failure", "unattempted"],
           "feedback_runs": [{}, {"error": "RateLimitError"}, {"error": "BatchStopped"}]}
    complete = {"case": "complete", "outcomes": ["structure", "scored", "insufficient_evidence"],
                "feedback_runs": [{}, {}, {}]}
    report = {"case_results": [row, complete], "grading_prompt_version": GRADING_PROMPT_VERSION}
    (tmp_path / "grading-challenge.json").write_text(json.dumps(report), encoding="utf-8")
    assert resume_grading(tmp_path, "grading-challenge") == {"partial": 2, "complete": 0}


async def test_grading_report_distinguishes_insufficient_evidence_and_validation_failures(monkeypatch):
    from src.ingestion import evaluate_grades
    from src.llm.tutor import PracticeFeedback
    from tests.practice_helpers import assessment

    learner = "Which cost are you comparing?"
    scored = PracticeFeedback(**assessment(learner).model_dump(), assessment_verified=True)
    insufficient = scored.model_copy(update={"insufficient_evidence": True, "strength": ""})
    calls = iter(("scored", "insufficient", "structure", "evidence", "provider"))

    async def assess(scenario_id, document, answer, metrics, *, passages):
        result = next(calls)
        if result in {"evidence", "structure"}:
            metrics["assessment_validation_failure"] = result
            raise ValueError("unusable output")
        if result == "provider":
            raise TimeoutError("network")
        return scored if result == "scored" else insufficient

    monkeypatch.setattr(evaluate_grades, "assess_answer", assess)
    row = {"scenario_id": "scenario_1", "rep_answer_query": learner, "expected_score_range": [0, 100]}
    report = await evaluate_grades.evaluate([row], repeats=5)
    assert report["assessment_outcomes"] == {
        "scored": 1, "insufficient_evidence": 1, "structure": 1, "evidence": 1, "provider_failure": 1,
    }
    assert report["valid_assessment_rate"] == 0.5


def test_rank_and_ordinal_agreement():
    assert spearman([1, 1, 3, 4], [8, 8, 6, 5]) == pytest.approx(-1)
    assert spearman([0, 0], [1, 2]) is None
    assert quadratic_kappa([0, 2, 4], [0, 2, 4]) == 1
    assert quadratic_kappa([0, 4], [4, 0]) == -1
    assert quadratic_kappa([2], [2]) is None
    assert absolute_agreement_icc([[40, 50], [50, 60], [60, 70]]) == pytest.approx(2 / 3)
    assert absolute_agreement_icc([[50, 50], [50, 50]]) is None
    assert absolute_agreement_icc([[50, 60]]) is None


def test_paired_changes_use_participant_differences_and_keep_assignment_private():
    items = []
    ratings = []
    for condition, after in (("ordinary", 2), ("targeted", 3)):
        for attempt, level in ((2, after), (1, 1)):
            items.append({"id": f"{condition}-{attempt}", "anchors": ANCHORS, "weights": DEFAULT_WEIGHTS,
                          "analysis": {"attempt_number": attempt, "participant": "p1", "pair": condition,
                                       "condition": condition}})
            ratings.append({"levels": dict.fromkeys(ANCHORS, level)})
    result = paired_changes(items, ratings)
    assert result["ordinary"]["mean_participant_change"] == 25
    assert result["targeted"]["mean_participant_change"] == 50
    assert result["targeted_minus_ordinary"] == {"participants": 1, "mean_difference": 25}
    assert all("analysis" not in row for row in template({"dataset_id": "d", "split": "development", "items": items})["ratings"])


def test_retrieval_metrics_use_multiple_relevant_passages(monkeypatch):
    from types import SimpleNamespace
    from src.vectorstore.evaluate import evaluate as retrieval_metrics

    monkeypatch.setattr("src.vectorstore.evaluate.search_playbook", lambda *args, **kwargs: [SimpleNamespace(id="b")])
    result = retrieval_metrics([{"question": "q1", "expected": ["b", "c"]}, {"question": "q2", "expected": None}], "keyword")
    assert (result["hit_rate"], result["recall"], result["mrr"], result["false_positive_rate"]) == (1, 0.5, 1, 1)


def test_independent_import_and_agreement():
    levels = dict.fromkeys(ANCHORS, 4)
    dataset = {
        "dataset_id": "held-out-id", "split": "held_out", "items": [{
            "id": "attempt", "scenario_id": "scenario_1", "transcript": "A learner response.", "anchors": ANCHORS, "weights": DEFAULT_WEIGHTS,
            "rubric_version": "1.0", "ai": {"levels": levels, "critical_errors": ["unsupported_claim"],
                                           "model": "fixture-model", "prompt_version": "fixture-prompt"},
        }],
    }
    first = template(dataset)
    assert "ai" not in first["ratings"][0]
    first["grader_id"] = "coach-a"
    first["ratings"][0]["levels"] = dict.fromkeys(ANCHORS, 2)
    first["ratings"][0]["critical_errors"] = []
    second = deepcopy(first)
    second["grader_id"] = "coach-b"
    disagreement = evaluate(dataset, [first, second])
    assert disagreement["ai_human"]["coach-a"]["mean_signed_error"] == 50
    assert disagreement["human_human"][0]["mean_absolute_error"] == 0
    assert disagreement["ai_human"]["coach-a"]["critical_errors"]["unsupported_claim"]["fp"] == 1
    with pytest.raises(ValueError, match="different grader"):
        evaluate(dataset, [first, first])
    second["split"] = "development"
    with pytest.raises(ValueError, match="different dataset or split"):
        import_ratings(dataset, second)


def test_quality_review_keeps_independent_ratings_blank_and_validates_submissions():
    from src.ingestion.quality_review import analyse

    template = {
        "study_id": "study", "reviewer_id": "",
        "guided": [{"id": "G01", "ratings": {"discovery": None}, "critical_errors": None}],
        "adaptive": [], "dialogue": {"pairs": []}, "coaching": {"ratings": []},
    }
    key = {"study_id": "study", "guided": {"G01": {"assessments": []}}}
    first, second = deepcopy(template), deepcopy(template)
    first["reviewer_id"], second["reviewer_id"] = "Reviewer 1", "Reviewer 2"
    with pytest.raises(ValueError, match="has not entered"):
        analyse(template, key, [first, second])
    first["guided"][0]["ratings"]["discovery"] = 2
    second["guided"][0]["ratings"]["discovery"] = 3
    result = analyse(template, key, [first, second])
    assert result["human_agreement"][0]["paired_items"] == 1
    assert result["human_agreement"][0]["exact_rate"] == 0
    assert template["guided"][0]["ratings"]["discovery"] is None


def test_voice_latency_and_usage_report():
    records = [
        {"event": "browser_turn", "client_turn_id": "t", "avatar": "simli", "speech_end_before_request_ms": 700,
         "first_audio_ms": 400, "interrupted_ms": 600, "output_ceased_ms": 624, "end_ms": 800},
        {"event": "deepgram_session", "session": "s", "at": 6, "started": 1, "submitted_seconds": 5},
        {"event": "simli_session", "session": "s", "at": 6, "duration_ms": 5000},
        {"event": "server_turn", "round": "r", "scenario": "s1", "session": "s", "attempt": 2,
         "started": 2, "at": 3, "client_turn_id": "t", "metrics": {"prompt_tokens": 100, "tts_characters": 40}},
        {"event": "server_turn", "round": "r", "scenario": None, "session": "s",
         "phase": "complete", "started": 4, "at": 5, "metrics": {}},
    ]
    result = report(records, {"simli_second": 1, "groq_input_token": 0.01})
    assert result["voice_response"]["median_ms"] == 1100
    assert result["interruption"]["p95_ms"] == 24
    assert result["practice_rounds"][0]["estimated_retry_cost"] == 3
    assert result["mean_completed_cost_by_avatar"]["simli"] == 4
