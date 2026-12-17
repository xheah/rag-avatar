"""Prepare and analyse independent human reviews of synthetic Sales Tutor examples."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
from random import Random
from statistics import mean

from src.adaptive import assessment
from src.adaptive.scenarios import catalog
from src.config import BASE_DIR
from src.ingestion import evaluate_coaching
from src.ingestion.human_evaluation import critical_performance, quadratic_kappa, read, write
from src.rubric import ANCHORS, DEFAULT_WEIGHTS, ERROR_KINDS
from src.tutor import scenarios

ADAPTIVE_CASES = (
    "synthetic-competitor-contained-pilot", "synthetic-price-finance-call",
    "synthetic-timing-rational-deferral", "synthetic-turn-limit",
)
GRADING = {
    "guided": {"anchors": ANCHORS, "weights": DEFAULT_WEIGHTS, "critical_errors": ERROR_KINDS},
    "adaptive": {"anchors": assessment.ANCHORS, "weights": assessment.WEIGHTS},
}


def extracts(snapshot):
    for label in ("weak", "early"):
        yield label, snapshot["targeted"][label]
    for label in ADAPTIVE_CASES:
        attempts = snapshot["walkthrough_attempts"][label]
        transcript = next((row["transcript"] for row in reversed(attempts)
                           if row.get("transcript") and row["transcript"].get("termination")), None)
        if transcript is None:
            raise ValueError(f"Expected a complete synthetic conversation for {label}")
        yield label, transcript


def build(fixtures, snapshot, grade_reports, dialogue, dialogue_key):
    rng = Random(37)
    guided_cases = sorted(fixtures, key=lambda item: item["id"])
    rng.shuffle(guided_cases)
    guided = []
    private = {"guided": {}, "adaptive": {}}
    for index, case in enumerate(guided_cases, 1):
        item_id = f"G{index:02}"
        scenario = scenarios()[case["scenario_id"]]
        assessments = []
        for report in grade_reports:
            matched = next((row for row in report["case_results"]
                            if row["case"] == case["id"] and row["scenario_id"] == scenario.id), None)
            if matched:
                for entry in matched.get("feedback_runs", []):
                    if entry and entry.get("verified") and not entry["insufficient_evidence"]:
                        assessments.append({
                            "version": report["grading_prompt_version"],
                            "ratings": {criterion["id"]: criterion["level"] for criterion in entry["criteria"]},
                        })
        private["guided"][item_id] = {"fixture": case["id"], "assessments": assessments}
        guided.append({
            "id": item_id, "scenario": scenario.document, "learner_reply": case["rep_answer_query"],
            "ratings": dict.fromkeys(ANCHORS), "critical_errors": None, "evidence": {}, "notes": "",
        })
    adaptive = []
    adaptive_cases = list(extracts(snapshot))
    rng.shuffle(adaptive_cases)
    for index, (label, saved) in enumerate(adaptive_cases, 1):
        item_id = f"A{index:02}"
        scenario = next(row for row in catalog().values() if saved["scenario"] in {row.id, row.title})
        review = saved["assessment"]
        if review is None and label == "synthetic-timing-rational-deferral":
            review = snapshot["assessor_4_replays"]["deferral"]["assessment"]
        private["adaptive"][item_id] = {
            "fixture": label,
            "assessments": [] if review is None else [{
                "version": review["prompt_version"],
                "ratings": {criterion["name"]: criterion["level"] for criterion in review["criteria"]},
            }],
        }
        adaptive.append({
            "id": item_id, "role": scenario.role, "briefing": scenario.briefing, "objective": scenario.objective,
            "difficulty": saved["difficulty"], "termination": saved["termination"],
            "transcript": [{field: event[field] for field in ("ordinal", "kind", "content")}
                           for event in saved["events"] if event["kind"] in {"buyer", "learner"}],
            "ratings": dict.fromkeys(assessment.ANCHORS), "evidence": {}, "notes": "",
        })
    coaching, coaching_key = evaluate_coaching.worksheet(fixtures, grade_reports)
    private["coaching"] = {
        item_id: {**entry, "version": grade_reports[entry["report"] - 1]["grading_prompt_version"]}
        for item_id, entry in coaching_key["key"].items()
    }
    private["missing_coaching"] = coaching_key["fixtures_without_feedback"]
    private["dialogue"] = dialogue_key
    template = {
        "reviewer_id": "", "behavioural_grading": GRADING, "guided": guided, "adaptive": adaptive,
        "coaching": coaching, "dialogue": dialogue,
    }
    identity = sha256(json.dumps(template, sort_keys=True).encode()).hexdigest()[:16]
    template["study_id"] = private["study_id"] = identity
    return template, private


def ratings(package):
    groups = {
        "guided": [(row["id"], row["ratings"]) for row in package["guided"]],
        "adaptive": [(row["id"], row["ratings"]) for row in package["adaptive"]],
        "coaching": [(row["review_id"], row["ratings"]) for row in package["coaching"]["ratings"]],
        "dialogue": [(f'{row["pair_id"]}/{arm}', reply["ratings"]) for row in package["dialogue"]["pairs"]
                     for arm, reply in row["conversations"].items()],
    }
    result = {}
    for section, rows in groups.items():
        maximum = 4 if section in GRADING else 2
        seen = set()
        for item, values in rows:
            if item in seen or any(value is not None and (type(value) is not int or not 0 <= value <= maximum)
                                   for value in values.values()):
                raise ValueError(f"Duplicate item or out-of-range rating for {section} {item}")
            seen.add(item)
            result.update({(section, item, dimension): value for dimension, value in values.items()})
    return result


def analyse(template, key, submissions):
    expected = ratings(template)
    identity = template["study_id"]
    if key["study_id"] != identity:
        raise ValueError("The review key belongs to a different study.")
    reviewers, critical_ratings = {}, {}
    for package in submissions:
        alias = package["reviewer_id"].strip()
        normalized = alias.casefold()
        if not alias or normalized in reviewers or normalized == "ai" or package["study_id"] != identity:
            raise ValueError("Each file needs a distinct human reviewer alias and matching study ID.")
        values = ratings(package)
        if values.keys() != expected.keys():
            raise ValueError(f"The rating fields for {alias} do not match this study.")
        if not any(value is not None for value in values.values()):
            raise ValueError(f"{alias} has not entered any ratings.")
        reviewers[normalized] = values
        critical = {row["id"]: row["critical_errors"] for row in package["guided"]}
        for flags in critical.values():
            if flags is not None and (not isinstance(flags, list) or any(flag not in ERROR_KINDS for flag in flags)):
                raise ValueError(f"{alias} supplied an unknown critical-error label.")
        critical_ratings[normalized] = [critical[row["id"]] for row in template["guided"]]
    if len(reviewers) != 2:
        raise ValueError("Provide two independent reviewer files.")
    first, second = reviewers.values()
    paired = defaultdict(list)
    missing = defaultdict(int)
    conditions = defaultdict(list)
    comparisons = defaultdict(list)
    for (section, item, dimension), left in first.items():
        right = second[section, item, dimension]
        if left is None or right is None:
            missing[section] += 1
            continue
        paired[section, dimension].append((left, right))
        if section in GRADING:
            for model in key[section][item]["assessments"]:
                level = model["ratings"][dimension]
                if level is not None:
                    comparisons[section, model["version"], dimension].append((abs(level - left), abs(level - right)))
        elif section == "coaching":
            conditions[section, key["coaching"][item]["version"], dimension].append((left, right))
        else:
            pair, arm = item.split("/")
            conditions[section, key["dialogue"][pair][arm], dimension].append((left, right))
    return {
        "study_id": identity, "reviewers": list(reviewers), "missing_dimensions": dict(missing),
        "critical_error_agreement": critical_performance(*critical_ratings.values()),
        "human_agreement": [
            {"section": section, "dimension": dimension, "paired_items": len(pairs),
             "exact_rate": mean(left == right for left, right in pairs),
             "quadratic_kappa": quadratic_kappa(*zip(*pairs, strict=True))}
            for (section, dimension), pairs in sorted(paired.items())
        ],
        "assessor_human_error": [
            {"section": section, "version": version, "dimension": dimension, "comparisons": len(pairs),
             "mean_absolute_level_error_by_reviewer": list(map(mean, zip(*pairs, strict=True)))}
            for (section, version, dimension), pairs in sorted(comparisons.items())
        ],
        "human_quality_by_condition": [
            {"section": section, "condition": version, "dimension": dimension, "paired_items": len(pairs),
             "mean_by_reviewer": list(map(mean, zip(*pairs, strict=True)))}
            for (section, version, dimension), pairs in sorted(conditions.items())
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    prepare = sub.add_parser("prepare")
    prepare.add_argument("output", type=Path)
    prepare.add_argument("--transcripts", type=Path, required=True)
    prepare.add_argument("--dialogue", type=Path, required=True)
    prepare.add_argument("--grades", type=Path, nargs="+", required=True)
    evaluate = sub.add_parser("analyse")
    evaluate.add_argument("template", type=Path)
    evaluate.add_argument("key", type=Path)
    evaluate.add_argument("reviewers", type=Path, nargs=2)
    args = parser.parse_args()
    if args.command == "prepare":
        fixtures = read(Path(BASE_DIR) / "data/coaching_quality_eval.json")
        template, key = build(fixtures, read(args.transcripts), [read(path) for path in args.grades],
                              read(args.dialogue / "worksheet.json"), read(args.dialogue / "key.json"))
        args.output.mkdir(mode=0o700)
        for name in ("template", "reviewer-1", "reviewer-2"):
            write(args.output / f"{name}.json", template)
        write(args.output / "key.json", key)
    else:
        print(json.dumps(analyse(read(args.template), read(args.key), [read(path) for path in args.reviewers]), indent=2))


if __name__ == "__main__":
    main()
