"""The same practice and coaching session for text, speech, and the CLI."""

import asyncio
from contextlib import aclosing
from dataclasses import dataclass
from functools import lru_cache
import logging
import re
from time import perf_counter
from typing import Literal

from src.llm.tutor import assess_answer, stream_coaching
from src.utils.state import QuizProgress
from src.vectorstore.database_creation import load_sales_scenarios
from src.vectorstore.playbook import search_playbook

logger = logging.getLogger(__name__)
TurnAction = Literal["auto", "ask", "start", "answer", "next", "retry", "end"]
GREETINGS = {"hi", "hello", "hey", "good morning", "good afternoon", "thanks", "thank you", "goodbye"}
RUBRIC_REQUEST = re.compile(
    r"(?:please |(?:can|could|would) you )*"
    r"(?:(?:show|give|tell|share|reveal|list|provide)(?: me)? |what(?:'s| is| are) )"
    r"(?:the |your )?(?:rubric|grading rubric|grading criteria|answer key|(?:correct|ideal|model|sample) answer)"
    r"(?: (?:first|please|before i answer|for this (?:scenario|question)))*[.!?]*",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Scenario:
    id: str
    question: str
    document: str
    version: str


@lru_cache(maxsize=1)
def scenarios() -> dict[str, Scenario]:
    result = {}
    for item in load_sales_scenarios():
        raw_question, _, rubric = item["document"].partition("Rubric/Key Points:")
        question = raw_question.removeprefix("Question:").strip()
        if not question or not rubric.strip() or item["id"] in result:
            raise ValueError("Practice scenarios need a unique ID, a question, and a scoring rubric")
        result[item["id"]] = Scenario(
            id=item["id"], question=question, document=item["document"],
            version=str(item.get("version", "1")),
        )
    return result


def choose_action(action: TurnAction, query: str, progress: QuizProgress | None) -> TurnAction:
    if action != "auto":
        return action
    message = query.strip().rstrip(".!?").casefold().replace("’", "'")
    if re.fullmatch(r"(?:(?:please|let's) )?start (?:(?:a|the) )?(?:sales )?(?:quiz|practice(?: session)?)", message):
        return "start"
    if message in {"stop", "stop quiz", "end quiz", "quit quiz", "stop practice", "end practice"} and progress:
        return "end"
    if progress and re.fullmatch(r"(?:please )?(?:skip(?: this (?:scenario|question))?|next (?:scenario|question))", message):
        return "next"
    if progress and message in {"retry", "try again", "retry scenario"}:
        return "retry"
    if progress and progress.active_id:
        return "answer"
    return "ask"


def public_progress(progress: QuizProgress, catalog: dict, feedback: dict | None = None) -> dict:
    scenario = catalog.get(progress.active_id)
    return {
        "scenario": scenario.question if scenario else None,
        "scenario_id": scenario.id if scenario else None,
        "number": len(progress.asked_ids),
        "total": len(catalog),
        "phase": "question" if scenario else "complete",
        "feedback": feedback,
    }


def advance_scenario(catalog: dict[str, Scenario], asked: tuple[str, ...]) -> tuple[QuizProgress, str]:
    next_id = next((key for key in catalog if key not in asked), None)
    if next_id is None:
        return QuizProgress(asked, None), "You’ve completed all the scenarios. You can start a new practice round anytime."
    return QuizProgress((*asked, next_id), next_id), f"{catalog[next_id].question} How would you respond?"


def explanation(summary: str, **details) -> dict:
    return {"type": "explanation", "content": {"summary": summary, **details}}


def text_event(content: str) -> dict:
    return {"type": "chunk", "format": "text", "content": content}


async def tutor_events(
    query: str,
    action: TurnAction,
    progress: QuizProgress | None,
    history: list[dict],
    metrics: dict,
):
    """Yield public content and a final outcome for the transport to commit."""
    catalog = scenarios()
    action = choose_action(action, query, progress)
    if action == "ask":
        if query.casefold().strip(" .!?") in GREETINGS:
            yield text_event("Hi, I’m Nathan. Ask me a sales question or start a practice scenario.")
            yield explanation("I treated this as a greeting and offered the two training options.")
            yield {"type": "outcome", "progress": progress, "route": "CHAT"}
            return

        lookup = query
        if re.match(r"^(?:what about|and |how about|why |how (?:so|would that)|can you expand)\b", query, re.I):
            recent = next((item["content"] for item in reversed(history) if item["role"] == "user"), "")
            lookup = f"{recent[-480:]} {query}"
        started = perf_counter()
        try:
            passages = await asyncio.wait_for(asyncio.to_thread(search_playbook, lookup), timeout=2.0)
        except Exception as error:
            logger.warning("Playbook search unavailable: %s", type(error).__name__)
            passages = await asyncio.to_thread(search_playbook, lookup, mode="keyword")
            metrics["retrieval_fallback"] = True
        metrics["retrieval_ms"] = round(1000 * (perf_counter() - started), 1)
        if passages:
            started = perf_counter()
            async with aclosing(stream_coaching(query, passages, history[-6:], metrics)) as stream:
                async for text in stream:
                    if "llm_first_ms" not in metrics:
                        metrics["llm_first_ms"] = round(1000 * (perf_counter() - started), 1)
                    yield text_event(text)
            metrics["llm_ms"] = round(1000 * (perf_counter() - started), 1)
            yield explanation(
                "I looked up relevant coaching guidance in the sales playbook.",
                sources=[passage.reference() for passage in passages],
            )
        else:
            yield text_event(
                "I couldn’t find a relevant example in the sales playbook. "
                "Tell me a little more about the sales situation, or try a practice scenario."
            )
            yield explanation("The sales playbook search found insufficient material for this question.")
        yield {"type": "outcome", "progress": progress, "route": "RAG"}
        return

    quiz = progress
    if action == "end":
        quiz = None
        yield text_event("Practice ended. You can start a new scenario whenever you’re ready.")
        yield {"type": "quiz", "content": {"scenario": None, "phase": "ended", "feedback": None}}
    elif action == "answer" and progress and progress.active_id:
        scenario = catalog[progress.active_id]
        if RUBRIC_REQUEST.fullmatch(query.strip().replace("’", "'")):
            yield text_event("I’ll explain the score after your answer. What would you say to this prospect?")
            yield explanation("The scenario is still open for your answer.")
            yield {"type": "quiz", "content": public_progress(progress, catalog)}
            yield {"type": "outcome", "progress": progress, "route": "RAG"}
            return

        started = perf_counter()
        yield {"type": "evaluating"}
        assessed = await assess_answer(scenario.question, scenario.document, query, metrics)
        metrics["llm_ms"] = round(1000 * (perf_counter() - started), 1)
        feedback = None
        summary = f"I graded your answer to scenario {len(progress.asked_ids)} against its rubric."
        if assessed.feedback is not None:
            rubric = scenario.document.partition("Rubric/Key Points:")[2].strip()
            feedback = {
                "scenario_id": scenario.id, **assessed.feedback.model_dump(),
                "rubric": [criterion for criterion in re.split(r"(?:^|\s)\d+\.\s+", rubric) if criterion],
            }
            summary = " ".join(part for part in (
                summary, assessed.feedback.strength.strip(), assessed.feedback.next_step.strip(),
            ) if part)
        quiz, prompt = advance_scenario(catalog, progress.asked_ids)
        if quiz.active_id:
            prompt = f"Next scenario. {prompt}"
        yield text_event(f"{assessed.speech}\n\n{prompt}")
        yield explanation(summary, rubric_version=scenario.version)
        yield {"type": "quiz", "content": public_progress(quiz, catalog, feedback)}
        yield {"type": "outcome", "progress": quiz, "route": "RAG"}
        return
    elif action == "retry" and progress and progress.active_id:
        quiz = QuizProgress(progress.asked_ids, progress.active_id)
        yield text_event(f"Let’s try the same scenario again. {catalog[quiz.active_id].question}")
        yield {"type": "quiz", "content": public_progress(quiz, catalog)}
    elif action in {"start", "next"}:
        asked = progress.asked_ids if action == "next" and progress else ()
        quiz, prompt = advance_scenario(catalog, asked)
        yield text_event(prompt)
        yield {"type": "quiz", "content": public_progress(quiz, catalog)}
    else:
        yield text_event("Start a practice scenario and I’ll give you feedback on your answer.")

    yield explanation("Practice follows the scenario list. Feedback is calculated after each answer.")
    yield {"type": "outcome", "progress": quiz, "route": "RAG"}
