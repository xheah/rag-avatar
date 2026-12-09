from unittest.mock import AsyncMock

from src import practice_store
from tests.practice_helpers import assessment


async def test_attempt_restore_duplicate_and_delete(async_client, monkeypatch):
    first = "Is the main concern your existing budget?"
    second = "What exactly is included in the competitor’s quote?"
    grade = AsyncMock(side_effect=[assessment(first, 1), assessment(second, 3)])
    monkeypatch.setattr("src.tutor.assess_answer", grade)
    session = "durable-practice"

    async def chat(action, message="", **options):
        response = await async_client.post("/api/chat", json={
            "session_id": session, "action": action, "message": message, **options,
        })
        return response.json()

    question = (await chat("start"))["quiz"]
    await chat("answer", first, turn_id="grade-1", expected_practice=question["state_key"])
    question2 = (await chat("retry"))["quiz"]
    stale = await chat("answer", first, expected_practice=question["state_key"])
    assert stale["error"]
    answer = await chat("answer", second, turn_id="grade-2", expected_practice=question2["state_key"])
    assert answer["quiz"]["feedback"]["score"] == 75

    # Clear the volatile process state to simulate opening the same SQLite file after a restart.
    from src.utils.state import app_state
    app_state.clear_session(session)
    restored = (await async_client.get(f"/api/practice/{session}")).json()
    assert restored["quiz"] == answer["quiz"]
    a, b = restored["attempts"]
    assert b["previous_attempt_id"] == a["id"]
    assert [a["transcript"], b["transcript"]] == [first, second]
    assert b["grading_model"] and b["grading_prompt_version"] and b["graded_at"]
    assert b["anchors"] and b["feedback"]["rubric_version"] == "1.0"
    assert (await chat("answer", second, turn_id="grade-2"))["quiz"] == answer["quiz"]
    assert grade.await_count == 2
    assert (await async_client.post("/api/clear", json={"session_id": session})).status_code == 200
    assert (await async_client.get(f"/api/practice/{session}")).json() == {"quiz": None, "attempts": []}
    assert practice_store.replay(session, "grade-2") is None


def test_stale_revision_cannot_restore_a_deleted_session():
    assert practice_store.save("deleted-session", None, {}, None, None, None)
    revision, _ = practice_store.snapshot("deleted-session")
    practice_store.delete_session("deleted-session")
    assert not practice_store.save("deleted-session", revision, {}, None, None, None)


async def test_export_excludes_other_sessions_and_keeps_a_learner_in_one_split(async_client, monkeypatch, tmp_path):
    from src.ingestion.human_evaluation import export, read

    response_text = "What does your preferred option include?"
    monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=assessment(response_text)))
    for session in ("consented", "excluded"):
        for action, message in (("start", ""), ("answer", response_text)):
            response = await async_client.post("/api/chat", json={
                "session_id": session, "action": action, "message": message,
            })
            assert "error" not in response.json()
    exports = []
    for batch in ("batch-a", "batch-b"):
        export(["consented"], tmp_path / batch)
        datasets = [read(tmp_path / batch / f"{split}.json") for split in ("development", "held_out")]
        items = [item for dataset in datasets for item in dataset["items"]]
        assert len(items) == 1
        assert items[0]["transcript"] == response_text
        assert not {"learner_id", "session_id", "graded_at"} & items[0].keys()
        exports.append(next(dataset for dataset in datasets if dataset["items"]))
    assert exports[0]["split"] == exports[1]["split"]
    assert exports[0]["items"][0]["id"] != exports[1]["items"][0]["id"]
