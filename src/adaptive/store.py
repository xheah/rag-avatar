"""Transaction boundaries and public transcript snapshots for adaptive sessions."""

import json
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass

from src import practice_store
from src.adaptive.scenarios import Scenario
from src.adaptive.simulation import BuyerState
from src.presentation import Language


class Conflict(ValueError):
    pass


@dataclass(frozen=True)
class Conversation:
    id: str
    scenario: Scenario
    state: BuyerState
    revision: int
    events: list[dict]
    assessment: dict | None

    def public(self, language: Language = "en"):
        scenario = self.scenario.localized(language)
        outcome = next((item.label for item in scenario.outcomes if item.id == self.state.outcome), None)
        if self.state.outcome == "declined":
            outcome = "客户决定不再推进" if language == "zh" else "The buyer declined to proceed"
        return {
            "id": self.id, "scenario": scenario.public(), "revision": self.revision,
            "difficulty": self.state.difficulty, "termination": self.state.termination,
            "outcome": outcome, "events": [event for event in self.events if event["kind"] != "ended"],
            "assessment": self.assessment,
        }


@contextmanager
def database():
    with practice_store.database(timeout=practice_store.INTERACTIVE_SQLITE_TIMEOUT) as connection:
        connection.row_factory = sqlite3.Row
        yield connection


def load(owner, conversation_id=None):
    with database() as connection:
        connection.execute("BEGIN")
        row = connection.execute(
            """SELECT a.* FROM adaptive_sessions a JOIN practice_sessions p ON p.id=a.owner_id
               WHERE a.owner_id=? AND (? IS NULL OR a.id=?) AND p.updated_at > datetime('now', ?)
               ORDER BY a.updated_at DESC, a.rowid DESC LIMIT 1""",
            (owner, conversation_id, conversation_id, practice_store.retention_window()),
        ).fetchone()
        if row is None:
            return None
        events = [dict(event) for event in connection.execute(
            """SELECT ordinal, turn_id, kind, content FROM adaptive_events
               WHERE conversation_id=? ORDER BY ordinal""",
            (row["id"],),
        )]
        return Conversation(
            id=row["id"], scenario=Scenario.model_validate_json(row["definition"]),
            state=BuyerState.model_validate_json(row["state"]), revision=row["revision"], events=events,
            assessment=json.loads(row["assessment"]) if row["assessment"] is not None else None,
        )


def receipt(conversation, turn_id, digest):
    with database() as connection:
        row = connection.execute(
            """SELECT revision, request_digest, speech FROM adaptive_turns
               WHERE conversation_id=? AND id=?""",
            (conversation.id, turn_id),
        ).fetchone()
        if row is None:
            return None
        if row["request_digest"] != digest:
            raise Conflict("The turn ID was used with different content")
        # Return current state for old retries without restarting their obsolete audio.
        return row["speech"] if row["revision"] == conversation.revision else ""


def write_receipt(connection, conversation_id, turn_id, revision, digest, speech, transition, events):
    connection.execute(
        """INSERT INTO adaptive_turns
           (conversation_id, id, revision, request_digest, speech, transition) VALUES (?, ?, ?, ?, ?, ?)""",
        (conversation_id, turn_id, revision, digest, speech, json.dumps(transition)),
    )
    previous = connection.execute(
        "SELECT COALESCE(MAX(ordinal), 0) FROM adaptive_events WHERE conversation_id=?", (conversation_id,),
    ).fetchone()[0]
    connection.executemany(
        "INSERT INTO adaptive_events(conversation_id, ordinal, turn_id, kind, content) VALUES (?, ?, ?, ?, ?)",
        [(conversation_id, ordinal, turn_id, kind, content)
         for ordinal, (kind, content) in enumerate(events, previous + 1)],
    )


def create(owner, conversation_id, scenario, state, turn_id, digest, opening):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("DELETE FROM practice_sessions WHERE id=? AND updated_at <= datetime('now', ?)",
                           (owner, practice_store.retention_window()))
        if connection.execute("SELECT 1 FROM adaptive_sessions WHERE id=?", (conversation_id,)).fetchone():
            raise Conflict("The conversation ID is already in use")
        connection.execute(
            """INSERT INTO practice_sessions(id, learner_id, revision, progress) VALUES (?, ?, ?, '{}')
               ON CONFLICT(id) DO UPDATE SET updated_at=CURRENT_TIMESTAMP""",
            (owner, practice_store.pseudonym(owner.split(":", 1)[0]), practice_store.pseudonym(conversation_id)),
        )
        connection.execute(
            """INSERT INTO adaptive_sessions(id, owner_id, scenario_id, scenario_version, persona_version,
               difficulty, definition, revision, state) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)""",
            (conversation_id, owner, scenario.id, scenario.version, scenario.persona_version,
             state.difficulty, scenario.model_dump_json(), state.model_dump_json()),
        )
        write_receipt(connection, conversation_id, turn_id, 1, digest, opening, {"operation": "start"},
                      [("buyer", opening)])


def commit(owner, conversation, state, turn_id, digest, speech, transition, events, assessment=None):
    revision = conversation.revision + 1
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        result = connection.execute(
            """UPDATE adaptive_sessions SET revision=?, state=?, assessment=?, updated_at=CURRENT_TIMESTAMP
               WHERE id=? AND owner_id=? AND revision=? AND EXISTS
                 (SELECT 1 FROM practice_sessions WHERE id=? AND updated_at > datetime('now', ?))""",
            (revision, state.model_dump_json(), json.dumps(assessment) if assessment is not None else None,
             conversation.id, owner, conversation.revision, owner, practice_store.retention_window()),
        )
        if result.rowcount != 1:
            raise Conflict("The conversation revision has changed")
        write_receipt(connection, conversation.id, turn_id, revision, digest, speech, transition, events)
        connection.execute("UPDATE practice_sessions SET updated_at=CURRENT_TIMESTAMP WHERE id=?", (owner,))
