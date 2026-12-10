from copy import deepcopy

import pytest

from src.ingestion.human_evaluation import absolute_agreement_icc, evaluate, import_ratings, paired_changes, quadratic_kappa, spearman, template
from src.ingestion.report_telemetry import report
from src.rubric import ANCHORS, DEFAULT_WEIGHTS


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
