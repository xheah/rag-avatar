# Guided Practice operations

## Practice data and migration

The app creates or upgrades to schema version 3 at startup. The default database is `data/practice.sqlite3`. Set `TUTOR_PRACTICE_DB` to a file on a persistent writable volume, including when running containers. To move an existing database, stop the backend, back up or copy the file, point `TUTOR_PRACTICE_DB` at the copy, and restart. SQLite’s `PRAGMA user_version` identifies the schema.

| Table | Contents |
| --- | --- |
| `practice_sessions` | Session key, pseudonymous learner ID, revision, current round state, scenario snapshot, weights, and timestamps |
| `practice_attempts` | Session, round, scenario and version, attempt number, previous attempt ID, grading timestamp, and JSON containing transcript, competency levels, quotes and reasons, deterministic score, coaching, focus skill, assessment provenance, rubric and comparison |
| `practice_replays` | Idempotency records for practice transitions, tied to the resulting session revision |
| `practice_recovery` | One active recovery-code digest per saved session |
| `adaptive_sessions`, `adaptive_turns`, `adaptive_events` | Versioned role-play definitions and state, committed turn receipts and ordered transcript events. See the [adaptive storage design](../ADAPTIVE_ROLEPLAY_REPORT.md#storage-migration-and-ownership). |

An assessment and its practice state commit together. Canceled requests and responses without usable coaching leave the objection open. Incomplete model assessments with usable feedback can be saved without a numeric score. A grade committed before the browser disconnects remains available on restoration. The browser stores its random session ID locally and opens a ready screen on reload, where learners can resume the latest round. Practice history shows up to 100 saved attempts, prioritising the most recent round. Ask Nathan chat and other transient dialogue live in memory. Signed guest access lasts eight hours. Open **Call settings → Practice data** while signed in as the current guest to generate a code. Enter the code there to recover the session after changing browsers or losing the cookie. The code remains valid until rotation, deletion or expiry. Store it privately.

Choose **Call settings → Clear chat → Delete history** to delete the current session and its attempts, replays, role-plays and recovery code. An operator can run `.venv/bin/python -m src.ingestion.manage_practice delete` against the configured database and enter the browser ID from the consented pilot register. Set `TUTOR_RETENTION_DAYS` to control idle retention, which defaults to 30 days since the last saved change. A background job purges old rows. The operator can also run the CLI's `purge` command. Apply the retention decision to backups, operational logs and evaluation exports separately.

## Collect human ratings

1. Collect consented sales practice responses. Ask participants to avoid real account details, names or contact information. A participating browser can read its collection ID using `localStorage.getItem('sales-tutor-practice-session')` after starting Practice. Keep a private JSON array of the consented IDs.
2. Export a new batch from the application’s configured database. The export removes session, learner and original attempt IDs and assigns fresh sample IDs. For the 12-person feasibility pilot, pass `--cohort development` and reserve a separate cohort for `--cohort held_out`. The default hash split is available for larger collections. Have participants use one browser identity throughout collection.
3. Review both manifests for identifying free text and redact or exclude samples before creating annotation files. The manifests contain AI scores and belong with the evaluation operator. Preserve scoring-relevant wording when redacting. Exclude a sample if redaction would change how a human would grade it.
4. Send each coach a separate copy of the blinded template. Ask them to fill in their own distinct pseudonymous `grader_id`, all competency levels for every sample, and any observable critical-error categories. Keep ratings independent until they are submitted. Import each file against the exact manifest the template came from.
5. Evaluate each split separately. When making a final calibration decision, report held-out sample counts by scenario and model version alongside the metrics.

```sh
PY=.venv/bin/python
$PY -m src.ingestion.human_evaluation export consented-sessions.json data/human-eval/batch-1
BATCH=data/human-eval/batch-1
# Review the internal manifests for identifying text before generating templates.
$PY -m src.ingestion.human_evaluation template "$BATCH/development.json" "$BATCH/development-template.json"
$PY -m src.ingestion.human_evaluation import "$BATCH/development.json" coach-a.json "$BATCH/coach-a-validated.json"
$PY -m src.ingestion.human_evaluation import "$BATCH/development.json" coach-b.json "$BATCH/coach-b-validated.json"
$PY -m src.ingestion.human_evaluation evaluate "$BATCH/development.json" \
  "$BATCH/coach-a-validated.json" "$BATCH/coach-b-validated.json"
# Repeat the annotation and evaluation commands using held_out.json and held-out-only submissions.
```

Reports include pairwise AI–human and human–human agreement, mean absolute error and signed error on the weighted total, Spearman correlation with tied ranks, quadratic weighted Cohen’s kappa by competency, score distributions, common level disagreements, and per-category critical-error precision, recall and F1 where both graders rated critical errors. Signed errors are first minus reference. Undefined metrics are JSON `null`. Collect more responses if a split is empty or has little score variation. The synthetic regression dataset uses a separate runner and has no human ratings.

Reports also include human absolute-agreement ICC(A,1), AI score coverage, and the mean participant-level change between attempts 1 and 2 by feedback condition. Grader templates omit condition, attempt order and pairing metadata. See the [pilot protocol](../AUDIT_REPORT.md#human-pilot-protocol) for profile configuration and counterbalancing.

## Measure voice and cost

Run Uvicorn at info level and capture its output locally while using the app. Include realistic microphones, headsets, noise levels and both avatars. Close the microphone and video connection at the end so their usage records are included. Both regression test streams and live streams use the same timing events.

```sh
.venv/bin/python -m uvicorn src.api:app --ws websockets-sansio --log-level info 2>&1 | tee sales-tutor.log
.venv/bin/python -m src.ingestion.report_telemetry sales-tutor.log --prices provider-prices.json
```

The report gives sample counts, median and nearest-rank p95 for voice response time, request-to-audio time and interruption time. Voice response is measured from client VAD speech completion to output-clock detection of non-silent audio. Interruption spans detection to the output clock passing the stopped samples. Buffering-only cancellations have no audible cessation sample. When Cartesia is still synthesising, the backend sends a context cancellation before closing its socket. [Cartesia WebSocket reference](https://docs.cartesia.ai/api-reference/tts/websocket) Browser clock resolution, missed beacons, unavailable output timestamps and hardware after the browser output clock affect coverage and precision.

Prices are optional JSON rates in one currency per named unit. The recognised keys are `deepgram_second`, `groq_input_token`, `groq_output_token`, `cartesia_character`, and `simli_second`. Supply effective prices for the models and plans used in that log. The report lists unpriced units and estimates cost by scenario, round, retry, and avatar when comparable completed rounds are present. It uses Groq-reported token counts, Cartesia-submitted characters, Deepgram-reported duration where available or submitted sample counts, and observed connected Simli time. Media usage is attributed by overlap with practice windows. Provider invoices, cached-token discounts, disconnected usage and account-specific minimum billing can differ from these estimates.

## Extend practice

The scenario catalog, private scenario snapshot, session transitions, per-response grading and evidence comparison have separate responsibilities. Future role-play can keep buyer persona, resistance and disclosure rules in the private scenario snapshot and add a round-local exchange history with resolution and termination transitions. The independent assessment call can still take a versioned slice of the observable learner response. The current version runs single-objection practice with learner-controlled retries and progression.

## Verification

The production build, frontend ESLint check, and 64 frontend tests passed. The non-live Python suite passed 81 tests, including Chromium practice, WebRTC, restoration, interruption and fallback tests. Eight live API tests were deselected. The keyword retrieval smoke set found all 20 expected answers and had zero false matches on four unanswerable queries. Python compilation and `git diff --check` passed. The project has no separate type-check command. Vite reported a bundle chunk over its 500 kB warning threshold.

Live provider credentials were unavailable in the verification environment. Live grading, provider billing, and headset latency remain to be measured. The evaluation tests use fixtures to verify the metrics. Human agreement and learning impact require real responses and independent coach ratings.
