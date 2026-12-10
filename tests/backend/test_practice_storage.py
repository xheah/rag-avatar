import asyncio
import json
from unittest.mock import AsyncMock

from src import practice_store
from tests.practice_helpers import assessment


async def test_full_catalog_uses_each_objection_and_its_rubric(async_client, monkeypatch):
    from src.tutor import scenarios
    from src.utils.state import app_state

    catalog = scenarios()
    assert len(catalog) == 10

    async def grade(scenario_id, document, answer, metrics, *, passages, language):
        assert document == catalog[scenario_id].document
        return assessment(answer, scenario_id=scenario_id)

    grader = AsyncMock(side_effect=grade)
    monkeypatch.setattr("src.tutor.assess_answer", grader)

    async def send(action, **body):
        return (await async_client.post("/api/chat", json={"session_id": "full-catalog", "action": action, **body})).json()

    current = await send("start")
    for key, scenario in catalog.items():
        assert current["quiz"]["scenario_id"] == key
        assert current["quiz"]["scenario"] == scenario.question
        assert scenario.question in current["response"]
        graded = await send("answer", message=f"What outcome are you aiming for in {key}?")
        assert graded["quiz"]["feedback"]["scenario_id"] == key
        current = await send("next")
    quiz = current["quiz"]
    assert (quiz["phase"], quiz["completed_count"], quiz["skipped_count"]) == ("complete", 10, 0)
    assert grader.await_count == 10
    assert app_state.get_history("full-catalog") == []


async def test_timeout_duplicate_and_abandonment_leave_consistent_state(async_client, monkeypatch):
    entered = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def grade(scenario_id, document, answer, metrics, *, passages, language):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise TimeoutError()
        entered.set()
        await release.wait()
        return assessment(answer, scenario_id=scenario_id)

    monkeypatch.setattr("src.tutor.assess_answer", grade)
    session = "concurrent-practice"

    async def chat(action, **options):
        response = await async_client.post("/api/chat", json={"session_id": session, "action": action, **options})
        return response.json()

    question = (await chat("start"))["quiz"]
    options = {"message": "Can we compare the total cost?", "turn_id": "answer", "expected_practice": question["state_key"]}
    assert "too long" in (await chat("answer", **options))["error"]
    assert practice_store.restore(session)[1] == []
    first = asyncio.create_task(chat("answer", **options))
    await asyncio.wait_for(entered.wait(), 2)
    duplicate = asyncio.create_task(chat("answer", **options))
    release.set()
    await asyncio.wait_for(asyncio.gather(first, duplicate), 2)
    assert len(practice_store.restore(session)[1]) == 1
    assert (await chat("answer", **options))["quiz"]["phase"] == "feedback"
    await chat("next")  # Move past the answered objection.
    await chat("next")  # Skip the second objection.
    ended = (await chat("end"))["quiz"]
    assert (ended["completed_count"], ended["skipped_count"], ended["phase"]) == (1, 1, "ended")
    restarted = (await chat("start"))["quiz"]
    assert restarted["round_id"] != question["round_id"]
    assert len(practice_store.restore(session)[1]) == 1


async def test_pilot_plan_freezes_order_and_limits_ordinary_feedback(async_client, monkeypatch):
    monkeypatch.setenv("TUTOR_PRACTICE_SCENARIOS", "scenario_2 scenario_1")
    monkeypatch.setenv("TUTOR_ORDINARY_FEEDBACK_SCENARIOS", "scenario_2")
    text = "Which verified features matter for your use case?"
    monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(return_value=assessment(text, scenario_id="scenario_2")))

    async def chat(action, message=""):
        return (await async_client.post("/api/chat", json={"session_id": "pilot", "action": action, "message": message})).json()

    started = (await chat("start"))["quiz"]
    assert (started["scenario_id"], started["total"]) == ("scenario_2", 2)
    monkeypatch.delenv("TUTOR_ORDINARY_FEEDBACK_SCENARIOS")
    result = await chat("answer", text)
    assert result["quiz"]["feedback"] == {"coaching_condition": "ordinary", "score": 50,
                                             "strength": "You gave a relevant response."}
    assert "Clarify" not in result["response"]
    assert "criteria" in practice_store.restore("pilot")[1][0]["feedback"]
    response = (await async_client.get("/api/practice/pilot")).json()["attempts"][0]
    assert "document" not in response["scenario"] and "criteria" not in response["feedback"]
    assert (await chat("next"))["quiz"]["scenario_id"] == "scenario_1"


async def test_legacy_score_is_restored_without_claiming_new_improvement(async_client, monkeypatch):
    answer = "What does the other quote include?"
    monkeypatch.setattr("src.tutor.assess_answer", AsyncMock(side_effect=[assessment(answer, 1), assessment(answer, 3)]))

    async def chat(action, message=""):
        return (await async_client.post("/api/chat", json={"session_id": "legacy", "action": action, "message": message})).json()

    await chat("start")
    await chat("answer", answer)
    with practice_store.database() as connection:
        raw = connection.execute("SELECT progress FROM practice_sessions WHERE id='legacy'").fetchone()[0]
        progress = json.loads(raw)
        prior = progress["last_attempt"]
        prior["feedback"].pop("assessment_verified")
        prior["grading_prompt_version"] = "guided-3"
        progress.pop("completed_ids")
        progress.pop("skipped_ids")
        connection.execute("UPDATE practice_sessions SET progress=? WHERE id='legacy'", (json.dumps(progress),))
        connection.execute("UPDATE practice_attempts SET record=? WHERE id=?", (json.dumps(prior), prior["id"]))

    restored = (await async_client.get("/api/practice/legacy")).json()
    assert restored["attempts"][0]["feedback"]["score"] == 25
    assert restored["quiz"]["completed_count"] == 1
    await chat("retry")
    graded = (await chat("answer", answer))["quiz"]["feedback"]
    assert graded["score"] == 75
    assert "comparison" not in graded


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
    export(["consented"], tmp_path / "cohort", cohort="held_out")
    assert not read(tmp_path / "cohort" / "development.json")["items"]
    assert len(read(tmp_path / "cohort" / "held_out.json")["items"]) == 1
