# Sales Tutor implementation audit

## Executive summary

**Ready for supervised technical rehearsal with synthetic data. Hold live learner collection until a provider-enabled staging rehearsal passes. Hold Adaptive Role-play feature development until Guided Practice is calibrated against independent human ratings and the voice pipeline has a measured baseline.**

The audited baseline was commit 06c8d15. Guided Practice now withholds totals when a model result fails structural or evidence validation, retains previous attempts on resume, and reports completed, skipped and unfinished scenarios separately. The researcher workflow supports blinded annotation and a counterbalanced feedback protocol. The changes preserve the avatar-first experience and the normal ten-scenario order.

The release blockers are live provider verification, instructional calibration and a deployment decision for durable learner access and deletion. The default keyword retriever passed the existing smoke set and struggled with paraphrases and distracting vocabulary in the new challenge set. Hybrid produced the same aggregate results at higher latency. Use keyword as the current default while collecting evidence for better abstention and clarification.

## Architecture and data flow

| Component | Current implementation and audit assessment |
| --- | --- |
| React | Vite and React render a full-screen call stage, optional text input and modal drawers for details. App.jsx owns conversation state, audio clocks, mic lifecycle and SSE routing. This works for one active turn and concentrates several independently timed lifecycles in one module. |
| FastAPI | REST handles readiness, restore, clear, text and WebRTC setup. SSE carries typed turn events and a terminal outcome. A control WebSocket supports server-side interruption. The shipping React client also cancels its SSE request directly. |
| Practice | A state machine advances through versioned scenario snapshots and freezes criteria weights and pilot assignment per round. Scoring and coaching use a single provider response per assessment. Retries receive the same objection and rubric, and the attempt comparison runs after independent scoring. |
| Storage | SQLite schema v1 saves practice state, assessments and replay records transactionally using revision checks, unique attempt positions and foreign keys. Assessments store a UUID, round, scenario and rubric versions, transcript, levels, evidence, weights, prompt, model and timestamp. The session foreign key is on the row. Restoring history returns stored scores. The browser receives up to 100 recent attempts with current-round priority. Ask Nathan history is ephemeral and now excludes practice answers and coaching. |
| Retrieval | A ten-passage local playbook uses BM25-style keyword search by default. Semantic uses a local fine-tuned MiniLM model and Chroma. Hybrid uses reciprocal rank fusion. Scenario rubrics are read directly from the selected scenario, and grader coaching may use up to two keyword passages. Ask Nathan passes retrieved passages to Groq and displays the candidate passages as sources. |
| Speech and avatars | Browser VAD and a WebRTC mic track feed FastAPI, which resamples to 16 kHz mono PCM for Deepgram. Final transcript assembly triggers Groq when needed. Cartesia returns PCM and timing events. An AudioContext plays the PCM and drives captions and Rive. Simli receives an audio feed for WebRTC lip sync. Its remote audio is muted, and the browser plays Cartesia audio on its own timeline. |
| Tooling | CI covers frontend tests and production build, keyword smoke evaluation, backend tests and browser practice with fixture providers. Separate CLI tools handle grade benchmarks, human ratings and telemetry. Chroma scenario ingestion, notebooks, sprite tooling and the legacy static client remain alongside the shipping stack. |

## Functional assessment

| Feature | Status | Evidence |
| --- | --- | --- |
| Ten objections and corresponding rubrics | Pass | Backend traversed all ten scenarios and asserted each exact objection and scenario document at the grader boundary. Chromium completed a real round with two answered scenarios and eight skipped. |
| Text, voice and grading flow | Partially verified | Chromium exercised text, real WebRTC transport, shipping VAD, SSE and browser audio against fixture graders, transcripts and PCM. Live STT and grading require credentials. |
| Retry, continue, skip, prior attempts and comparisons | Pass | Browser verified the same retry objection, attempt number 2, historical evidence, the 0% to 50% comparison and round counts of 2 completed, 8 skipped and 0 unfinished. Backend checked chain linkage and independent request inputs. |
| Rapid actions, timeout, interruption, abandon and restart | Pass | Backend regression covers an injected timeout, competing submissions with one stored grade, durable replay and a new round after abandonment. Browser covers audio interruption, cancellation of a pending grade, a clean subsequent turn and explicit resumption after reload. |
| Response boundaries and challenge content | Partially verified | Whitespace-only and over-4,000-character input were rejected. Browser tested a long answer and keyboard submission. Semantic grading of concise, irrelevant, contradictory, noisy and instruction-bearing answers awaits the live benchmark. |
| Historical score restoration and deletion | Pass | SQLite and API tests cover restore, stale revisions, cascade deletion and signed guest isolation. A process restart check used a temporary store and fixture grading. |
| Ask Nathan | Partially verified | Existing browser and backend tests cover source delivery, practice-mode round preservation, and no-match handling. Retrieval benchmark results and live citation limits appear below. |
| Ask Nathan challenge retrieval | Fail | Default keyword retrieval returned a relevant passage for 4/8 answerable challenge queries and returned passages for 2/4 unsupported queries. |
| Output-aware status, captions and stale audio | Partially verified | Audio-clock assertions cover preparing versus speaking, word-timed fixture captions, buffering and stale turn cancellation. Acoustic output, live alignment and hardware latency remain unverified. |
| Simli and daylight background | Partially verified | A Chromium test forced a token-service failure and checked return to the Rive practice flow. A live renderer, account-owned background ID and browser autoplay behaviour with real Simli media were unavailable. |
| Live provider latency, reliability and cost | Not tested | Provider credentials could not be loaded. Browser timing below used fixture providers. |
| Avatar-first layout and keyboard navigation | Pass | Captured Chromium screenshots at 1280×800, 390×844 and 320×500. Stage heights were 711, 773 and 437 CSS px respectively, with no horizontal overflow. Tested visible controls, Enter, Escape, focus restoration, reduced-motion disclosure behaviour and mobile text sizing. |
| Full accessibility and cross-browser coverage | Partially verified | Role and label checks, focus behaviour and manual screenshot review passed the sampled paths. Screen-reader announcements, formal contrast testing, zoom and Safari/mobile-device motion still need coverage. The feedback sheet intentionally covers much of the portrait at narrow heights. |
| Human evaluation | Partially verified | Fixture exports, independent imports, masking, pairing, feedback-condition assignment and known-value metrics passed. No human responses or annotations were collected. |

## Evaluation results

### Grading and coaching

The original 30 legacy synthetic point labels and ten new synthetic challenge cases are available in separate benchmark files. Some legacy labels reward precise product promises that the current verification policy would flag. Report them separately from the challenge ranges and adjudicate the labels before using them for calibration.

Fixture results verified half-up score rounding, competency weighting, original transcript spans after typography normalisation, insufficient evidence handling, critical-error constraints, and score suppression for truncated, malformed or mismatched assessments. A mastery fixture verified that a full score can be delivered with no stated weakness. Repeated comparisons require a new quoted span before the UI calls a level increase an improvement. A new quote is only a heuristic for changed behaviour.

Production responses still depend on the model identifying relevant behaviour, unsupported claims and valid alternative strategies. The application verifies quoted text and retrieved source membership. It does not establish that a quote justifies the assigned level, that the rationale entails the claim, or that a playbook passage supports the exact advice. The system prompt treats the learner transcript as evidence, and validates model output before scoring. Live prompt-injection resistance and weak, average and strong coaching quality are unverified.

The benchmark CLI exited with a missing Groq key. Mean score, repeat variability, criterion disagreement, invalid-output rate and unsupported-quote rate therefore have no live samples. The runner supports per-case repeated measurements and records returned model IDs, prompt version, weights, unavailable grades and errors. Provider configuration for this task could not be loaded through Proton Pass because the local keyring denied access.

~~~sh
.venv/bin/python -m src.ingestion.evaluate_grades
.venv/bin/python -m src.ingestion.evaluate_grades --dataset data/grading_challenge_eval.json --repeats 3
~~~

### Retrieval and grounding

Measured on this machine with a warm index, k=3. The original rows contain 20 answerable and four unsupported queries. The challenge rows contain eight answerable and four unsupported queries. Recall requires all listed passages where the fixture labels multiple sources. Ambiguous-query labels are a provisional expected set, and the false-positive rate measures retrieval on unanswerable rows.

| Dataset | Mode | Hit rate | Recall | MRR | False positives | Median / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Original | Keyword | 100% | 100% | .975 | 0/4 | .019 / .029 ms |
| Original | Semantic | 90% | 90% | .875 | 0/4 | 9.683 / 11.001 ms |
| Original | Hybrid | 100% | 100% | .975 | 0/4 | 9.090 / 10.098 ms |
| Challenge | Keyword | 50% | 50% | .500 | 2/4 | .015 / .020 ms |
| Challenge | Semantic | 37.5% | 31.25% | .375 | 0/4 | 9.579 / 10.874 ms |
| Challenge | Hybrid | 50% | 50% | .500 | 2/4 | 9.566 / 10.428 ms |

The installed training environment segfaulted importing PyArrow through SentenceTransformers. Semantic and hybrid measurements used the same local weights and application code in an isolated inference-only process with the optional PyArrow and Datasets packages omitted and a disposable Chroma directory. They establish ranking and latency in that process. Production provisioning for semantic and hybrid remains unverified. The keyword challenge command intentionally exits 1 because it misses its smoke thresholds. For example, the keyword engine finds negotiation passages for a grocery-price question, and misses internal approval when a question includes the distracting word “migration.” Appropriate final abstentions and passage-level grounding require live Ask Nathan checks.

### Voice, interruption and operating cost

The browser records VAD onset and end, transcript and turn-boundary timestamps, first text, output-clock onset, interruption detection, estimated output cessation and underruns. The server records model request and usable-output timing, TTS connection and first PCM, and turn status. The output clock estimates device playback. It cannot verify acoustic output, and packet scheduling alone cannot show whether Nathan was audible. One utterance can lack VAD markers when a transcription endpoint drives submission.

Real VAD and a real WebRTC track were exercised in Chromium with an injected speech recording and low-level noise. The fixture suppressed the noise, stopped queued audio on speech, cleared obsolete captions, canceled the waiting assessor, and let a subsequent turn finish. Component tests exercised backchannels, mid-sentence holds, VAD misfires and transport failure. These cases provide behavioural evidence. Live response and interruption medians and p95s, intentional and false interruption rates, and per-provider failure rates remain unmeasured. Simli rendering, overlapping live voices, deployed network recovery and hardware-loopback timing require staging.

One separate Chromium fixture run produced the browser-clock observations below. The transcript fixture includes an explicit 500 ms endpoint delay. The single-observation percentiles are descriptive and have no predictive value for deployment.

| Fixture timing | Samples | Median | p95 |
| --- | ---: | ---: | ---: |
| VAD speech end to estimated output | 1 | 585.7 ms | 585.7 ms |
| Request to estimated output | 2 | 111.3 ms | 121.4 ms |
| Interruption detection to estimated output cessation | 1 | 48.4 ms | 48.4 ms |

Groq tokens, submitted Cartesia characters, Deepgram connection duration and Simli client session duration feed the estimate CLI. Missing provider duration falls back to submitted audio, and shared voice/video cost is prorated across overlapping turn time. Cancellation and provider billing may differ from these counters. No provider invoices, unit prices or live usages were available. Cost per graded response, scenario, retry, completed round and the Rive-versus-Simli difference are unknown. The production bundle included a 630 kB lazy chunk and a 12.36 MB ONNX runtime WASM asset. No live memory growth, sustained concurrency throughput or render profiling was measured.

### Automated verification

| Check | Result |
| --- | --- |
| Pytest with Chromium, running isolated FastAPI and no live provider access | 101 passed, 8 provider-dependent tests deselected. 83 backend tests and 18 browser tests ran. |
| Vitest | 64 passed across six files. |
| ESLint | Passed. |
| Vite production build | Passed with a chunk size advisory. |
| Python byte compilation, dependency consistency and whitespace check | Passed. |
| Type checks | No standalone Python or TypeScript checker is configured. |
| Keyword smoke and extended retrieval | Smoke passed. Challenge ran and exceeded its failure thresholds. |
| Live grading and speech providers | Blocked by unavailable credentials. |

## Issue register

| Priority and component | Reproduction and root cause | Learner or operational impact | Resolution and verification |
| --- | --- | --- | --- |
| P0 · Grading integrity | Feed a complete-looking grade with a foreign quotation, duplicate/missing criterion, wrong scenario, model-supplied score or unfinished JSON. The permissive parser previously allowed a total from the recovered levels. | Incorrect scores and comparisons could appear authoritative. | **Fixed for new assessments.** The complete output and evidence must validate before computing a total. Usable coaching can survive with an unavailable score. Empty output leaves the objection open. Backend parser and practice regressions passed. Historical scores are preserved. New comparisons require a verified prior grade. |
| P1 · Input validation | Submit an HTTP POST exceeding the field limits in a streaming body. The HTTP parser previously read the entire JSON body before Pydantic rejected it. | Excess allocation and late rejection. | **Fixed in application POST routes.** Chunked 413 and field-level 422 regressions passed. Keep a reverse-proxy limit and appropriate WebSocket frame limits. |
| P1 · Practice restoration and summary | Reload in feedback or after selecting retry; skip several scenarios and finish. The landing page lacked resume, and summary counted response rows without skipped scenarios. | Lost position and misleading learner progress. | **Fixed.** Explicit resume, completed/skip counts and legacy-state projection added. Browser exercised reload in feedback and on retry, and a mixed-outcome summary. |
| P1 · Practice and Ask context | Answer a scenario, then ask a follow-up in Ask Nathan. Shared history previously included practice transcript and feedback in subsequent Ask requests. | Unintended context and unnecessary transcript reuse. | **Fixed.** In-memory history only captures resolved Ask turns. Backend Ask, clear and rubric-isolation tests passed. |
| P1 · Strong-response coaching | Return a strong, complete grade without a weakness. The formal schema required a weakness and encouraged the model to invent one. | Misleading corrective feedback to strong learners. | **Fixed at the prompt and schema.** A mastery fixture accepts empty weakness and 100%. Live instructional review remains open. |
| P1 · Human evaluation and privacy | Export a completed round in timestamp order. Earlier exports dropped unavailable AI scores and lacked retry/condition linkage while chronological order could reveal attempt order. | Selection bias, weak blinding and no reliable condition comparison. | **Fixed.** Include unscored responses, shuffle, mask with a grader-field allowlist, use owner-only output files and record private pairing and condition data. Tests cover exports, masking, pair metrics and condition-specific API projection. Free-text privacy review remains required. |
| P1 · Guest access and data lifecycle | Inspect the signed-cookie lifetime and fallback when signing is disabled; simulate browser storage loss or return after guest expiry. No stable self-service recovery key is issued. | Older records can become inaccessible to the original learner while remaining on disk. Private network deployments can accidentally use unsigned sessions if production mode is omitted. | **Open.** Production startup requires a signing secret when production mode is set, and signed guest isolation tests pass. Before a pilot, verify HTTPS configuration, confirm a participant/operator deletion route, set retention and keep the deployment on a controlled origin. |
| P1 · Ask Nathan relevance and abstention | Use the synthetic challenge queries about approval with distracting words and unsupported product-specific questions. Candidate ranking relies on lexical overlap or embedding similarity, and passage displays do not establish answer-level attribution. | Inapplicable advice or apparent support for an unverified premise. | **Open.** Challenge measurements quantify the problem. Keep the existing retriever, collect labelled queries and separately verify answer abstention and citation support. |
| P1 · Status during preroll and underruns | Schedule audible audio while the output clock is still behind the first voiced sample. The speaking status previously changed at scheduling time. | The avatar could appear to speak while the learner heard silence. | **Fixed for the browser playback path.** Unit tests manually advanced the output clock, and Chromium verified fixture captions, output and interruption behaviour. Live Simli timing remains open. |
| P2 · Local runtime and operational complexity | Load semantic mode in the installed training environment and inspect import and build tooling. The optional native stack can crash the server on import, and the reduced app lockfile excludes semantic dependencies. | Optional mode may be unavailable or take the process down. | **Open.** Isolated inference measurements succeeded. Document and test a minimal inference environment before offering semantic mode. |
| P2 · Throughput and cleanup under load | Review turn, peer, and SQLite lifecycles and run fixture cancellation. Active turns and peers are capped. Synchronous SQLite calls can block on locks, and TTS opens before the first text batch. | Potential event-loop stalls and idle provider connections under concurrent work or slow grading. | **Open.** Cancellation regression found no leaked turn slot in fixture runs. Profile under representative load before changing thread boundaries or connection timing. |
| P2 · Browser state ownership | Trace the current App component through voice negotiation, captions, turn cancellation, and state restoration. Older hooks and sprite paths coexist with the shipping call stage. | Higher regression risk when adding conversation state or changing transports. | **Open.** Keep Guided Practice intact. Separate turn/media ownership at the next demonstrated boundary and remove legacy code once callers are mapped. |
| P3 · Secondary control visibility | Open the scenario drawer on a narrow viewport to discover Skip scenario. The action appears one level below the stage. | Some learners may miss that skipping is available. | **Open.** Note discoverability in moderated sessions. Preserve the compact avatar-first call controls. |

## Privacy and deployment review

Deepgram receives microphone PCM during voice sessions. Groq receives the learner transcript and scenario/anchor/playbook context for assessment, or the Ask query, recent Ask history and candidate passages. Cartesia receives Nathan’s generated or scripted reply text, which can contain learner excerpts from coaching. Simli receives audio derived from Nathan’s reply and session rendering configuration. The app stores transcripts and assessments in SQLite. It does not persist microphone recordings in the practice store. Provider-side retention and data residency depend on deployment accounts and were unverified.

The repository filename/history check found no tracked credential files matching the queried environment, credential or key names. This was a targeted check and did not certify full historical secret absence. Operational telemetry uses hashed session keys and omits transcript fields. Standard access logs can still include the raw browser session ID in restore paths. Model reply rendering uses markdown with image rendering disabled, and SQLite calls reviewed use bound parameters. Provider exceptions shown to learners are generic. Exports are CLI-only and include free text that may identify a participant even after identifiers are removed. Treat exports, backups and logs as restricted data and apply the pilot deletion decision to all retained copies.

## Human pilot protocol

Recruit approximately 12 consented participants for a supervised feasibility pilot. Use four objections per participant and exactly two attempts per objection. The maximum is 48 scenario pairs and 96 responses. Use one browser identity and one assigned profile per participant. State explicitly that the pilot measures grading and whether coaching helps on an immediate retry. It does not establish longer-term transfer.

Use four scenario orders with three participants assigned to each. Set TUTOR_PRACTICE_SCENARIOS and TUTOR_ORDINARY_FEEDBACK_SCENARIOS using the corresponding whitespace-separated values. Ordinary feedback gives a score when available and a brief observed strength. Targeted feedback adds the focused correction and suggested action. Both use the same grader. For sequential supervised slots, the same private collection database can be reopened after reconfiguring the app between slots. Begin a fresh browser identity for each participant.

| Profile | Scenario IDs in order | Ordinary feedback IDs |
| --- | --- | --- |
| 1 | scenario_1 scenario_2 scenario_5 scenario_8 | scenario_1 scenario_5 |
| 2 | scenario_2 scenario_8 scenario_1 scenario_5 | scenario_2 scenario_1 |
| 3 | scenario_8 scenario_5 scenario_2 scenario_1 | scenario_8 scenario_2 |
| 4 | scenario_5 scenario_1 scenario_8 scenario_2 | scenario_5 scenario_8 |

Each scenario occurs once in every position and appears in each condition twice across the base profiles. Use mirrored assignments to balance first condition. With 12 participants, assign 2 ordinary-first and 1 targeted-first in profiles 1 and 3, and 1 ordinary-first and 2 targeted-first in profiles 2 and 4. A mirror swaps the ordinary IDs with the other two IDs in the same profile. This yields six participants in each first condition, gives each scenario six observations per condition and supports within-participant contrasts. Record the realised assignments and assess order and carryover as pilot limitations.

1. Before collection, verify real Groq, Deepgram, Cartesia and Rive in staging, and Simli if used. Run a dry session on each assigned profile. Freeze the scenario, rubric, prompt and model settings and hold the avatar and microphone conditions consistent. Obtain consent, agree how long data will be retained, and ask participants to avoid actual account and contact details.
2. Record each consented browser session ID privately. Invite the participant to answer, review the assigned feedback, retry once, then advance. Mark missing responses, provider issues and mode changes in the operator record. Keep text or voice mode consistent within a participant where practical.
3. Export each database once and inspect every transcript for personal details before making grader templates. A dedicated collection database per profile may produce separate manifests. If pooling them, concatenate development manifests only with development and held-out only with held-out, build one fresh dataset ID per pooled split, and create annotation files from those exact manifests. Keep the immutable manifest, original submission files, configuration and report together with restricted access. Export IDs are fresh on each run.
4. Give at least two independent graders the blinded templates. Have them apply levels 0–4 using the included scenario and anchors, flag observed critical errors and leave critical-error ratings null when they cannot judge them. Templates omit AI assessments, coaching, condition, pair aliases and attempt numbers. Have an operator review text for explicit references to the previous attempt before distributing it.
5. Import each grader file into the matching manifest, then compute agreement. Review MAE, signed bias, Spearman, quadratic weighted kappa, ICC(A,1) for absolute human–human agreement, score distributions, critical-error counts and coverage. The paired report averages retry gains by participant and computes targeted minus ordinary change among people represented in both conditions. Also report attrition and missing pairs. Use participant-level summaries because several responses come from each participant.

~~~sh
PY=.venv/bin/python
BATCH=data/human-eval/pilot-1
$PY -m src.ingestion.human_evaluation export consented-sessions.json "$BATCH"
# Inspect and redact the restricted manifests before producing annotation files.
$PY -m src.ingestion.human_evaluation template "$BATCH/development.json" "$BATCH/template.json"
$PY -m src.ingestion.human_evaluation import "$BATCH/development.json" coach-a.json "$BATCH/coach-a-validated.json"
$PY -m src.ingestion.human_evaluation import "$BATCH/development.json" coach-b.json "$BATCH/coach-b-validated.json"
$PY -m src.ingestion.human_evaluation evaluate "$BATCH/development.json" \
  "$BATCH/coach-a-validated.json" "$BATCH/coach-b-validated.json" > "$BATCH/report.json"
~~~

Repeat template, import and evaluation using the held-out manifest and held-out ratings. The default learner-level split hashes identities into approximately 80% development and 20% held out. With this sample the held-out set can be small or empty, and consent or attrition can affect balance. Report counts and undefined metrics explicitly. Use another sealed cohort for a grading-accuracy decision if the pilot leaves the held-out set too small. Keep synthetic benchmark examples outside both human splits. The software emits null for undefined metrics and requires complete integer competency ratings per submitted item. Provider failures can reduce AI–human coverage without excluding a response from human–human analysis.

## Adaptive Role-play readiness and next steps

The present revision check, turn cancellation, typed event stream and provider adapters are reusable. The existing snapshot models one fixed objection and one active assessment. It has no durable prospect/learner message sequence, hidden persona, resistance level, disclosure policy, termination rules or full-conversation grading unit. Its Ask history is bounded and ephemeral. It should not become the simulated buyer’s memory.

The smallest credible follow-on is a distinct mode with an immutable persona and scenario definition, server-only buyer concerns and resistance settings, and an ordered committed event history. Persist one buyer-state revision per accepted turn and gate media and state writes on the same turn ID. Define a small set of buyer transitions, conditional disclosures and termination outcomes. Let an independent assessor grade the completed conversation against a versioned rubric that credits several outcomes. Begin with one persona and a few scripted state transitions behind an internal flag after the baseline gates pass.

| Rank | Improvement | Value, evidence and effort |
| --- | --- | --- |
| 1 | Rehearse the production voice path and data lifecycle before enrolling learners. | Highest immediate reliability gain. Measure headset output, network recovery, interruptions, provider failures and deletion across expiry. Medium effort and directly reusable for multi-turn. |
| 2 | Run grading consistency and the blinded 12-person pilot. | Establishes coaching usefulness and human agreement where fixtures cannot. Medium effort with the existing export and annotation pipeline. |
| 3 | Improve clarification and abstention on Ask Nathan. | Challenge evidence shows four of eight answerable retrieval misses and two of four false positives in keyword. Label more examples and evaluate answers before adding retrieval infrastructure. Medium effort. |
| 4 | Profile SQLite lock time, TTS idle opens and browser resource use with realistic concurrency. | Targets operational costs with measurements before changing architecture. Small-to-medium effort once staging is available. |
| 5 | Introduce a separate internal Adaptive Role-play prototype after the baseline gates pass. | Delivers future learner value using the existing turn and audio transport. Medium-to-high effort and depends on durable buyer state and independent full-conversation assessment. |
