"""Run coaching and rubric assessment for the shared turn service."""

from contextlib import aclosing
from dataclasses import dataclass
from functools import partial
import re

from src.config import GROQ_GRADER_MODEL
from src.llm.prompts import QuizFeedback, generate_rag_response_v4_stream, parse_quiz_turn
from src.vectorstore.playbook import Passage

SPEECH_TAG = re.compile(r"<speech>(.*?)</speech>", re.DOTALL | re.IGNORECASE)
ZERO_SCORE_PLACEHOLDER = re.compile(
    r"^(Score:\s*(?:0\s*%|zero percent)\.?\s+)"
    r"(?:none|n/a|no strengths?(?: (?:identified|noted))?)(?:\s*[-–—:.]\s*|$)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class GradeAssessment:
    speech: str
    feedback: QuizFeedback | None = None


class InvalidAssessment(ValueError):
    pass


def record_usage(usage, metrics):
    metrics["prompt_tokens"] = usage.prompt_tokens
    metrics["completion_tokens"] = usage.completion_tokens


async def assess_answer(question: str, document: str, answer: str, metrics: dict | None = None) -> GradeAssessment:
    on_usage = partial(record_usage, metrics=metrics) if metrics is not None else None
    async with aclosing(generate_rag_response_v4_stream(
        user_query=answer, retrieved_documents=[{"document": document}],
        active_scenario=question, model=GROQ_GRADER_MODEL, on_usage=on_usage,
    )) as tokens:
        raw = "".join([token async for token in tokens])

    metadata = parse_quiz_turn(raw)
    feedback = metadata.feedback if metadata else None
    if feedback and feedback.score == 0:
        feedback = feedback.model_copy(update={"strength": ""})
    if feedback and any(
        not field.strip() or len(field) > 360 or "<" in field or ">" in field
        for field in ([feedback.strength, feedback.next_step] if feedback.score else [feedback.next_step])
    ):
        feedback = None

    match = SPEECH_TAG.search(raw)
    speech = match[1].strip() if match else ""
    if feedback:
        # Use the same score and coaching in the spoken reply and the structured feedback.
        speech = " ".join(part for part in (
            f"Score: {feedback.score}%.", feedback.strength.strip(), feedback.next_step.strip(),
        ) if part)
    elif placeholder := ZERO_SCORE_PLACEHOLDER.match(speech):
        remaining = speech[placeholder.end():]
        speech = f"{placeholder[1]}{remaining[:1].upper()}{remaining[1:]}".strip()
    if not speech or "<" in speech or ">" in speech:
        raise InvalidAssessment("The grader did not return usable spoken feedback")
    return GradeAssessment(speech, feedback)


async def public_answer(tokens):
    """Stream the public speech while withholding the surrounding model output."""
    opening, closing = "<speech>", "</speech>"
    pending, opened, finished = "", False, False
    async for token in tokens:
        if finished:
            continue
        pending += token
        if not opened:
            _, found, pending_after_tag = pending.partition(opening)
            if not found:
                pending = pending[-(len(opening) - 1):]
                continue
            opened = True
            pending = pending_after_tag
        text, end, _ = pending.partition(closing)
        if end:
            if "<" in text or ">" in text:
                raise ValueError("Unexpected markup in the public answer")
            if text:
                yield text
            finished = True
            continue
        # Retain only a suffix that could begin the closing tag.
        hold = max((size for size in range(1, len(closing)) if pending.endswith(closing[:size])), default=0)
        ready, pending = (pending[:-hold], pending[-hold:]) if hold else (pending, "")
        if ready:
            if "<" in ready or ">" in ready:
                raise ValueError("Unexpected markup in the public answer")
            yield ready
    if not finished:
        raise ValueError("The tutor did not finish its public answer")


async def stream_coaching(question: str, passages: list[Passage], history: list[dict], metrics: dict | None = None):
    documents = [{"document": f"{passage.title}\n{passage.text}"} for passage in passages]
    history_text = "\n".join(
        f"{'User' if turn['role'] == 'user' else 'Avatar'}: {turn['content']}" for turn in history
    )
    on_usage = partial(record_usage, metrics=metrics) if metrics is not None else None
    async with aclosing(generate_rag_response_v4_stream(
        user_query=question, retrieved_documents=documents, chat_history=history_text, on_usage=on_usage,
    )) as tokens:
        async with aclosing(public_answer(tokens)) as public:
            async for text in public:
                yield text
