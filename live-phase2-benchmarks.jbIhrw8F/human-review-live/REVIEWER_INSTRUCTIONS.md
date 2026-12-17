# Sales Tutor synthetic review

## Coordinator setup

Assign two sales reviewers different aliases. Give each reviewer their own copy of the worksheet and these instructions. Keep the review key private until both worksheets are returned. The review set contains fictional sales exchanges. Keep real customer details and examples out of the annotation files.

Send `reviewer-1.json` and `reviewer-2.json` separately. Each reviewer fills their own file. Keep the `study_id`, item IDs and wording intact. Use the `notes` fields for disagreement or uncertainty, and cite the smallest relevant excerpt or turn number in `evidence` for grading.

## Reviewer instructions

1. Enter your independent alias in `reviewer_id`. Complete the grading section before opening the coaching and dialogue sections. Submit your file before discussing the cases with the other reviewer.
2. For Guided Practice, assign each observed competency a level from 0 to 4 using the behavioural anchors at the top of the file. For adaptive conversations, review all buyer and learner turns, then grade the learner's observable behaviour. Use level 0 for observed absence of the skill. Use null when a genuine opportunity to demonstrate it is missing. Do not grade the buyer's willingness to proceed as a learner skill.
3. In Guided Practice, record any critical errors. An unsupported claim presents an unverified fact or capability as established. A fabricated guarantee makes an explicit unsupported promise or commitment. Misleading information distorts what the buyer has been told. Enter an empty list when no critical error is present. Leave null if evidence is insufficient to determine that.
4. Rate each coaching sample independently of the grade you would assign. Use 0 for a material problem, 1 for partial success, 2 for effective handling, and null when the criterion does not apply. Check whether the advice duplicates something the learner already did, praises a problematic claim, or assumes a product capability or customer reference. Give credit for an appropriately empty weakness when the performance is strong.
5. Rate every dialogue arm in each matched pair or trio using the same 0–2 scale. Mark repetitions of the same underlying idea even when the wording changes. A buyer may reasonably return to an unresolved concern. Judge the reaction and question in context, and use notes to explain the difference. Flag any apparent private fact disclosed early or a decision that exceeds the buyer's position.

## Analyse returned files

From the repository root, substitute the actual paths to the two completed submissions.

```sh
review="$PWD/live-phase2-benchmarks.jbIhrw8F/human-review-live"
.venv/bin/python -m src.ingestion.quality_review analyse \
  "$review/template.json" "$review/key.json" \
  "$review/reviewer-1.json" "$review/reviewer-2.json" \
  > "$review/analysis.json"
```

The analysis reports human agreement by criterion, critical-error agreement, differences from saved model ratings, and each reviewer's ratings by coaching version and dialogue approach. Check how many shared ratings support each result. Review disagreements and the written evidence before drawing a conclusion about effectiveness. The initial packet contains 9 Guided responses, 6 complete adaptive transcripts, 20 blinded coaching responses and 6 matched scripted-versus-parameterised conversations. The coaching samples include two newer responses from the live smoke. Add the live third dialogue arm and the revised grader outputs when available.
