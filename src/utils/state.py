import asyncio
from collections import OrderedDict, deque
from dataclasses import asdict, dataclass, field
from time import monotonic

from src import practice_store

SESSION_TTL = 60 * 60
MAX_SESSIONS = 512
MAX_REPLAYS = 12


@dataclass(frozen=True)
class QuizProgress:
    asked_ids: tuple[str, ...]
    active_id: str | None
    round_id: str
    weights: dict[str, int]
    scenario: dict | None
    phase: str = "question"
    attempt_number: int = 1
    last_attempt: dict | None = None
    completed_ids: tuple[str, ...] = ()
    skipped_ids: tuple[str, ...] = ()
    scenario_ids: tuple[str, ...] = ()
    ordinary_feedback_ids: tuple[str, ...] = ()


@dataclass
class Session:
    history: deque = field(default_factory=lambda: deque(maxlen=12))
    active_turn_id: str | None = None
    cancel: asyncio.Event = field(default_factory=asyncio.Event)
    replays: OrderedDict = field(default_factory=OrderedDict)
    last_used: float = field(default_factory=monotonic)


class StateManager:
    def __init__(self):
        self._sessions: OrderedDict[str, Session] = OrderedDict()
        self._pcs: set = set()

    def expire_sessions(self):
        now = monotonic()
        while self._sessions:
            oldest, entry = next(iter(self._sessions.items()))
            if now - entry.last_used < SESSION_TTL:
                break
            entry.cancel.set()
            self._sessions.pop(oldest)

    def _touch(self, session_id: str) -> Session:
        self.expire_sessions()
        entry = self._sessions.get(session_id)
        if entry is None:
            if len(self._sessions) >= MAX_SESSIONS:
                _, oldest = self._sessions.popitem(last=False)
                oldest.cancel.set()
            entry = self._sessions[session_id] = Session()
        entry.last_used = monotonic()
        self._sessions.move_to_end(session_id)
        return entry

    def get_history(self, session_id: str) -> list[dict[str, str]]:
        return list(self._touch(session_id).history)

    def clear_session(self, session_id: str):
        entry = self._sessions.pop(session_id, None)
        if entry:
            entry.cancel.set()

    def practice_snapshot(self, session_id: str):
        revision, progress = practice_store.snapshot(session_id)
        return revision, QuizProgress(**progress) if progress else None

    def get_quiz_progress(self, session_id: str) -> QuizProgress | None:
        return self.practice_snapshot(session_id)[1]

    def get_replay(self, session_id: str, turn_id: str | None):
        return self._touch(session_id).replays.get(turn_id)

    def get_cancel_event(self, session_id: str) -> asyncio.Event:
        return self._touch(session_id).cancel

    def interrupt_turn(self, session_id: str, turn_id: str | None):
        entry = self._touch(session_id)
        if turn_id is None or turn_id == entry.active_turn_id:
            entry.cancel.set()

    def start_turn(self, session_id: str, turn_id: str | None = None) -> asyncio.Event:
        entry = self._touch(session_id)
        entry.cancel.set()
        entry.cancel = asyncio.Event()
        entry.active_turn_id = turn_id
        return entry.cancel

    def commit_turn(
        self, session_id, cancel, turn_id, action, query, progress, result, *, resolved_action,
        expected_revision, previous_progress, attempt,
    ) -> bool:
        entry = self._sessions.get(session_id)
        if not entry or entry.cancel is not cancel or cancel.is_set():
            return False
        if progress != previous_progress and not practice_store.save(
            session_id, expected_revision, asdict(progress), attempt, turn_id, (action, query, result),
        ):
            return False
        if query and resolved_action == "ask":
            entry.history.extend((
                {"role": "user", "content": query[:1500]},
                {"role": "assistant", "content": result["text"][:1500]},
            ))
        # Practice transitions are replayed from SQLite so retention and
        # operator-side deletion also revoke their replay payloads.
        if turn_id and resolved_action == "ask":
            entry.replays[turn_id] = (action, query, result)
            if len(entry.replays) > MAX_REPLAYS:
                entry.replays.popitem(last=False)
        self._touch(session_id)
        return True

    def add_pc(self, pc):
        self._pcs.add(pc)

    def remove_pc(self, pc):
        self._pcs.discard(pc)

    def peers(self):
        return tuple(self._pcs)


app_state = StateManager()
