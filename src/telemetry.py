"""Structured, transcript-free operational records for the Sales Tutor logs."""

import json
import logging
from time import time

from src.practice_store import pseudonym

logger = logging.getLogger("uvicorn.error").getChild("sales_tutor")


def emit(kind, *, session_id=None, **values):
    if session_id:
        values["session"] = pseudonym(session_id)
    logger.info("Tutor telemetry %s", json.dumps({"event": kind, "at": time(), **values}, separators=(",", ":")))
