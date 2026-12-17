"""The same practice and coaching session for text, speech, and the CLI."""

import asyncio
from contextlib import aclosing
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timezone
from functools import lru_cache
import logging
import os
import re
from time import perf_counter
from typing import Literal
from uuid import uuid4

from src import mandarin
from src.config import GROQ_GRADER_MODEL
from src.presentation import Language
from src.rubric import ANCHORS, GRADING_PROMPT_VERSION, LABELS, assessment_score, compare_attempts, configured_weights
from src.llm.tutor import assess_answer, stream_coaching
from src.utils.state import QuizProgress
from src.vectorstore.database_creation import load_sales_scenarios
from src.vectorstore.playbook import DEFAULT_SEARCH_MODE, search_playbook
from src.vectorstore.relevance import CLARIFY, UNSUPPORTED, VERIFY, has_sales_context, question_scope, supporting_sources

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


def practice_plan(catalog):
    order = tuple(os.getenv("TUTOR_PRACTICE_SCENARIOS", "").split()) or tuple(catalog)
    ordinary = tuple(os.getenv("TUTOR_ORDINARY_FEEDBACK_SCENARIOS", "").split())
    if len(set(order)) != len(order) or set(order) - catalog.keys() or set(ordinary) - set(order):
        raise ValueError("Supply unique practice scenario IDs and ordinary feedback IDs from that plan")
    return order, ordinary


def choose_action(action: TurnAction, query: str, progress: QuizProgress | None) -> TurnAction:
    if action != "auto":
        return action
    message = query.strip().rstrip(".!?。！？").casefold().replace("’", "'")
    if (command := mandarin.COMMANDS.get(message)) and (command == "start" or progress):
        return command
    if re.fullmatch(r"(?:(?:please|let's) )?start (?:(?:a|the) )?(?:sales )?(?:quiz|practice(?: session)?)", message):
        return "start"
    if message in {"stop", "stop quiz", "end quiz", "quit quiz", "stop practice", "end practice"} and progress:
        return "end"
    if progress and (message == "continue" or re.fullmatch(r"(?:please )?(?:skip(?: this (?:scenario|question))?|next (?:scenario|question))", message)):
        return "next"
    if progress and message in {"retry", "try again", "retry scenario"}:
        return "retry"
    if progress and progress.active_id:
        return "answer"
    return "ask"


def practice_state_key(progress):
    if progress:
        return f"{progress.round_id}:{progress.active_id}:{progress.phase}:{progress.attempt_number}"
    return None


def public_feedback(feedback):
    if feedback.get("coaching_condition") != "ordinary":
        return feedback
    return {key: feedback[key] for key in ("score", "strength", "coaching_condition")}


def scenario_question(scenario: dict, language: Language) -> str:
    if language == "zh" and scenario.get("version", "1") == "1":
        return mandarin.QUESTIONS.get(scenario["id"], scenario["question"])
    return scenario["question"]


def practice_prompt(scenario: dict, language: Language) -> str:
    question = scenario_question(scenario, language)
    return f"{question}你会怎么回答？" if language == "zh" else f"{question} How would you respond?"


def public_progress(progress: QuizProgress, catalog: dict, language: Language = "en") -> dict:
    last = progress.last_attempt if progress.phase == "feedback" else None
    return {
        "scenario": scenario_question(progress.scenario, language) if progress.scenario else None,
        "scenario_id": progress.active_id,
        "round_id": progress.round_id,
        "state_key": practice_state_key(progress),
        "number": len(progress.asked_ids),
        "total": len(progress.scenario_ids or catalog),
        "attempt_number": progress.attempt_number if progress.active_id else None,
        "phase": progress.phase,
        "completed_count": len(progress.completed_ids),
        "skipped_count": len(progress.skipped_ids),
        "feedback": public_feedback(last["feedback"]) if last else None,
        "attempt_id": last["id"] if last else None,
    }


def advance_scenario(catalog: dict[str, Scenario], progress: QuizProgress, language: Language = "en") -> tuple[QuizProgress, str]:
    next_id = next((key for key in progress.scenario_ids or catalog if key not in progress.asked_ids), None)
    if next_id is None:
        return replace(progress, active_id=None, scenario=None, phase="complete", last_attempt=None), (
            "这轮练习结束了。你可以在总结里回顾自己的回答。"
            if language == "zh" else "You’ve reached the end of the practice round. You can review your attempts in the summary."
        )
    scenario = catalog[next_id]
    return replace(
        progress, asked_ids=(*progress.asked_ids, next_id), active_id=next_id,
        scenario=asdict(scenario), phase="question", attempt_number=1, last_attempt=None,
    ), practice_prompt(asdict(scenario), language)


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
    language: Language = "en",
):
    """Yield public content and a final outcome for the transport to commit."""
    catalog = scenarios()
    zh = language == "zh"
    action = choose_action(action, query, progress)
    if action == "ask":
        if query.casefold().strip(" .!?。！？") in GREETINGS | mandarin.GREETINGS:
            yield text_event("你好，我是 Nathan。你可以问我销售问题，也可以开始练习。"
                             if zh else "Hi, I’m Nathan. Ask me a sales question or start a practice scenario.")
            yield explanation("这是问候语。你可以提问或开始练习。"
                              if zh else "I treated this as a greeting and offered the two training options.")
            yield {"type": "outcome", "progress": progress, "route": "CHAT"}
            return

        scope, lookup = mandarin.question_scope(query) if zh else question_scope(query)
        if zh and scope == "search":
            # English and mixed-language questions still go through product-claim checks.
            scope, lookup = question_scope(lookup)
        verify = mandarin.VERIFY if zh else VERIFY
        metrics["answer_scope"] = scope
        if scope in {"clarify", "product_detail"}:
            clarify = mandarin.CLARIFY if zh else CLARIFY
            yield text_event(clarify if scope == "clarify" else verify)
            if scope == "clarify":
                yield explanation("需要了解更多客户背景。" if zh else "I need more buyer context.")
            else:
                yield explanation("销售手册提供指导。具体产品或合同信息需要另行核实。"
                                  if zh else "The playbook gives guidance, while account-specific facts require verification.")
            yield {"type": "outcome", "progress": progress, "route": "RAG"}
            return
        if scope == "search" and re.match(
            r"^(?:(?:what about|and |how about|why |how (?:so|would that)|can you expand)\b|那如果|那要是|那怎么|那为什么|能详细说说)",
            query, re.I,
        ):
            recent = next((item["content"] for item in reversed(history) if item["role"] == "user"), "")
            lookup = f"{recent[-480:]} {lookup}"
        search_query = f"{lookup} {mandarin.lookup_terms(lookup)}" if zh else lookup
        started = perf_counter()
        passages = []
        if has_sales_context(search_query):
            try:
                passages = await asyncio.wait_for(asyncio.to_thread(search_playbook, search_query), timeout=2.0)
            except Exception as error:
                logger.warning("Playbook search unavailable: %s", type(error).__name__)
                passages = await asyncio.to_thread(search_playbook, search_query, mode=DEFAULT_SEARCH_MODE)
                metrics["retrieval_fallback"] = True
        metrics["retrieval_ms"] = round(1000 * (perf_counter() - started), 1)
        if passages:
            if scope == "search":
                metrics["answer_scope"] = "supported"
            answer = []
            if scope == "partial":
                yield text_event(f"{verify} ")
            started = perf_counter()
            async with aclosing(stream_coaching(
                lookup if scope == "partial" else query, passages, history[-6:], metrics, language=language,
            )) as stream:
                async for text in stream:
                    if "llm_first_ms" not in metrics:
                        metrics["llm_first_ms"] = round(1000 * (perf_counter() - started), 1)
                        metrics["llm_usable_ms"] = round(1000 * (perf_counter() - metrics.get("turn_started", started)), 1)
                    answer.append(text)
                    yield text_event(text)
            metrics["llm_ms"] = round(1000 * (perf_counter() - started), 1)
            sources = supporting_sources("".join(answer), passages)
            metrics["cited_passages"] = len(sources)
            summary = "The quoted guidance appears in the playbook." if sources else "Playbook passages informed this coaching reply."
            if zh:
                summary = "引用的建议来自销售手册。" if sources else "这条建议参考了销售手册。"
            yield explanation(summary, **({"sources": sources} if sources else {}))
        else:
            metrics["answer_scope"] = "unsupported"
            unsupported = mandarin.UNSUPPORTED if zh else UNSUPPORTED
            yield text_event(f"{verify} {unsupported}" if scope == "partial" else unsupported)
            yield explanation("销售手册里没有足够的资料来回答这个问题。"
                              if zh else "The sales playbook search found insufficient material for this question.")
        yield {"type": "outcome", "progress": progress, "route": "RAG"}
        return

    quiz = progress
    if action == "end" and progress:
        quiz = replace(progress, active_id=None, scenario=None, phase="ended", last_attempt=None)
        yield text_event("练习结束了。准备好后，你可以开始新的练习。"
                         if zh else "Practice ended. You can start a new scenario whenever you’re ready.")
    elif action == "answer" and progress and progress.active_id:
        if progress.phase == "feedback":
            yield text_event("说「重试」可以再练一次，说「继续」可以进入下一题。"
                             if zh else "Say retry to practise this objection again, or continue to move on.")
        elif RUBRIC_REQUEST.fullmatch(query.strip().replace("’", "'")) or mandarin.RUBRIC_REQUEST.fullmatch(query.strip()):
            yield text_event("回答后我会解释评分。你会怎么回复这位客户？"
                             if zh else "I’ll explain the score after your answer. What would you say to this prospect?")
        else:
            scenario = Scenario(**progress.scenario)
            started = perf_counter()
            yield {"type": "evaluating"}
            # Use the same playbook inputs on every attempt at this scenario.
            passages = search_playbook(scenario.question, limit=2, mode="legacy-keyword")
            assessed = await assess_answer(scenario.id, scenario.document, query, metrics, passages=passages, language=language)
            metrics["llm_ms"] = round(1000 * (perf_counter() - started), 1)
            raw_rubric = scenario.document.partition("Rubric/Key Points:")[2].strip()
            score = assessment_score(assessed, progress.weights)
            feedback = {
                **assessed.model_dump(),
                "score": score,
                "assessment_verified": getattr(assessed, "assessment_verified", True),
                "rubric": [point for point in re.split(r"(?:^|\s)\d+\.\s+", raw_rubric) if point],
                "weights": progress.weights,
                "labels": LABELS,
                "sources": [passage.reference() for passage in passages if passage.id == assessed.source_id],
            }
            previous = progress.last_attempt
            comparison_line = ""
            if (previous and previous["feedback"].get("assessment_verified")
                    and previous["feedback"]["score"] is not None and score is not None):
                comparison = compare_attempts(previous["feedback"], feedback, previous["transcript"])
                feedback["comparison"] = comparison
                improvement = next((item for item in comparison["criteria"] if item["improved"]), None)
                if improvement:
                    comparison_line = (
                        f'Your {improvement["label"].lower()} improved. '
                        f'{improvement["current"]["reason"]}'
                    )
                    if zh:
                        comparison_line = f'这次的表现有进步。{improvement["current"]["reason"]}'
            coaching = " ".join(filter(None, (
                comparison_line or assessed.strength.strip(), assessed.primary_weakness, assessed.retry_instruction,
            )))
            coaching = getattr(assessed, "coaching_text", "") or coaching
            if assessed.insufficient_evidence:
                prefix = "这次的回答信息不足，暂时无法评估。" if zh else "I didn’t hear enough to assess that response. "
                coaching = prefix + assessed.retry_instruction
            ordinary = scenario.id in progress.ordinary_feedback_ids
            if ordinary:
                if score is None:
                    coaching = "I couldn’t verify a score for that response. You can try the objection again."
                    if zh:
                        coaching = "这次没有可验证的评分。你可以再练一次。"
                else:
                    coaching = (f"这次的得分是百分之{score}。{assessed.strength}"
                                if zh else f"Your response scored {score} percent. {assessed.strength}").strip()
                feedback["coaching_condition"] = "ordinary"
            attempt = {
                "id": uuid4().hex, "round_id": progress.round_id, "scenario": progress.scenario,
                "scenario_number": len(progress.asked_ids), "attempt_number": progress.attempt_number,
                "previous_attempt_id": previous["id"] if previous else None, "transcript": query,
                "feedback": feedback, "coaching": coaching, "graded_at": datetime.now(timezone.utc).isoformat(),
                "grading_model": metrics.get("llm_model", GROQ_GRADER_MODEL), "grading_prompt_version": GRADING_PROMPT_VERSION,
                "anchors": ANCHORS,
                "coaching_condition": "ordinary" if ordinary else "targeted",
            }
            metrics["practice_attempt"] = progress.attempt_number
            quiz = replace(progress, phase="feedback", last_attempt=attempt,
                           completed_ids=tuple(dict.fromkeys((*progress.completed_ids, scenario.id))))
            yield text_event(coaching)
            yield explanation(coaching if ordinary else assessed.primary_weakness or coaching,
                              sources=[] if ordinary else feedback["sources"])
            yield {"type": "quiz", "content": public_progress(quiz, catalog, language)}
            yield {"type": "outcome", "progress": quiz, "route": "RAG", "attempt": attempt}
            return
    elif action == "retry" and progress and progress.phase == "feedback":
        quiz = replace(progress, phase="question", attempt_number=progress.attempt_number + 1)
        yield text_event(practice_prompt(quiz.scenario, language))
    elif action in {"start", "next"}:
        if action == "next" and progress and not progress.active_id:
            yield text_event("请开始一轮新的练习。" if zh else "Start a new practice round to continue.")
        else:
            if action == "start" or not progress:
                order, ordinary = practice_plan(catalog)
                quiz = QuizProgress((), None, uuid4().hex, configured_weights(), None,
                                    scenario_ids=order, ordinary_feedback_ids=ordinary)
            elif quiz.active_id not in quiz.completed_ids:
                quiz = replace(quiz, skipped_ids=(*quiz.skipped_ids, quiz.active_id))
            quiz, prompt = advance_scenario(catalog, quiz, language)
            yield text_event(prompt)
    else:
        yield text_event("开始练习，试着回应客户的异议并获得反馈。"
                         if zh else "Start practice to answer a prospect objection and get coaching.")

    if quiz:
        yield {"type": "quiz", "content": public_progress(quiz, catalog, language)}
    yield explanation("练习按场景顺序进行，每次回答后都会给出反馈。"
                      if zh else "Practice follows the scenario list. Feedback is calculated after each answer.")
    yield {"type": "outcome", "progress": quiz, "route": "RAG"}
