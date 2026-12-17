"""Adaptive commands. A reply becomes playable only after its commit."""

import asyncio
import json
import os
import re
from time import perf_counter
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src import practice_store
from src.adaptive import assessment, dialogue, simulation, store
from src.adaptive.scenarios import Difficulty, catalog
from src.presentation import Language

Identifier = Annotated[str, Field(min_length=1, max_length=96, pattern=r"^[A-Za-z0-9_-]+$")]
END_REQUEST = re.compile(
    r"(?:(?:please\s+)?(?:end|stop) (?:the |this )?(?:role[ -]?play|conversation)[.!]?"
    r"|(?:请)?(?:结束|停止)(?:这次|本次)?(?:对话|角色扮演|模拟练习)[。！!]?)\s*", re.I,
)


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["start", "reply", "end", "assess"]
    conversation_id: Identifier
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=15)]
    scenario_id: Identifier | None = None
    scenario_version: Annotated[str, Field(max_length=20)] | None = None
    difficulty: Difficulty | None = None
    retry_of: Identifier | None = None

    @model_validator(mode="after")
    def validate_operation(self):
        selection = (self.scenario_id, self.scenario_version, self.difficulty, self.retry_of)
        if self.operation == "start":
            if self.expected_revision != 0:
                raise ValueError("New conversations start at revision zero")
            if self.retry_of:
                if any(selection[:3]) or self.retry_of == self.conversation_id:
                    raise ValueError("A retry uses the earlier scenario and difficulty")
            elif not all(selection[:3]):
                raise ValueError("Select a scenario version and difficulty")
        elif not self.expected_revision or any(selection):
            raise ValueError("Send the current revision for an existing conversation")
        return self


async def run(owner, command, turn_id, query, metrics, canceled, language: Language = "en"):
    receipt = [command.model_dump(), query]
    if language != "en":
        receipt.append(language)
    digest = practice_store.pseudonym(json.dumps(receipt, sort_keys=True))
    current = store.load(owner, command.conversation_id)
    if current:
        speech = store.receipt(current, turn_id, digest)
        if speech is not None:
            metrics["replayed"] = True
            return current.public(language), speech
    if command.operation == "start":
        if current:
            raise store.Conflict("The conversation already exists")
        if command.retry_of:
            earlier = store.load(owner, command.retry_of)
            if earlier is None or not earlier.state.termination:
                raise store.Conflict("Finish the earlier conversation before retrying")
            scenario, difficulty = earlier.scenario, earlier.state.difficulty
        else:
            scenario, difficulty = catalog().get(command.scenario_id), command.difficulty
            if scenario is None or scenario.version != command.scenario_version:
                raise store.Conflict("The selected scenario version is unavailable")
        opening = scenario.localized(language).opening[tuple(simulation.POLICIES).index(difficulty)]
        store.create(owner, command.conversation_id, scenario, simulation.initial_state(scenario, difficulty),
                     turn_id, digest, opening)
        return store.load(owner, command.conversation_id).public(language), opening
    if current is None or current.revision != command.expected_revision:
        raise store.Conflict("The conversation has moved on")
    if command.operation == "assess" and current.assessment is not None:
        return current.public(language), ""

    state = current.state
    scenario = current.scenario.localized(language)
    events = []
    review = None
    transition = {"operation": command.operation, "language": language}
    learner_ended = command.operation == "end" or (
        command.operation == "reply" and END_REQUEST.fullmatch(query)
    )
    if learner_ended:
        if state.termination:
            raise store.Conflict("The conversation has ended")
        state = state.model_copy(update={"phase": "ended", "termination": "learner"})
        speech = ("谢谢你的时间。我们先聊到这里，接下来一起回顾刚才的对话。"
                  if language == "zh" else "Thanks for the conversation. Let’s pause here and review what happened.")
        events.extend((("buyer", speech), ("ended", "learner")))
    elif command.operation == "reply":
        if state.termination:
            raise store.Conflict("The conversation has ended")
        allowed = simulation.eligible_moves(scenario, state, query, current.events, language)
        started = perf_counter()
        try:
            proposal = await simulation.propose(scenario, state, query, current.events, allowed, metrics)
            state = simulation.apply_proposal(state, proposal, allowed)
        finally:
            metrics["adaptive_buyer_ms"] = round((perf_counter() - started) * 1000, 1)
        transition.update(proposal=proposal.model_dump(), prompt_version=simulation.BUYER_PROMPT_VERSION,
                          model=metrics.get("llm_model"))
        speech = proposal.spoken_reply
        if os.getenv("TUTOR_ADAPTIVE_DIALOGUE") == "constrained":
            if canceled.is_set():
                raise asyncio.CancelledError()
            persona = {"role": scenario.role, "organization": scenario.organization}
            speech = await dialogue.realise(proposal, query, current.events, persona, metrics, language=language)
            transition["dialogue"] = {
                "version": dialogue.VERSION, "status": metrics["adaptive_dialogue_status"],
                "model": metrics.get("adaptive_dialogue_model"),
            }
        events.extend((("learner", query), ("buyer", speech)))
        if state.termination:
            events.append(("ended", state.termination))
    else:
        if not state.termination:
            raise store.Conflict("Coaching is available after the conversation ends")
        started = perf_counter()
        try:
            review = await assessment.assess(scenario, current.events, metrics, language)
        finally:
            metrics["adaptive_assessment_ms"] = round((perf_counter() - started) * 1000, 1)
        speech = " ".join(part for part in (review["overall"], review["strength"], review["missed_opportunity"],
                                           review["recommendation"]) if part)
        events.append(("coaching", speech))
    if canceled.is_set():
        raise asyncio.CancelledError()
    store.commit(owner, current, state, turn_id, digest, speech, transition, events, review)
    return store.load(owner, current.id).public(language), speech
