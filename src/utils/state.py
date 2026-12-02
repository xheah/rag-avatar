import asyncio
from dataclasses import dataclass
from typing import Dict, Set


@dataclass(frozen=True)
class QuizProgress:
    asked_ids: tuple[str, ...]
    active_id: str | None


class StateManager:
    def __init__(self):
        self._sessions: Dict[str, str] = {}
        self._quizzes: Dict[str, QuizProgress] = {}
        self._cancel_events: Dict[str, asyncio.Event] = {}
        self._pcs: Set = set()

    def get_session(self, session_id: str) -> str:
        return self._sessions.get(session_id, "")

    def update_session(self, session_id: str, content: str):
        if session_id not in self._sessions:
            self._sessions[session_id] = content
        else:
            self._sessions[session_id] += content

    def clear_session(self, session_id: str):
        self._sessions[session_id] = ""
        self._quizzes.pop(session_id, None)

    def get_quiz_progress(self, session_id: str) -> QuizProgress | None:
        return self._quizzes.get(session_id)

    def set_quiz_progress(self, session_id: str, progress: QuizProgress | None):
        if progress is not None:
            self._quizzes[session_id] = progress
        else:
            self._quizzes.pop(session_id, None)

    def get_cancel_event(self, session_id: str) -> asyncio.Event:
        if session_id not in self._cancel_events:
            self._cancel_events[session_id] = asyncio.Event()
        return self._cancel_events[session_id]

    def start_turn(self, session_id: str) -> asyncio.Event:
        previous = self._cancel_events.get(session_id)
        if previous is not None:
            previous.set()
        cancel_event = asyncio.Event()
        self._cancel_events[session_id] = cancel_event
        return cancel_event

    def add_pc(self, pc):
        self._pcs.add(pc)

    def remove_pc(self, pc):
        self._pcs.discard(pc)

# Global instance to be used by the application
app_state = StateManager()
