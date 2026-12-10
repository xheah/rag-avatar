import logging
import os
import sqlite3

from httpx import ASGITransport, AsyncClient

from src import access, practice_store
from src.api import RedactSessionPaths, app


async def test_recovery_restores_only_one_session_and_can_delete_it(monkeypatch):
    monkeypatch.setenv("TUTOR_SESSION_SECRET", "lifecycle-fixture-" * 3)
    monkeypatch.setenv("TUTOR_ENV", "production")
    now = 200_000
    monkeypatch.setattr(access, "time", lambda: now)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as owner, \
               AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as replacement:
        root = await owner.get("/")
        assert "HttpOnly" in root.headers["set-cookie"] and "Secure" in root.headers["set-cookie"]
        for session in ("saved-practice", "other-practice"):
            body = {"session_id": session, "action": "start", "turn_id": "started"}
            assert (await owner.post("/api/chat", json=body)).json()["quiz"]["phase"] == "question"
        path = "/api/practice/recovery-code"
        first = (await owner.post(path, json={"session_id": "saved-practice"})).json()["code"]
        issue = await owner.post(path, json={"session_id": "saved-practice"})
        code = issue.json()["code"]
        assert issue.headers["cache-control"] == "no-store"
        with practice_store.database() as connection:
            assert connection.execute("SELECT digest FROM practice_recovery").fetchone()[0] == practice_store.pseudonym(code)

        now += access.GUEST_LIFETIME + 1
        assert (await owner.get("/api/practice/saved-practice")).status_code == 401
        assert (await replacement.post("/api/practice/recover", json={"code": first})).status_code == 404
        recovered = await replacement.post("/api/practice/recover", json={"code": code})
        assert recovered.json() == {"session_id": "saved-practice"}
        assert "HttpOnly" in recovered.headers["set-cookie"] and "Secure" in recovered.headers["set-cookie"]
        assert (await replacement.get("/api/practice/saved-practice")).json()["quiz"]["phase"] == "question"
        assert (await replacement.get("/api/practice/other-practice")).status_code == 401

        assert (await replacement.post("/api/clear", json={"session_id": "saved-practice"})).status_code == 200
        assert (await replacement.post("/api/practice/recover", json={"code": code})).status_code == 404
        with practice_store.database() as connection:
            assert connection.execute("SELECT count(*) FROM practice_sessions").fetchone()[0] == 1
            assert connection.execute("SELECT count(*) FROM practice_recovery").fetchone()[0] == 0
            assert connection.execute("SELECT count(*) FROM practice_replays").fetchone()[0] == 1


def test_retention_blocks_access_at_cutoff_and_cascades(monkeypatch):
    monkeypatch.setenv("TUTOR_RETENTION_DAYS", "1")
    assert practice_store.save("guest:expired", None, {"round_id": "r", "asked_ids": [], "phase": "question"},
                               None, "turn", {"replay": True})
    digest = practice_store.pseudonym(practice_store.issue_recovery("guest:expired"))
    with practice_store.database() as connection:
        connection.execute("UPDATE practice_sessions SET updated_at=datetime('now', '-1 day')")
    assert practice_store.recovery_owner(digest) is None
    assert practice_store.snapshot("guest:expired") == (None, None)
    assert practice_store.restore("guest:expired") == (None, [])
    assert practice_store.replay("guest:expired", "turn") is None
    assert practice_store.purge_expired() == 1
    with practice_store.database() as connection:
        for table in ("practice_replays", "practice_attempts", "practice_recovery"):
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_operator_delete_rejects_ambiguous_session_suffix():
    assert practice_store.save("one:shared", None, {}, None, None, None)
    assert practice_store.save("two:shared", None, {}, None, None, None)
    assert practice_store.save("two:unique", None, {}, None, None, None)
    assert not practice_store.delete_by_browser_id("shared")
    assert practice_store.delete_by_browser_id("unique")
    with practice_store.database() as connection:
        assert connection.execute("SELECT count(*) FROM practice_sessions").fetchone()[0] == 2


async def test_production_rejects_cleartext_even_with_trusted_forwarded_header(monkeypatch):
    monkeypatch.setenv("TUTOR_ENV", "production")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/", headers={"x-forwarded-proto": "https"})).status_code == 400
        assert (await client.get("/healthz")).status_code == 200


def test_access_log_redacts_legacy_session_paths():
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1, "%s %s %s %s %s",
                               ("peer", "GET", "/api/practice/a-private-browser-id", "1.1", 200), None)
    assert RedactSessionPaths().filter(record)
    assert record.args[2] == "/api/practice/[session]"
    record = logging.LogRecord("uvicorn.error", logging.INFO, __file__, 1, '%s - "WebSocket %s" [accepted]',
                               ("peer", "/ws/control?session_id=a-private-browser-id"), None)
    assert RedactSessionPaths().filter(record)
    assert record.args[1] == "/ws/control"


async def test_lock_contention_returns_retryable_failure(async_client):
    with practice_store.database():
        pass
    with sqlite3.connect(os.environ["TUTOR_PRACTICE_DB"]) as writer:
        writer.execute("BEGIN IMMEDIATE")
        result = await async_client.post("/api/chat", json={"session_id": "locked", "action": "start"})
        assert "storage is busy" in result.json()["error"]
        assert (await async_client.post("/api/clear", json={"session_id": "locked"})).status_code == 503
    result = await async_client.post("/api/chat", json={"session_id": "locked", "action": "start"})
    assert result.json()["quiz"]["phase"] == "question"


def test_existing_schema_migrates_in_place():
    with sqlite3.connect(os.environ["TUTOR_PRACTICE_DB"]) as old:
        old.executescript(practice_store.SCHEMA)
        old.execute("INSERT INTO practice_sessions(id, learner_id, revision, progress) VALUES (?, ?, ?, ?)",
                    ("guest:existing", "participant", "saved-revision", "{}"))
    assert practice_store.snapshot("guest:existing") == ("saved-revision", {})
    code = practice_store.issue_recovery("guest:existing")
    assert practice_store.recovery_owner(practice_store.pseudonym(code)) == "guest:existing"
    with practice_store.database() as migrated:
        assert migrated.execute("PRAGMA user_version").fetchone()[0] == 3
