"""WebSocket control and new-turn cancellation isolation."""

from contextlib import aclosing
from time import monotonic, sleep

import pytest
from starlette.testclient import TestClient

from src.api import app
from src.turns import turn_events
from src.utils.state import app_state


def wait_for_cancel(event):
    deadline = monotonic() + 0.6
    while not event.is_set() and monotonic() < deadline:
        sleep(0.01)
    assert event.is_set()


class TestControlWebSocket:
    def test_connection_and_reconnection(self):
        with TestClient(app) as client:
            for _ in range(2):
                with client.websocket_connect("/ws/control?session_id=ws-reconnect"):
                    assert not app_state.get_cancel_event("ws-reconnect").is_set()

    def test_cancel_is_isolated_to_its_session(self):
        with TestClient(app) as client:
            with client.websocket_connect("/ws/control?session_id=ws-a") as channel:
                with client.websocket_connect("/ws/control?session_id=ws-b"):
                    channel.send_json({"type": "barge_in"})
                    wait_for_cancel(app_state.get_cancel_event("ws-a"))
                    assert not app_state.get_cancel_event("ws-b").is_set()

    @pytest.mark.parametrize("payload", ("broken JSON", "null", '{"type":"unknown"}'))
    def test_ignores_unrecognized_messages(self, payload):
        with TestClient(app) as client:
            with client.websocket_connect("/ws/control?session_id=ws-ignored") as channel:
                event = app_state.start_turn("ws-ignored")
                channel.send_text(payload)
                channel.send_json({"type": "barge_in"})
                wait_for_cancel(event)

    async def test_next_stream_replaces_the_canceled_event(self):
        session = "ws-next-stream"
        old = app_state.get_cancel_event(session)
        old.set()
        async with aclosing(turn_events("Hello", session)) as stream:
            received = [event async for event in stream]
        assert received[-1]["status"] == "complete"
        assert app_state.get_cancel_event(session) is not old
        assert not app_state.get_cancel_event(session).is_set()
