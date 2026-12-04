"""Search the coaching playbook. Practice rubrics are stored separately."""

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
import json
from math import log
import os
from pathlib import Path
import re
from threading import Lock

from src.config import BASE_DIR, get_db_client, get_embedding_model

PLAYBOOK = Path(BASE_DIR) / "data" / "sales_playbook.json"
STOP_WORDS = frozenset(
    "a an and are as at be but by can could do does for from had has have how i if in is it "
    "me my of on or our please should so than that the their them then there they this to "
    "us was we what when where which who will with would you your coach sales tell talk help "
    "way make should just about situation customer prospect buyer say handling handle"
    .split()
)
WORD = re.compile(r"[a-z0-9]+")
INDEX_LOCK = Lock()
SEARCH_MODES = ("keyword", "semantic", "hybrid")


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


def keyword_ranking(query: str) -> list[str]:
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


@lru_cache(maxsize=1)
def semantic_collection():
    model = get_embedding_model()
    passages = load_playbook()
    model_path = Path(os.getenv("EMBEDDING_MODEL_PATH", Path(BASE_DIR) / "models" / "finetuned-minilm-sales-tutor"))
    weights = model_path / "model.safetensors"
    if not weights.is_file():
        weights = model_path / "pytorch_model.bin"
    digest = sha256(PLAYBOOK.read_bytes())
    with weights.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    for name in ("config.json", "tokenizer.json"):
        path = model_path / name
        if path.exists():
            digest.update(path.read_bytes())
    name = f"playbook_{digest.hexdigest()[:16]}"
    collection = get_db_client().get_or_create_collection(name, configuration={"hnsw": {"space": "cosine"}})
    if collection.count() != len(passages):
        vectors = model.encode([f"{p.title}. {p.keywords}. {p.text}" for p in passages], normalize_embeddings=True)
        collection.upsert(ids=[p.id for p in passages], embeddings=vectors.tolist())
    return model, collection


def semantic_ranking(query: str, limit: int) -> list[str]:
    with INDEX_LOCK:
        model, collection = semantic_collection()
        embedding = model.encode(query, normalize_embeddings=True).tolist()
        result = collection.query(
            query_embeddings=[embedding], n_results=min(limit, len(load_playbook())), include=["distances"],
        )
    return [doc_id for doc_id, distance in zip(result["ids"][0], result["distances"][0]) if distance <= 0.55]


def search_playbook(query: str, limit: int = 3, mode: str | None = None) -> list[Passage]:
    mode = mode or os.getenv("TUTOR_SEARCH_MODE", "keyword")
    if mode not in SEARCH_MODES:
        raise ValueError(f"Invalid TUTOR_SEARCH_MODE: {mode}")
    keyword = keyword_ranking(query) if mode != "semantic" else []
    semantic = semantic_ranking(query, limit * 2) if mode != "keyword" else []
    if mode == "hybrid":
        scores: Counter[str] = Counter()
        for ranking in (keyword, semantic):
            for index, doc_id in enumerate(ranking, start=1):
                scores[doc_id] += 1 / (20 + index)
        ranking = [doc_id for doc_id, _ in scores.most_common(limit)]
    else:
        ranking = (keyword or semantic)[:limit]
    indexed = {passage.id: passage for passage in load_playbook()}
    return [indexed[doc_id] for doc_id in ranking if doc_id in indexed]
