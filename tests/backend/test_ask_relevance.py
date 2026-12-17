import pytest

from src.tutor import tutor_events


async def test_mandarin_coaching_uses_playbook_and_separates_product_facts(monkeypatch):
    async def coach(question, passages, history, metrics, *, language):
        assert language == "zh"
        assert question == "客户说我们报价太贵，我应该怎么回应？"
        assert passages[0].id == "price-objection"
        yield "先了解客户比较的是哪些成本，再讨论他们希望获得的回报。"

    monkeypatch.setattr("src.tutor.stream_coaching", coach)
    question = "客户说我们报价太贵，我应该怎么回应？另外我们产品的 SLA 是多少？"
    events = [event async for event in tutor_events(question, "ask", None, [], {}, "zh")]
    answer = "".join(event["content"] for event in events if event["type"] == "chunk")
    assert "请先向相关负责人确认" in answer and "先了解客户" in answer
from src.vectorstore import semantic
from src.vectorstore.playbook import search_playbook
from src.vectorstore.relevance import supporting_sources


@pytest.mark.parametrize(("question", "scope", "phrase"), [
    ("The buyer needs more time. What now?", "clarify", "What’s holding the buyer back"),
    ("Does our platform support this integration?", "product_detail", "Confirm it with the team"),
    ("Since we are certified, should I promise we meet every requirement?", "product_detail", "Confirm it with the team"),
    ("How do I repair a bicycle tire?", "unsupported", "couldn’t find a relevant example"),
])
async def test_local_answers_do_not_request_model(monkeypatch, question, scope, phrase):
    async def unexpected(*args, **kwargs):
        raise AssertionError("An out-of-scope question called the model")
        yield ""

    monkeypatch.setattr("src.tutor.stream_coaching", unexpected)
    metrics = {}
    events = [event async for event in tutor_events(question, "ask", None, [], metrics)]
    assert phrase in events[0]["content"]
    assert metrics["answer_scope"] == scope
    assert "sources" not in events[1]["content"]


async def test_partial_answer_excludes_product_fact_from_model_request(monkeypatch):
    sentence = "Ask the buyer for the requirements, reviewer, and due date."

    async def coach(question, passages, history, metrics, *, language):
        assert "encrypt" not in question
        assert passages[0].id == "security-review"
        yield sentence

    monkeypatch.setattr("src.tutor.stream_coaching", coach)
    query = "How should I run a security review, and does our platform encrypt exported records?"
    events = [event async for event in tutor_events(query, "ask", None, [], {})]
    assert "Confirm it with the team" in events[0]["content"]
    assert events[2]["content"]["sources"][0]["excerpt"] == sentence


def test_citations_exclude_candidates_without_a_matching_sentence():
    candidates = search_playbook("How do I negotiate payment terms and plan a migration cutover?")
    sentence = "Clarify which term is blocking the decision and why."
    assert len(candidates) > 1
    assert [item["id"] for item in supporting_sources(sentence, candidates)] == ["negotiation"]
    assert supporting_sources("I'd promise their target dates today.", candidates) == []


def test_citations_accept_complete_quoted_sentences_with_changed_end_punctuation():
    candidates = search_playbook("How should I respond to a price objection?")
    sentence = "Ask what the prospect is comparing and which result would justify the investment."
    spoken = f'Follow the playbook: “{sentence[:-1]},” then link your solution to the result.'
    assert [item["excerpt"] for item in supporting_sources(spoken, candidates)] == [sentence]
    assert supporting_sources('“Ask what the prospect is comparing” before you proceed.', candidates) == []
    assert supporting_sources(f'“{sentence[:-1]} in every sale.”', candidates) == []


async def test_semantic_native_process_exit_leaves_keyword_ask_available(monkeypatch):
    monkeypatch.setenv("TUTOR_SEARCH_MODE", "semantic")
    monkeypatch.setenv("TUTOR_SEMANTIC_PYTHON", "/usr/bin/false")
    monkeypatch.setattr(semantic, "_worker", None)
    monkeypatch.setattr(semantic, "_failure", None)

    async def coach(question, passages, history, metrics, *, language):
        assert passages[0].id == "migration-risk"
        yield "Start with the critical workflow."

    monkeypatch.setattr("src.tutor.stream_coaching", coach)
    metrics = {}
    events = [event async for event in tutor_events("How do I plan a migration cutover?", "ask", None, [], metrics)]
    assert metrics["retrieval_fallback"] is True
    assert events[0]["content"] == "Start with the critical workflow."


async def test_partial_answer_without_a_retrieval_match_mentions_both_limits(monkeypatch):
    monkeypatch.setattr("src.tutor.search_playbook", lambda *_args, **_kwargs: [])
    query = "How should I run a security review, and does our platform encrypt exported records?"
    events = [event async for event in tutor_events(query, "ask", None, [], {})]
    answer = "".join(event["content"] for event in events if event["type"] == "chunk")
    assert "Confirm it with the team" in answer
    assert "couldn’t find a relevant example" in answer


@pytest.mark.parametrize("question", [
    "Can you check the departure platform for the 6 pm train?",
    "Which supermarket has the cheapest price for rice tonight?",
])
async def test_general_word_overlap_does_not_trigger_model_coaching(monkeypatch, question):
    async def unexpected(*_args, **_kwargs):
        pytest.fail("Off-topic lexical overlap must not call the coaching model")
        yield ""

    monkeypatch.setattr("src.tutor.stream_coaching", unexpected)
    events = [event async for event in tutor_events(question, "ask", None, [], {})]
    assert "couldn’t find a relevant example" in events[0]["content"]
