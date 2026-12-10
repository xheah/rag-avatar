"""MiniLM sentence similarity for the playbook over a line-delimited pipe."""

import json
import os
from pathlib import Path
import sys


def main():
    import torch
    from transformers import AutoModel, AutoTokenizer

    torch.set_num_threads(int(os.getenv("TUTOR_SEMANTIC_THREADS", "1")))
    model_path = Path(sys.argv[1])
    tokenizer = AutoTokenizer.from_pretrained(model_path, local_files_only=True)
    model = AutoModel.from_pretrained(model_path, local_files_only=True, use_safetensors=True).eval()
    playbook = Path(__file__).resolve().parents[2] / "data" / "sales_playbook.json"
    passages = json.loads(playbook.read_text(encoding="utf-8"))

    @torch.inference_mode()
    def encode(texts):
        batch = tokenizer(texts, max_length=256, truncation=True, padding=True, return_tensors="pt")
        tokens = model(**batch).last_hidden_state
        mask = batch.attention_mask.unsqueeze(-1)
        pooled = (tokens * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
        return torch.nn.functional.normalize(pooled)

    vectors = encode([f"{p['title']}. {p['keywords']}. {p['text']}" for p in passages])
    for line in sys.stdin:
        query, limit = json.loads(line)
        similarities = (vectors @ encode([query])[0]).tolist()
        ranked = sorted(range(len(passages)), key=lambda index: (-similarities[index], passages[index]["id"]))
        print(json.dumps([passages[index]["id"] for index in ranked[:limit] if similarities[index] >= .45]), flush=True)


if __name__ == "__main__":
    main()
