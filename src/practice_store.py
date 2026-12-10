"""SQLite persistence for practice. The Ask Nathan context remains ephemeral."""

from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
from secrets import token_urlsafe
from uuid import uuid4

from src.config import BASE_DIR

INTERACTIVE_SQLITE_TIMEOUT = 0.05


def is_busy(error):
    return isinstance(error, sqlite3.OperationalError) and (getattr(error, "sqlite_errorcode", 0) & 255) in (
        sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED,
    )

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

RECOVERY_SCHEMA = """
CREATE TABLE IF NOT EXISTS practice_recovery (
    digest TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE REFERENCES practice_sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS practice_sessions_by_update ON practice_sessions(updated_at);
PRAGMA user_version=2;
"""

ADAPTIVE_SCHEMA = """
CREATE TABLE IF NOT EXISTS adaptive_sessions (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
    scenario_id TEXT NOT NULL,
    scenario_version TEXT NOT NULL,
    persona_version TEXT NOT NULL,
    difficulty TEXT NOT NULL CHECK(difficulty IN ('beginner', 'intermediate', 'advanced')),
    definition TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    state TEXT NOT NULL,
    assessment TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS adaptive_by_owner ON adaptive_sessions(owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS adaptive_turns (
    conversation_id TEXT NOT NULL REFERENCES adaptive_sessions(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    request_digest TEXT NOT NULL,
    speech TEXT NOT NULL,
    transition TEXT NOT NULL,
    PRIMARY KEY(conversation_id, id),
    UNIQUE(conversation_id, revision)
);
CREATE TABLE IF NOT EXISTS adaptive_events (
    conversation_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal > 0),
    turn_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('buyer', 'learner', 'ended', 'coaching')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(conversation_id, ordinal),
    FOREIGN KEY(conversation_id, turn_id) REFERENCES adaptive_turns(conversation_id, id) ON DELETE CASCADE
);
PRAGMA user_version=3;
"""


def retention_window():
    days = int(os.getenv("TUTOR_RETENTION_DAYS", "30"))
    if not 1 <= days <= 3650:
        raise ValueError("TUTOR_RETENTION_DAYS must be between 1 and 3650")
    return f"-{days} days"


@contextmanager
def database(*, timeout=2):
    path = Path(os.getenv("TUTOR_PRACTICE_DB", Path(BASE_DIR) / "data" / "practice.sqlite3"))
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(descriptor)
    with closing(sqlite3.connect(path, timeout=timeout)) as connection, connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA secure_delete=ON")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            connection.executescript(SCHEMA)
            version = 1
        if version == 1:
            connection.executescript(RECOVERY_SCHEMA)
            version = 2
        if version == 2:
            connection.executescript(ADAPTIVE_SCHEMA)
        elif version != 3:
            raise RuntimeError(f"Unsupported practice database schema version {version}")
        yield connection


def pseudonym(value):
    return sha256(value.encode()).hexdigest()


def read_progress(connection, session_id, raw):
    progress = json.loads(raw)
    if "completed_ids" not in progress and "round_id" in progress:
        rows = connection.execute(
            "SELECT DISTINCT scenario_id FROM practice_attempts WHERE session_id=? AND round_id=?",
            (session_id, progress["round_id"]),
        )
        completed = {row[0] for row in rows}
        asked = progress["asked_ids"]
        past = asked if progress["phase"] == "complete" else asked[:-1]
        progress["completed_ids"] = [key for key in asked if key in completed]
        progress["skipped_ids"] = [key for key in past if key not in completed]
    return progress


def snapshot(session_id):
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        row = connection.execute(
            "SELECT revision, progress FROM practice_sessions WHERE id=? AND updated_at > datetime('now', ?)",
            (session_id, retention_window()),
        ).fetchone()
        return (row[0], read_progress(connection, session_id, row[1])) if row else (None, None)


def replay(session_id, turn_id):
    if not turn_id:
        return None
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        row = connection.execute(
            """SELECT r.record, r.revision = s.revision FROM practice_replays r
               JOIN practice_sessions s ON s.id = r.session_id WHERE r.session_id=? AND r.turn_id=?
               AND s.updated_at > datetime('now', ?)""",
            (session_id, turn_id, retention_window()),
        ).fetchone()
    return (json.loads(row[0]), bool(row[1])) if row else None


def save(session_id, expected, progress, attempt, turn_id, replay_record):
    revision = uuid4().hex
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("DELETE FROM practice_sessions WHERE id=? AND updated_at <= datetime('now', ?)",
                           (session_id, retention_window()))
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
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        connection.execute("BEGIN")
        session = connection.execute(
            "SELECT progress FROM practice_sessions WHERE id=? AND updated_at > datetime('now', ?)",
            (session_id, retention_window()),
        ).fetchone()
        if not session:
            return None, []
        progress = read_progress(connection, session_id, session[0])
        rows = connection.execute(
            """SELECT record FROM practice_attempts WHERE session_id=?
               ORDER BY (round_id=?) DESC, graded_at DESC LIMIT 100""",
            (session_id, progress["round_id"]),
        ).fetchall()
    return progress, [json.loads(row[0]) for row in reversed(rows)]


def delete_session(session_id):
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        connection.execute("DELETE FROM practice_sessions WHERE id=?", (session_id,))


def purge_expired():
    with database() as connection:
        return connection.execute("DELETE FROM practice_sessions WHERE updated_at <= datetime('now', ?)",
                                  (retention_window(),)).rowcount


def issue_recovery(session_id):
    code = token_urlsafe(32)
    with database() as connection:
        result = connection.execute(
            """INSERT INTO practice_recovery(digest, session_id)
               SELECT ?, id FROM practice_sessions WHERE id=? AND updated_at > datetime('now', ?)
               ON CONFLICT(session_id) DO UPDATE SET digest=excluded.digest""",
            (pseudonym(code), session_id, retention_window()),
        )
    return code if result.rowcount else None


def recovery_owner(digest):
    with database(timeout=INTERACTIVE_SQLITE_TIMEOUT) as connection:
        row = connection.execute(
            """SELECT s.id FROM practice_recovery r JOIN practice_sessions s ON s.id=r.session_id
               WHERE r.digest=? AND s.updated_at > datetime('now', ?)""",
            (digest, retention_window()),
        ).fetchone()
    return row[0] if row else None


def delete_by_browser_id(browser_id):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        rows = connection.execute(
            "SELECT id FROM practice_sessions WHERE id=? OR substr(id, -length(?)-1)=?",
            (browser_id, browser_id, f":{browser_id}"),
        ).fetchall()
        if len(rows) != 1:
            return False
        connection.execute("DELETE FROM practice_sessions WHERE id=?", (rows[0][0],))
    return True
