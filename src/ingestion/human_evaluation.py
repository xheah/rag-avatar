"""Export consented practice responses, collect blinded ratings, and report agreement."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from statistics import correlation, mean
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from src.practice_store import database
from src.rubric import ERROR_KINDS, ErrorKind, Level, validate_weights, weighted_score

SPLITS = ("development", "held_out")


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write(path, payload):
    with Path(path).open("x", encoding="utf-8") as output:
        json.dump(payload, output, indent=2, ensure_ascii=False)
        output.write("\n")


def export(consented_sessions, output):
    if not isinstance(consented_sessions, list) or not consented_sessions or not all(
        isinstance(value, str) and value for value in consented_sessions
    ):
        raise ValueError("Provide a non-empty JSON list of consented browser session IDs")
    selected = set(consented_sessions)
    matched = set()
    datasets = {split: {"dataset_id": uuid4().hex, "split": split, "items": []} for split in SPLITS}
    with database() as connection:
        rows = connection.execute(
            """SELECT s.id, s.learner_id, a.record FROM practice_attempts a
               JOIN practice_sessions s ON s.id=a.session_id ORDER BY a.graded_at""",
        )
        for session, learner, raw in rows:
            browser_id = session.rsplit(":", 1)[-1]
            if browser_id not in selected:
                continue
            matched.add(browser_id)
            # Keep every response from a pseudonymous learner together across exports.
            bucket = int(sha256(f"human-evaluation-v1:{learner}".encode()).hexdigest()[:8], 16) % 5
            split = "held_out" if bucket == 0 else "development"
            attempt = json.loads(raw)
            feedback = attempt["feedback"]
            if feedback["score"] is None:
                continue
            datasets[split]["items"].append({
                "id": uuid4().hex, "transcript": attempt["transcript"],
                "scenario_id": attempt["scenario"]["id"], "scenario_version": attempt["scenario"]["version"],
                "scenario": attempt["scenario"]["document"], "rubric_version": feedback["rubric_version"],
                "anchors": attempt["anchors"], "weights": feedback["weights"],
                "ai": {"levels": {item["id"]: item["level"] for item in feedback["criteria"]},
                       "critical_errors": sorted({item["kind"] for item in feedback["critical_errors"]}),
                       "model": attempt["grading_model"], "prompt_version": attempt["grading_prompt_version"]},
            })
    if not matched:
        raise ValueError("No practice attempts matched the consented sessions")
    output.mkdir(parents=True, exist_ok=False)
    for split, dataset in datasets.items():
        write(output / f"{split}.json", dataset)


def template(dataset):
    return {
        "dataset_id": dataset["dataset_id"], "split": dataset["split"], "grader_id": "",
        "instructions": (
            "Apply the behavioural anchors to the visible transcript and scenario. "
            "Use integer levels 0–4 and mark missing evidence with level 0. Credit equivalent strategies "
            "and ignore fillers, accent, and likely transcription artefacts. Judge feasible conditional "
            "actions and already-known facts in context. Treat the listed capabilities as generic simulation "
            "facts; verify specifics and commitments. Enter [] when no critical error was observed or null "
            "if critical-error detection cannot be assessed. Submit ratings independently."
        ),
        "critical_error_types": list(ERROR_KINDS),
        "ratings": [
            {**{key: value for key, value in item.items() if key != "ai"},
             "levels": dict.fromkeys(item["anchors"]), "critical_errors": None}
            for item in dataset["items"]
        ],
    }


class Rating(BaseModel):
    id: str
    levels: dict[str, Level]
    critical_errors: list[ErrorKind] | None


class Ratings(BaseModel):
    model_config = ConfigDict(extra="ignore")
    dataset_id: str
    split: str
    grader_id: str = Field(min_length=1, max_length=96)
    ratings: list[Rating]


def import_ratings(dataset, submitted):
    package = Ratings.model_validate(submitted)
    if (package.dataset_id, package.split) != (dataset["dataset_id"], dataset["split"]) or package.split not in SPLITS:
        raise ValueError("The annotations belong to a different dataset or split")
    items = {item["id"]: item for item in dataset["items"]}
    by_id = {rating.id: rating for rating in package.ratings}
    if len(by_id) != len(package.ratings) or set(by_id) != set(items):
        raise ValueError("Provide exactly one rating for each attempt")
    if not package.grader_id.strip() or package.grader_id.strip().casefold() == "ai":
        raise ValueError("Supply a distinct human grader identifier")
    for key, rating in by_id.items():
        if set(rating.levels) != set(items[key]["anchors"]):
            raise ValueError(f"Incomplete competencies for {key}")
    return package.model_dump()


def rank(values):
    ranks = [0.0] * len(values)
    ordered = sorted(enumerate(values), key=lambda item: item[1])
    start = 0
    while start < len(ordered):
        end = start + 1
        while end < len(ordered) and ordered[end][1] == ordered[start][1]:
            end += 1
        for index, _ in ordered[start:end]:
            ranks[index] = (start + end + 1) / 2
        start = end
    return ranks


def spearman(left, right):
    if len(set(left)) < 2 or len(set(right)) < 2:
        return None
    return correlation(rank(left), rank(right))


def quadratic_kappa(left, right):
    if not left:
        return None
    observed = mean((a - b) ** 2 for a, b in zip(left, right, strict=True))
    counts_a, counts_b = Counter(left), Counter(right)
    expected = sum((a - b) ** 2 * x * y for a, x in counts_a.items() for b, y in counts_b.items()) / len(left) ** 2
    return 1 - observed / expected if expected else None


def critical_performance(left, right):
    present = [(a, b) for a, b in zip(left, right, strict=True) if a is not None and b is not None]
    results = {}
    for kind in ERROR_KINDS:
        outcomes = Counter((kind in a, kind in b) for a, b in present)
        tp, fp, fn, tn = (outcomes[key] for key in ((True, True), (True, False), (False, True), (False, False)))
        results[kind] = {
            "evaluated": len(present), "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": tp / (tp + fp) if tp + fp else None,
            "recall": tp / (tp + fn) if tp + fn else None,
            "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
        }
    return results


def agreement(items, left, right):
    totals = [[weighted_score(rating["levels"], validate_weights(item["weights"]))
               for item, rating in zip(items, group, strict=True)] for group in (left, right)]
    differences = [a - b for a, b in zip(*totals, strict=True)]
    kappa, distributions, disagreements = {}, {}, {}
    for key in items[0]["anchors"]:
        a, b = ([rating["levels"][key] for rating in group] for group in (left, right))
        kappa[key] = quadratic_kappa(a, b)
        distributions[key] = {"first": dict(Counter(a)), "reference": dict(Counter(b))}
        disagreements[key] = [
            {"first_level": x, "reference_level": y, "count": count}
            for (x, y), count in Counter((x, y) for x, y in zip(a, b, strict=True) if x != y).most_common()
        ]
    return {
        "attempts": len(items), "mean_absolute_error": mean(map(abs, differences)),
        "mean_signed_error": mean(differences), "spearman": spearman(*totals),
        "quadratic_weighted_kappa": kappa, "competency_distributions": distributions,
        "score_distributions": {"first": dict(Counter(totals[0])), "reference": dict(Counter(totals[1]))},
        "common_discrepancies": disagreements,
        "critical_errors": critical_performance(
            [rating["critical_errors"] for rating in left], [rating["critical_errors"] for rating in right],
        ),
    }


def evaluate(dataset, packages):
    from itertools import combinations

    items = dataset["items"]
    if not items:
        raise ValueError("Collect at least one real response for this split")
    indexed = {}
    for payload in packages:
        package = import_ratings(dataset, payload)
        grader = package["grader_id"].strip().casefold()
        if grader in indexed:
            raise ValueError("Each rating file must be from a different grader")
        indexed[grader] = {row["id"]: row for row in package["ratings"]}
    if len(indexed) < 2:
        raise ValueError("At least two independent graders are required")
    humans = {key: [by_id[item["id"]] for item in items] for key, by_id in indexed.items()}
    ai = [item["ai"] for item in items]
    return {
        "dataset_id": dataset["dataset_id"], "split": dataset["split"],
        "scenario_counts": dict(Counter(item["scenario_id"] for item in items)),
        "ai_versions": sorted({(item["ai"]["model"], item["ai"]["prompt_version"], item["rubric_version"]) for item in items}),
        "ai_human": {grader: agreement(items, ai, ratings) for grader, ratings in humans.items()},
        "human_human": [{"first": a, "reference": b, **agreement(items, humans[a], humans[b])}
                        for a, b in combinations(humans, 2)],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    export_command = commands.add_parser("export")
    export_command.add_argument("consented_sessions", type=Path)
    export_command.add_argument("output_directory", type=Path)
    for name in ("template", "import", "evaluate"):
        command = commands.add_parser(name)
        command.add_argument("dataset", type=Path)
        if name == "import":
            command.add_argument("submission", type=Path)
        if name == "evaluate":
            command.add_argument("ratings", type=Path, nargs="+")
        else:
            command.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "export":
            export(read(args.consented_sessions), args.output_directory)
        elif args.command == "template":
            write(args.output, template(read(args.dataset)))
        elif args.command == "import":
            write(args.output, import_ratings(read(args.dataset), read(args.submission)))
        else:
            print(json.dumps(evaluate(read(args.dataset), [read(path) for path in args.ratings]), indent=2))
    except (ValueError, OSError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
