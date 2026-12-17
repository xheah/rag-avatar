"""Decide when a playbook answer is useful and which exact text can be cited."""

import re

from src.vectorstore.playbook import BUYER_CONTEXT, normalize_query, topic_scores

FACT = re.compile(
    r"\b(?:do we|are we|can we guarantee|does our|does your|is our|is your|are our|have we|"
    r"what(?: is| are| s) (?:(?:the|our|your|my) )?(?:exact |actual |current )?"
    r"(?:uptime|sla|price|rate|certification|retention period|data residency)|"
    r"what exact|how much (?:do we|does your|does our))\b"
)
PRODUCT_DETAIL = re.compile(
    r"\b(?:guarant\w*|certif\w*|soc 2|gdpr|contract|signed|sla|uptime|retention|"
    r"data residency|host\w*|encrypt\w*|price|pricing|cost|feature|support|compliance|integrat\w*)\b"
)
VAGUE = re.compile(
    r"\b(?:need(?:s|ed)? more time|think (?:about it|it over)|not ready|"
    r"said no|stalling|hesitat\w*|gave me pushback|need(?:s)? to wait|"
    r"(?:asked|wanted) (?:me|us) to wait)\b"
)
MIXED = re.compile(r"\s+(?:and|also|but)\s+(?=(?:do we|are we|does our|is our|what exact|how much)\b)", re.I)
PREMISE = re.compile(
    r"\b(?:since|given that|because|now that|assuming) (?:we|our product|our platform)\b"
    r".{0,100}\b(?:guarantee|certified|compliant|supports|is encrypted|has native)\b"
)
VERIFY = "I don’t have that product or contract detail in the playbook. Confirm it with the team responsible before promising it."
CLARIFY = "What’s holding the buyer back: budget, internal approval, timing, or something else?"
UNSUPPORTED = "I couldn’t find a relevant example in the sales playbook. Tell me a little more about the sales situation, or try a practice scenario."
SALES_CONTEXT = re.compile(
    r"\b(?:cfo|product demo|the demo|their (?:old|existing) platform|production like|"
    r"sales pitch|sales objection|sales cycle|account executive)\b"
)


def has_sales_context(query):
    normalized = normalize_query(query)
    return bool(BUYER_CONTEXT.search(normalized) or SALES_CONTEXT.search(normalized) or any(topic_scores(query).values()))


def question_scope(query):
    coaching, *facts = MIXED.split(query, maxsplit=1)
    if facts and PRODUCT_DETAIL.search(normalize_query(facts[0])) and any(topic_scores(coaching).values()):
        return "partial", coaching
    normalized = normalize_query(query)
    if (FACT.search(normalized) and PRODUCT_DETAIL.search(normalized)) or PREMISE.search(normalized):
        return "product_detail", query
    if VAGUE.search(normalized) and not any(topic_scores(query).values()):
        return "clarify", query
    return "search", query


def supporting_sources(answer, passages):
    # Verify the exact complete sentence a source is shown for. Paraphrases
    # remain readable, but the UI makes no attribution for them.
    normalized = " ".join(answer.casefold().replace("’", "'").split())
    quoted_sentences = {
        (curly or straight).strip().rstrip(".,!?")
        for curly, straight in re.findall(r'“([^“”]+)”|"([^"]+)"', normalized)
    }
    sentence_start = r'(?:^|[.!?]\s+|[“"])'
    sources = []
    for passage in passages:
        for sentence in re.split(r"(?<=[.!?])\s+", passage.text):
            quote = " ".join(sentence.casefold().replace("’", "'").split())
            if len(quote.split()) < 6:
                continue
            if quote.rstrip(".!?") in quoted_sentences or re.search(sentence_start + re.escape(quote), normalized):
                sources.append({**passage.reference(), "excerpt": sentence})
                break
    return sources
