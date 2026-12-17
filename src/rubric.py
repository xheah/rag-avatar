"""Versioned behavioural rubric and validation for practice assessments."""

from decimal import Decimal, ROUND_HALF_UP
import json
import os
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pydantic_core import PydanticCustomError

RUBRIC_VERSION = "1.0"
GRADING_PROMPT_VERSION = "guided-6.1"
ANCHORS = {
    "acknowledgement": (
        "Ignores or dismisses the concern.",
        "Offers a generic acknowledgement without identifying the concern.",
        "Identifies the stated concern respectfully.",
        "Validates why the specific concern matters to this buyer.",
        "Accurately reflects both the concern and its stakes, without assuming agreement or becoming defensive.",
    ),
    "objection_diagnosis": (
        "Makes no effort to understand the objection or assumes its cause.",
        "Asks a broad question that adds little clarity.",
        "Uses a relevant question or checks a plausible interpretation.",
        "Tests a likely underlying constraint or identifies the information needed to decide.",
        "Focuses on the decisive uncertainty with a neutral, proportionate question or explicitly uses facts the buyer has already supplied.",
    ),
    "relevant_response": (
        "Gives no relevant answer or relies on a material unsupported claim.",
        "Gives a generic pitch or responds only to a peripheral part of the objection.",
        "Offers a plausible and accurate response that addresses part of the concern.",
        "Connects a relevant option or verified capability to the buyer's need and handles material uncertainty.",
        "Addresses the scenario's material requirements with a credible, buyer-specific response or an appropriate conditional plan.",
    ),
    "communication_quality": (
        "Provides no assessable message or the message is hostile or unintelligible in meaning.",
        "The proposal is difficult to follow, evasive, or unnecessarily defensive.",
        "Communicates a clear, respectful basic message.",
        "Organises the response around the buyer's concern in clear, concise language.",
        "Makes a proportionate response easy to follow and invites a constructive buyer reply.",
    ),
    "appropriate_next_step": (
        "Proposes no next step or makes an inappropriate commitment.",
        "Suggests a vague or one-sided follow-up.",
        "Proposes a feasible action related to the objection.",
        "Proposes a concrete, low-pressure action that moves the decision forward.",
        "Makes the action mutually useful and specifies ownership, timing, or decision criteria where relevant.",
    ),
}
DEFAULT_WEIGHTS = dict(zip(ANCHORS, (15, 25, 30, 15, 15), strict=True))
LABELS = {
    "acknowledgement": "Acknowledgement",
    "objection_diagnosis": "Objection diagnosis",
    "relevant_response": "Relevant and accurate response",
    "communication_quality": "Communication quality",
    "appropriate_next_step": "Appropriate next step",
}
Competency = Literal[
    "acknowledgement", "objection_diagnosis", "relevant_response", "communication_quality", "appropriate_next_step",
]
ErrorKind = Literal["unsupported_claim", "fabricated_guarantee", "misleading_information"]
ERROR_KINDS = ("unsupported_claim", "fabricated_guarantee", "misleading_information")
SHORT_TEXT_LIMIT = 240
CRITERION_QUOTE_LIMIT = 420
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=SHORT_TEXT_LIMIT)]
Level = Annotated[int, Field(strict=True, ge=0, le=4)]


class AssessmentEvidenceError(ValueError):
    """A review cited evidence outside its permitted source."""


QUOTE_PAIRS = {('"', '"'), ("'", "'"), ("“", "”"), ("‘", "’")}
QUOTE_VARIANTS = {char: f"[{group}]" for group in ("'‘’", '"“”') for char in group}


def transcript_excerpts(transcript, max_length):
    """Yield bounded, contiguous excerpts for a grader to reference by ID."""
    for sentence in re.split(r"(?<=[.!?])\s+|(?<=[。！？])|\n+", transcript):
        remaining = sentence.strip()
        while remaining:
            end = len(remaining)
            if end > max_length:
                end = remaining.rfind(" ", 0, max_length + 1)
                if end <= 0:
                    break
            quote, remaining = remaining[:end].strip(), remaining[end:].lstrip()
            if quote:
                yield quote


def transcript_quote(evidence, transcript, max_length):
    """Return the original transcript span for an otherwise verbatim quote."""
    quote = evidence.strip()
    if (quote[:1], quote[-1:]) in QUOTE_PAIRS:
        quote = quote[1:-1].strip()
    for candidate in dict.fromkeys((quote, quote.rstrip(".?!"))):
        if not candidate:
            continue
        pattern = "".join(
            r"\s+" if part.isspace() else QUOTE_VARIANTS.get(part, re.escape(part))
            for part in re.findall(r"\s+|.", candidate)
        )
        if re.match(r"\w", candidate[0]):
            pattern = r"(?<!\w)" + pattern
        if re.match(r"\w", candidate[-1]):
            pattern += r"(?!\w)"
        match = re.search(pattern, transcript, re.IGNORECASE)
        if match and len(match[0]) <= max_length:
            return match[0]
    raise ValueError("Evidence must be an exact transcript quotation")


def validate_weights(weights):
    if set(weights) != set(ANCHORS) or any(type(value) is not int or value <= 0 for value in weights.values()):
        raise ValueError("Supply a positive integer weight for each competency")
    return weights


def configured_weights():
    raw = os.getenv("TUTOR_COMPETENCY_WEIGHTS")
    return validate_weights(json.loads(raw)) if raw else DEFAULT_WEIGHTS.copy()


def weighted_score(levels, weights):
    weighted = sum(levels[key] * weight for key, weight in weights.items())
    return int((Decimal(weighted * 25) / sum(weights.values())).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def assessment_score(assessment, weights):
    if assessment.insufficient_evidence or not getattr(assessment, "assessment_verified", True):
        return None
    levels = {item.id: item.level for item in assessment.criteria}
    return weighted_score(levels, weights) if levels.keys() == weights.keys() else None


class CriterionFeedback(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Competency
    level: Level
    max_level: Literal[4]
    evidence: str = Field(max_length=CRITERION_QUOTE_LIMIT)
    reason: ShortText


class Criterion(CriterionFeedback):
    @model_validator(mode="after")
    def positive_level_requires_evidence(self):
        if self.level and not self.evidence.strip():
            raise PydanticCustomError("missing_evidence", "Positive levels require a transcript quote")
        return self


class CriticalError(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ErrorKind
    evidence: ShortText
    reason: ShortText


class AssessmentFeedback(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario_id: str
    rubric_version: Literal["1.0"]
    criteria: list[CriterionFeedback]
    critical_errors: list[CriticalError] = Field(max_length=8)
    strength: str = Field(max_length=140)
    primary_weakness: str = Field(max_length=180)
    focus_skill: Competency
    retry_instruction: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
    insufficient_evidence: bool = Field(strict=True)
    source_id: str | None


class Assessment(AssessmentFeedback):
    criteria: list[Criterion] = Field(min_length=5, max_length=5)

    @model_validator(mode="after")
    def check_criteria(self):
        if {criterion.id for criterion in self.criteria} != set(ANCHORS):
            raise ValueError("Each competency must appear once")
        if any(c.level >= 2 for c in self.criteria) and not self.strength.strip():
            raise ValueError("Observable competency requires one coaching strength")
        if self.insufficient_evidence and (self.strength.strip() or self.critical_errors or any(c.level for c in self.criteria)):
            raise ValueError("An unassessable response cannot receive credit, a strength or critical flags")
        if self.critical_errors and next(c.level for c in self.criteria if c.id == "relevant_response") > 2:
            raise ValueError("Material critical errors are incompatible with a high accuracy level")
        return self

    def verify(self, scenario_id, transcript, passages, *, exact_evidence=False):
        if self.scenario_id != scenario_id:
            raise ValueError("Assessment belongs to another scenario")
        for item in (*self.criteria, *self.critical_errors):
            if item.evidence:
                if exact_evidence and item.evidence in transcript:
                    continue
                try:
                    if exact_evidence:
                        raise ValueError("Evidence must match the selected original excerpt")
                    limit = CRITERION_QUOTE_LIMIT if isinstance(item, Criterion) else SHORT_TEXT_LIMIT
                    item.evidence = transcript_quote(item.evidence, transcript, limit)
                except ValueError as error:
                    raise AssessmentEvidenceError(str(error)) from None
        if self.source_id is not None and self.source_id not in {passage.id for passage in passages}:
            raise AssessmentEvidenceError("Assessment cited an unavailable playbook passage")
        return self


def compare_attempts(previous, current, previous_transcript):
    before = {criterion["id"]: criterion for criterion in previous["criteria"]}
    previous_words = " ".join(re.findall(r"\w+", previous_transcript.casefold()))
    changes = []
    for after in current["criteria"]:
        prior = before[after["id"]]
        delta = after["level"] - prior["level"]
        quote = " ".join(re.findall(r"\w+", after["evidence"].casefold()))
        improved = (
            not previous["insufficient_evidence"] and not current["insufficient_evidence"]
            and delta > 0 and bool(quote) and f" {quote} " not in f" {previous_words} "
        )
        changes.append({
            "id": after["id"], "label": LABELS[after["id"]], "previous": prior, "current": after,
            "delta": delta, "improved": improved, "unresolved": prior["level"] < 3 and after["level"] < 3,
        })
    return {
        "previous_score": previous["score"], "current_score": current["score"],
        "score_change": current["score"] - previous["score"], "criteria": changes,
        "next_action": current["retry_instruction"],
    }
