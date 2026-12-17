"""Build a human-review worksheet from captured synthetic coaching."""

import argparse
import json
from pathlib import Path
from random import Random

from src.config import BASE_DIR
from src.tutor import scenarios
from src.vectorstore.playbook import search_playbook

RUBRIC = {
    "factual_accuracy": "Descriptions of the buyer and learner match the transcript.",
    "evidence_relevance": "Quoted evidence supports the behaviour or error it is linked to.",
    "specificity": "The feedback identifies the concrete behaviour or omission.",
    "actionability": "The next action is feasible and addresses the diagnosed issue.",
    "non_redundancy": "The advice adds to what the learner already demonstrated.",
    "appropriate_to_performance": "Feedback credits real strengths and scales corrections to the actual gap.",
    "playbook_grounding": "The recommendation follows applicable guidance and any cited passage supports it.",
    "verified_capabilities": "The advice avoids asserting unverified capabilities, references or commitments.",
}
FEEDBACK_FIELDS = ("strength", "primary_weakness", "retry_instruction", "coaching_text", "source_id", "critical_errors", "criteria")


def worksheet(fixtures, reports):
    catalog = scenarios()
    by_id = {row["id"]: row for row in fixtures}
    entries = []
    for report_index, report in enumerate(reports, 1):
        for case in report["case_results"]:
            fixture = by_id.get(case["case"])
            if fixture is None or case["scenario_id"] != fixture["scenario_id"]:
                continue
            for repeat, feedback in enumerate(case.get("feedback_runs", []), 1):
                if feedback and "error" not in feedback:
                    entries.append((report_index, repeat, fixture, feedback))
    Random(19).shuffle(entries)
    completed = {fixture["id"] for _, _, fixture, _ in entries}
    review_rows, key = [], {}
    for index, (report_index, repeat, fixture, feedback) in enumerate(entries, 1):
        review_id = f"C{index:03}"
        scenario = catalog[fixture["scenario_id"]]
        answer = fixture["rep_answer_query"]
        review = {name: feedback[name] for name in FEEDBACK_FIELDS if name in feedback}
        review["criteria"] = [{name: item[name] for name in ("id", "evidence", "reason")}
                              for item in review.get("criteria", [])]
        review_rows.append({
            "review_id": review_id, "scenario": scenario.question, "learner_reply": answer, "feedback": review,
            "playbook": [p.reference() for p in search_playbook(scenario.question, limit=2, mode="legacy-keyword")],
            "ratings": dict.fromkeys(RUBRIC), "notes": "",
        })
        evidence = [item["evidence"] for item in (*review["criteria"], *review.get("critical_errors", []))]
        key[review_id] = {
            "report": report_index, "case": fixture["id"], "repeat": repeat,
            "review_focus": fixture["review_focus"], "verified_assessment": feedback.get("verified"),
            "excerpt_absent_from_fixture": any(quote and quote not in answer for quote in evidence),
        }
    return {
        "scale": "0 = material problem, 1 = partial, 2 = meets the criterion. Leave null when it does not apply.",
        "rubric": RUBRIC, "ratings": review_rows,
    }, {"key": key, "fixtures_without_feedback": sorted(set(by_id) - completed)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="A new private output directory")
    parser.add_argument("reports", nargs="+", type=Path)
    parser.add_argument("--dataset", type=Path, default=Path(BASE_DIR) / "data/coaching_quality_eval.json")
    args = parser.parse_args()
    fixtures = json.loads(args.dataset.read_text(encoding="utf-8"))
    reports = [json.loads(path.read_text(encoding="utf-8")) for path in args.reports]
    review, key = worksheet(fixtures, reports)
    args.output.mkdir(mode=0o700)
    for name, content in (("worksheet", review), ("key", key)):
        (args.output / f"{name}.json").write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
