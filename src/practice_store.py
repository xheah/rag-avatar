"""SQLite persistence for practice. The Ask Nathan context remains ephemeral."""

from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
from uuid import uuid4

from src.config import BASE_DIR

SCHEMA = """
CREATE TABLE IF NOT EXISTS practice_sessions (
    id TEXT PRIMARY KEY,
    learner_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    progress TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS practice_attempts (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
    round_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    scenario_version TEXT NOT NULL,
    attempt_number INTEGER NOT NULL CHECK(attempt_number > 0),
    previous_attempt_id TEXT REFERENCES practice_attempts(id),
    graded_at TEXT NOT NULL,
    record TEXT NOT NULL,
    UNIQUE(session_id, round_id, scenario_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS practice_attempts_by_session ON practice_attempts(session_id, graded_at);
CREATE TABLE IF NOT EXISTS practice_replays (
    session_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY(session_id, turn_id)
);
PRAGMA user_version=1;
"""


@contextmanager
def database():
    path = Path(os.getenv("TUTOR_PRACTICE_DB", Path(BASE_DIR) / "data" / "practice.sqlite3"))
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(descriptor)
    with closing(sqlite3.connect(path, timeout=2)) as connection, connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA secure_delete=ON")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            connection.executescript(SCHEMA)
        elif version != 1:
            raise RuntimeError(f"Unsupported practice database schema version {version}")
        yield connection


def pseudonym(value):
    return sha256(value.encode()).hexdigest()


def snapshot(session_id):
    with database() as connection:
        row = connection.execute(
            "SELECT revision, progress FROM practice_sessions WHERE id=?", (session_id,),
        ).fetchone()
    return (row[0], json.loads(row[1])) if row else (None, None)


def replay(session_id, turn_id):
    if not turn_id:
        return None
    with database() as connection:
        row = connection.execute(
            """SELECT r.record, r.revision = s.revision FROM practice_replays r
               JOIN practice_sessions s ON s.id = r.session_id WHERE r.session_id=? AND r.turn_id=?""",
            (session_id, turn_id),
        ).fetchone()
    return (json.loads(row[0]), bool(row[1])) if row else None


def save(session_id, expected, progress, attempt, turn_id, replay_record):
    revision = uuid4().hex
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        existing = connection.execute("SELECT revision FROM practice_sessions WHERE id=?", (session_id,)).fetchone()
        if (existing[0] if existing else None) != expected:
            return False
        connection.execute(
            """INSERT INTO practice_sessions(id, learner_id, revision, progress) VALUES (?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, progress=excluded.progress,
               updated_at=CURRENT_TIMESTAMP""",
            (session_id, pseudonym(session_id.split(":", 1)[0]), revision, json.dumps(progress)),
        )
        if attempt:
            connection.execute(
                """INSERT INTO practice_attempts
                   (id, session_id, round_id, scenario_id, scenario_version, attempt_number,
                    previous_attempt_id, graded_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (attempt["id"], session_id, attempt["round_id"], attempt["scenario"]["id"],
                 attempt["scenario"]["version"], attempt["attempt_number"], attempt["previous_attempt_id"],
                 attempt["graded_at"], json.dumps(attempt)),
            )
        if turn_id:
            connection.execute(
                "INSERT INTO practice_replays VALUES (?, ?, ?, ?)",
                (session_id, turn_id, revision, json.dumps(replay_record)),
            )
    return True


def restore(session_id):
    with database() as connection:
        connection.execute("BEGIN")
        session = connection.execute("SELECT progress FROM practice_sessions WHERE id=?", (session_id,)).fetchone()
        if not session:
            return None, []
        progress = json.loads(session[0])
        rows = connection.execute(
            """SELECT record FROM practice_attempts WHERE session_id=?
               ORDER BY (round_id=?) DESC, graded_at DESC LIMIT 100""",
            (session_id, progress["round_id"]),
        ).fetchall()
    return progress, [json.loads(row[0]) for row in reversed(rows)]


def delete_session(session_id):
    with database() as connection:
        connection.execute("DELETE FROM practice_sessions WHERE id=?", (session_id,))
