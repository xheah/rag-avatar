import asyncio
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from time import monotonic

SESSION_TTL = 60 * 60
MAX_SESSIONS = 512
MAX_REPLAYS = 12


@dataclass(frozen=True)
class QuizProgress:
    asked_ids: tuple[str, ...]
    active_id: str | None


@dataclass
class Session:
    history: deque = field(default_factory=lambda: deque(maxlen=12))
    quiz: QuizProgress | None = None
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

    def get_quiz_progress(self, session_id: str) -> QuizProgress | None:
        return self._touch(session_id).quiz

    def get_replay(self, session_id: str, turn_id: str | None):
        return self._touch(session_id).replays.get(turn_id)

    def get_cancel_event(self, session_id: str) -> asyncio.Event:
        return self._touch(session_id).cancel

    def start_turn(self, session_id: str) -> asyncio.Event:
        entry = self._touch(session_id)
        entry.cancel.set()
        entry.cancel = asyncio.Event()
        return entry.cancel

    def commit_turn(self, session_id, cancel, turn_id, action, query, progress, result) -> bool:
        entry = self._sessions.get(session_id)
        if not entry or entry.cancel is not cancel or cancel.is_set():
            return False
        entry.quiz = progress
        if query and action in ("auto", "ask", "answer"):
            entry.history.extend((
                {"role": "user", "content": query[:1500]},
                {"role": "assistant", "content": result["text"][:1500]},
            ))
        if turn_id:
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
