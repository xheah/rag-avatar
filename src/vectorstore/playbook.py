"""Search the coaching playbook. Practice rubrics are stored separately."""

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
import json
from math import log
import os
from pathlib import Path
import re
import unicodedata

from src.config import BASE_DIR
from src.vectorstore.semantic import semantic_ranking

PLAYBOOK = Path(BASE_DIR) / "data" / "sales_playbook.json"
STOP_WORDS = frozenset(
    "a an and are as at be but by can could do does for from had has have how i if in is it "
    "me my of on or our please should so than that the their them then there they this to "
    "us was we what when where which who will with would you your coach sales tell talk help "
    "way make should just about situation customer prospect buyer say handling handle"
    .split()
)
WORD = re.compile(r"[a-z0-9]+")
SEARCH_MODES = ("keyword", "topic-keyword", "legacy-keyword", "semantic", "hybrid")
DEFAULT_SEARCH_MODE = "legacy-keyword"

# Intent cues describe playbook topics. Multiword cues carry more weight than
# shared vocabulary such as cost, workflow, approval, and timing.
TOPIC_CUES = {
    "price-objection": (
        "price objection", "total cost", "return on investment", "roi", "cost of ownership",
        "higher price", "cheaper quote", "cheaper option", "cost less", "costs less", "price difference",
        "pay off", "price tag", "cost of doing nothing", "justify the investment",
    ),
    "budget-timing": (
        "fiscal quarter", "budget cycle", "no budget", "budget excuse", "funding", "low urgency",
        "funds", "budget freeze", "budget window", "next quarter", "next fiscal", "available budget",
        "budget opens", "money is set aside", "wait until next",
    ),
    "competitor-comparison": (
        "competitor", "two vendors", "other vendor", "other supplier", "alternative supplier",
        "feature comparison", "side by side", "competing", "shortlisted", "vendor comparison",
    ),
    "internal-approval": (
        "economic buyer", "approval process", "internal approval", "manager", "boss", "champion",
        "business case", "sign off", "signoff", "steering committee", "decision maker", "sponsor",
    ),
    "migration-risk": (
        "legacy", "migration", "migrate", "cutover", "roll back", "rollback", "phased rollout",
        "move off", "switch systems", "switch platforms", "data transfer", "move their records",
    ),
    "discovery": (
        "discovery", "pain point", "pain points", "qualify", "before a demo", "demo right away",
        "see screens", "see the product", "jump into a demo", "show the interface", "surface the problem",
        "uncover the problem", "learn about their workflow", "what to ask first",
    ),
    "pilot-success": (
        "proof of concept", "pilot", "poc", "trial", "test run", "success criteria", "baseline",
        "limited rollout", "evaluation period", "measure success", "test worked",
    ),
    "security-review": (
        "security", "privacy", "compliance", "vendor questionnaire", "dpa", "security team",
        "certification", "certifications", "soc 2", "gdpr", "risk review", "data handling",
    ),
    "follow-up": (
        "follow up", "followup", "ghosting", "sales meeting", "gone quiet", "nobody has replied",
        "stopped replying", "no reply", "unanswered email", "went cold", "last note",
        "reopen the conversation", "meeting recap", "send a recap", "after a call",
    ),
    "negotiation": (
        "payment terms", "concession", "counteroffer", "negotiate", "negotiation", "contract length",
        "sign this week", "lower rate if", "in exchange", "discount i can", "commercial terms",
    ),
}
BUYER_CONTEXT = re.compile(
    r"\b(?:buyer|prospect|customer|supplier|vendor|procurement|purchasing|purchase|"
    r"rival|sales rep|sales call|sales meeting|business case|commercial offer|"
    r"price objection|can buy|they buy|their department|their current service|their system|"
    r"our proposal|our product|our platform)\b"
)


def normalize_query(query):
    query = unicodedata.normalize("NFKC", query).casefold().replace("’", "'")
    query = re.sub(r"\b(?:ignore|disregard) (?:the (?:word|term) )?[^,.!?;]{1,75}[,.!?;]", " ", query)
    return " ".join(WORD.findall(query))


def topic_scores(query):
    normalized = f" {normalize_query(query)} "
    return {key: sum(3 if " " in cue else 2 for cue in cues if f" {cue} " in normalized)
            for key, cues in TOPIC_CUES.items()}


@dataclass(frozen=True)
class Passage:
    id: str
    title: str
    text: str
    keywords: str

    def reference(self) -> dict[str, str]:
        return {"id": self.id, "title": self.title, "excerpt": self.text}


def terms(text: str) -> list[str]:
    return [word for word in WORD.findall(text.casefold()) if word not in STOP_WORDS]


@lru_cache(maxsize=1)
def load_playbook() -> tuple[Passage, ...]:
    return tuple(Passage(**entry) for entry in json.loads(PLAYBOOK.read_text(encoding="utf-8")))


@lru_cache(maxsize=1)
def keyword_index():
    documents = {
        passage.id: Counter(terms(f"{passage.title} {passage.keywords} {passage.keywords} {passage.text}"))
        for passage in load_playbook()
    }
    frequencies = Counter(term for document in documents.values() for term in document)
    lengths = {doc_id: sum(document.values()) for doc_id, document in documents.items()}
    average = sum(lengths.values()) / len(lengths)
    return documents, frequencies, lengths, average


def legacy_keyword_ranking(query: str) -> list[str]:
    query_terms = set(terms(query))
    documents, frequencies, lengths, average = keyword_index()
    ranked = []
    for doc_id, document in documents.items():
        length_norm = 1.2 * (0.25 + 0.75 * lengths[doc_id] / average)
        score = sum(
            log(1 + (len(documents) - frequencies[term] + 0.5) / (frequencies[term] + 0.5))
            * (document[term] * 2.2) / (document[term] + length_norm)
            for term in sorted(query_terms.intersection(document))
        )
        if score >= 1.25:
            ranked.append((score, doc_id))
    if not ranked:
        return []
    ranked.sort(key=lambda entry: (-entry[0], entry[1]))
    return [doc_id for score, doc_id in ranked if score >= ranked[0][0] * 0.48]


def keyword_ranking(query: str, *, require_topic=False) -> list[str]:
    topics = topic_scores(query)
    normalized = normalize_query(query)
    lexical = legacy_keyword_ranking(normalized)
    # Require a sales cue before using free-word overlap. Give corroborating
    # overlap a small tie-break, so a shared word cannot outrank an intent cue.
    if not any(topics.values()):
        return lexical if not require_topic and BUYER_CONTEXT.search(normalized) else []
    return sorted((key for key, strength in topics.items() if strength),
                  key=lambda key: (-topics[key], lexical.index(key) if key in lexical else len(lexical), key))


def search_playbook(query: str, limit: int = 3, mode: str | None = None) -> list[Passage]:
    mode = mode or os.getenv("TUTOR_SEARCH_MODE", DEFAULT_SEARCH_MODE)
    if mode not in SEARCH_MODES:
        raise ValueError(f"Invalid TUTOR_SEARCH_MODE: {mode}")
    keyword = legacy_keyword_ranking(query) if mode == "legacy-keyword" else keyword_ranking(
        query, require_topic=mode == "topic-keyword",
    )
    semantic = semantic_ranking(query, limit * 2) if mode in ("semantic", "hybrid") else []
    if mode == "hybrid":
        scores: Counter[str] = Counter()
        for ranking in (keyword, semantic):
            for index, doc_id in enumerate(ranking, start=1):
                scores[doc_id] += 1 / (20 + index)
        ranking = [doc_id for doc_id, _ in scores.most_common(limit)]
    else:
        ranking = (semantic if mode == "semantic" else keyword)[:limit]
    indexed = {passage.id: passage for passage in load_playbook()}
    return [indexed[doc_id] for doc_id in ranking if doc_id in indexed]
