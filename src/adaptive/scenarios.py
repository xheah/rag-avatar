import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, model_validator

from src.config import BASE_DIR

Difficulty = Literal["beginner", "intermediate", "advanced"]


class Definition(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class Concern(Definition):
    id: str
    cue: str
    specificity: str
    response: str
    objection: str
    fact: str
    addressed: str


class Outcome(Definition):
    id: str
    label: str
    cue: str
    requires: tuple[str, ...]
    reply: str


class Scenario(Definition):
    id: str
    version: str
    persona_version: str
    rubric_version: str
    title: str
    role: str
    organization: str
    briefing: str
    objective: str
    opening: tuple[str, str, str]
    constraints: tuple[str, ...]
    concerns: tuple[Concern, ...]
    outcomes: tuple[Outcome, ...]
    rubric: tuple[str, ...]
    playbook_ids: tuple[str, ...]

    @model_validator(mode="after")
    def validate_definition(self):
        ids = {concern.id for concern in self.concerns}
        if len(ids) != len(self.concerns) or len(ids) < 3:
            raise ValueError("Each scenario needs at least three distinct concerns")
        if len({outcome.id for outcome in self.outcomes}) != len(self.outcomes):
            raise ValueError("Outcome IDs must be unique")
        for outcome in self.outcomes:
            if not outcome.requires or set(outcome.requires) - ids:
                raise ValueError("Every successful outcome needs valid supporting concerns")
            re.compile(outcome.cue)
        for concern in self.concerns:
            for pattern in (concern.cue, concern.specificity, concern.response):
                re.compile(pattern)
        return self

    def public(self):
        return self.model_dump(include={"id", "version", "title", "role", "organization", "briefing", "objective"})


def enabled():
    return os.getenv("TUTOR_ADAPTIVE_ENABLED") == "1"


@lru_cache(maxsize=1)
def catalog():
    path = Path(BASE_DIR) / "data" / "adaptive_scenarios.json"
    scenarios = [Scenario.model_validate(row) for row in json.loads(path.read_text(encoding="utf-8"))]
    by_id = {scenario.id: scenario for scenario in scenarios}
    if len(by_id) != len(scenarios):
        raise ValueError("Adaptive scenario IDs must be unique")
    return by_id
