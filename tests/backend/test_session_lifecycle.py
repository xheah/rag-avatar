import asyncio
import logging
import os
import sqlite3
from threading import Event

from httpx import ASGITransport, AsyncClient

from src import access, practice_store
from src.api import RedactSessionPaths, app


async def test_retired_recovery_routes_and_existing_cookie_expiry(monkeypatch):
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
        for path in ("/api/practice/recovery-code", "/api/practice/recover"):
            assert (await owner.post(path, json={"session_id": "saved-practice", "code": "a" * 43})).status_code in (404, 405)
        secret = access.guest_secret()
        guest = access.read_guest(owner.cookies[access.COOKIE], secret)
        digest = practice_store.pseudonym("previously issued code")
        with practice_store.database() as connection:
            connection.execute("INSERT INTO practice_recovery(digest, session_id) VALUES (?, ?)",
                               (digest, f"{guest}:saved-practice"))
        now += access.GUEST_LIFETIME + 1
        assert (await owner.get("/api/practice/saved-practice")).status_code == 401
        payload = f"{digest}.{now}"
        signature = access.hmac.digest(access.recovery_secret(secret).encode(), payload.encode(), "sha256").hex()
        replacement.cookies.set(access.RECOVERY_COOKIE, f"{payload}.{signature}")
        assert (await replacement.get("/api/practice/saved-practice")).json()["quiz"]["phase"] == "question"
        assert (await replacement.get("/api/practice/other-practice")).status_code == 401

        assert (await replacement.post("/api/clear", json={"session_id": "saved-practice"})).status_code == 200
        assert (await replacement.get("/api/practice/saved-practice")).status_code == 401
        with practice_store.database() as connection:
            assert connection.execute("SELECT count(*) FROM practice_sessions").fetchone()[0] == 1
            assert connection.execute("SELECT count(*) FROM practice_recovery").fetchone()[0] == 0
            assert connection.execute("SELECT count(*) FROM practice_replays").fetchone()[0] == 1


def test_retention_blocks_access_at_cutoff_and_cascades(monkeypatch):
    monkeypatch.setenv("TUTOR_RETENTION_DAYS", "1")
    assert practice_store.save("guest:expired", None, {"round_id": "r", "asked_ids": [], "phase": "question"},
                               None, "turn", {"replay": True})
    digest = practice_store.pseudonym("previously issued code")
    with practice_store.database() as connection:
        connection.execute("INSERT INTO practice_recovery(digest, session_id) VALUES (?, ?)", (digest, "guest:expired"))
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


async def test_failed_clear_preserves_ask_context(async_client, monkeypatch):
    histories = []

    async def coach(_question, _passages, history, _metrics, *, language):
        histories.append(history)
        yield "Ask for the buyer’s decision criteria."

    monkeypatch.setattr("src.tutor.stream_coaching", coach)
    session = {"session_id": "failed-clear-keeps-context"}
    first = "How should I run a security review?"
    reply = await async_client.post("/api/chat", json={**session, "action": "ask", "message": first})
    assert reply.json()["response"]

    with sqlite3.connect(os.environ["TUTOR_PRACTICE_DB"]) as writer:
        writer.execute("BEGIN IMMEDIATE")
        assert (await async_client.post("/api/clear", json=session)).status_code == 503

    second = "How should I prepare for an internal approval?"
    reply = await async_client.post("/api/chat", json={**session, "action": "ask", "message": second})
    assert reply.json()["response"]
    assert [item["content"] for item in histories[-1] if item["role"] == "user"] == [first]


async def test_slow_practice_restore_keeps_health_endpoint_responsive(async_client, monkeypatch):
    entered, release = Event(), Event()

    def slow_restore(_key):
        entered.set()
        release.wait(2)
        return None, []

    monkeypatch.setattr(practice_store, "restore", slow_restore)
    restore = asyncio.create_task(async_client.get("/api/practice/slow-restore"))
    try:
        assert await asyncio.to_thread(entered.wait, 1)
        assert (await async_client.get("/healthz")).status_code == 200
        assert not restore.done()
    finally:
        release.set()
        response = await restore
    assert response.json() == {"quiz": None, "attempts": []}


def test_existing_schema_migrates_in_place():
    with sqlite3.connect(os.environ["TUTOR_PRACTICE_DB"]) as old:
        old.executescript(practice_store.SCHEMA)
        old.execute("INSERT INTO practice_sessions(id, learner_id, revision, progress) VALUES (?, ?, ?, ?)",
                    ("guest:existing", "participant", "saved-revision", "{}"))
    assert practice_store.snapshot("guest:existing") == ("saved-revision", {})
    with practice_store.database() as migrated:
        assert migrated.execute("SELECT count(*) FROM practice_recovery").fetchone()[0] == 0
        assert migrated.execute("PRAGMA user_version").fetchone()[0] == 3
