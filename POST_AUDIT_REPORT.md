# Sales Tutor post-audit stabilisation

## Readiness and resolved findings

**Proceed with a supervised technical rehearsal. Hold learner enrollment and Adaptive Role-play feature development.** Guided Practice and Ask Nathan passed the deterministic regression suite. Signed practice recovery, expiration, self-service deletion and operator-assisted deletion are implemented. Ask Nathan now has explicit clarification and product-verification paths. A ranking experiment improved the audit challenge set and exposed a recall regression on a separate synthetic set. Production provider access, live answer grounding and human grading remain release gates.

Key changes since the [implementation audit](AUDIT_REPORT.md)

- Learners can generate a recovery code, restore a saved round in a fresh browser and delete it. Recovery is scoped to one stored session. Codes rotate and expire with the session.
- Production rejects HTTP and insecure WebSocket traffic at the application boundary. SQLite schema v2 adds cascading recovery storage and idle retention. Application logs redact session IDs from legacy restore and control paths.
- Ask Nathan uses one model call for supported questions and bypasses it for recognised clarifications, unsupported product facts and no-match requests. The UI cites only complete playbook sentences reproduced in the spoken response.
- Profiled SQLite contention now returns a retryable error with a bounded wait. An interrupted assessment before coaching text arrives opens no Cartesia connection.
- Practice restoration and SSE framing now have their own frontend modules. The avatar and call controls retain the existing layout.

## Live-provider verification and secure setup

The installed Proton Pass CLI could read the environment file path but failed to retrieve its local encryption key because the OS keyring denied access. The process environment also lacked the provider keys. No live provider request was sent. The scheduled grading runners stopped at credential validation. These are unavailable measurements, with zero live observations.

| Requested measurement | Status |
| --- | --- |
| Groq availability, grading and Ask Nathan | Unverified. No live score mean or standard deviation, criterion disagreement, invalid-output rate, evidence-error rate or grounding assessment. |
| Deepgram and Cartesia | Unverified. Browser WebRTC, VAD, cancellation and playback were exercised using fixture providers. |
| Rive and Simli | Rive and the Simli token-failure fallback ran in Chromium. Live speech synchronisation, Simli lip-sync, media reconnection and an account-owned daylight background remain unverified. |
| Response and interruption latency | No live browser-clock or acoustic measurements. The previous audit's fixture results remain fixture measurements. |
| Provider failure and cost | No live provider failure denominator, token totals, voice usage, invoices or dollar estimates. |

From the desktop user session with its keyring unlocked, run the installed CLI as the same user. Use the browser login flow if the CLI has no active login. Keep .env.pass private and configure GROQ_API_KEY, DEEPGRAM_API_KEY, CARTESIA_API_KEY and SIMLI_API_KEY as Proton Pass references from the corresponding vault items. Provide SIMLI_BACKGROUND_ID only after confirming that the configured Simli account owns the daylight background. Provider alternatives can be injected by the deployment secret manager directly into the app process. Do not pass values on the command line or store them in version control.

~~~sh
chmod 600 .env.pass
pass-cli login
pass-cli run --env-file .env.pass -- .venv/bin/python -c \
  'import os; print({key: bool(os.getenv(key)) for key in ("GROQ_API_KEY", "DEEPGRAM_API_KEY", "CARTESIA_API_KEY", "SIMLI_API_KEY", "SIMLI_BACKGROUND_ID")})'
# Build the frontend first, then serve it from the same origin as FastAPI.
pass-cli run --env-file .env.pass -- .venv/bin/python -m uvicorn src.api:app \
  --host 127.0.0.1 --port 8000 --ws websockets-sansio --log-level info --no-access-log
~~~

If the keyring remains inaccessible in an automated process, have the staging service inject secrets through its supported secret manager. Use the resulting server's /readyz booleans to confirm configuration before using real audio. On a test instance, run the eight existing pytest cases tagged api separately with BACKEND_URL and FRONTEND_URL pointing to the built site. In a real browser, practise with both avatars, check a low-confidence transcription, switch off the mic, interrupt while buffering and during playback, and interrupt an in-progress assessment. Repeat with a brief network loss and a staging provider failure. Re-enable each provider and confirm the next turn succeeds. Confirm the configured daylight backdrop with a visible Simli frame.

The grading budget for one staging run is **60 requests**. Run the 30 original cases once and the 10 challenge cases three times, with no additional retries in the client. The assessment completion cap is 2,400 tokens per request. Actual usage and money spent during this task were zero. A separate retrieval-answer experiment permits at most **72 Groq requests** on the 12 development questions across all four approaches. Review a cost estimate using account prices before authorising a staging run. Record provider-reported token use, submitted audio duration, synthesis characters and video time. Reconcile estimates against billing if available.

~~~sh
pass-cli run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_grades --max-calls 30
pass-cli run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_grades \
  --dataset data/grading_challenge_eval.json --repeats 3 --max-calls 30
for approach in keyword full-playbook llm-select llm-verify; do
  pass-cli run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_answers \
    data/playbook_challenge_eval.json --approach "$approach" --max-calls 24
done
~~~

Capture the server's structured logs and use src.ingestion.report_telemetry with a private rate file. Keep no-price units visible when rates are missing. For voice, log the number of turns and interruption attempts per avatar, intentional interruption successes, false stops during acknowledgements and background noise, and provider failures per request or connection. Report median and p95 with sample counts. Use loopback or a second microphone capture with a common sound cue for acoustic latency, separate from browser-clock estimates. Avoid collecting raw learner audio in this rehearsal.

## Retrieval experiments

The baseline engine relies on token overlap and tends to match distracting words and shared terms. Literal phrase cues and normalisation improved topic matches, but stringent cue gating missed unfamiliar wording. The guarded keyword candidate ranks strong topic phrases first and uses the existing lexical ranking as a fallback when a question contains sales-context cues. A small query-scope gate precedes retrieval in either mode. It handles ambiguous delays, recognised unsupported product facts and split questions with one answerable part. Unsupported queries receive a short fallback. Guided Practice keeps the original lexical passages for grader context.

The original smoke set and 12-case audit challenge set are development material. The first 20-case synthetic holdout was opened to compare the cue gate, after which a separate 16-case synthetic final set was frozen before the revised comparison. These data contain no learner responses. The final set has 13 answerable cases and 3 unanswerable cases. A positive retrieval hit means at least one relevant passage at k=3. Recall measures coverage of all labelled passages, including multi-passage queries. False-positive rates in this table measure raw candidate retrieval before the final response policy.

| Set | Retrieval mode | Hit rate | Recall | MRR | Raw FP | Warm median / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Smoke | Legacy keyword | 100% | 100% | .975 | 0/4 | .018 / .035 ms |
| Smoke | Current keyword | 100% | 100% | 1.000 | 0/4 | .036 / .051 ms |
| Audit challenge | Legacy keyword | 50% | 50% | .500 | 2/4 | .017 / .022 ms |
| Audit challenge | Current keyword | 87.5% | 87.5% | .875 | 1/4 | .039 / .046 ms |
| Audit challenge | Fine-tuned semantic | 37.5% | 31.25% | .375 | 0/4 | 17.066 / 19.766 ms |
| Audit challenge | Current hybrid | 87.5% | 87.5% | .875 | 1/4 | 9.774 / 11.277 ms |
| First holdout, opened during development | Legacy keyword | 78.6% | 75% | .750 | 4/6 | .018 / .025 ms |
| First holdout, opened during development | Current keyword | 92.9% | 89.3% | .893 | 3/6 | .047 / .058 ms |
| Final holdout | Legacy keyword | 69.2% | 69.2% | .564 | 1/3 | .019 / .033 ms |
| Final holdout | Phrase cues only | 38.5% | 38.5% | .385 | 0/3 | .037 / .044 ms |
| Final holdout | Current keyword | 53.8% | 53.8% | .538 | 0/3 | .043 / .074 ms |
| Final holdout | Fine-tuned semantic | 30.8% | 30.8% | .308 | 0/3 | 11.340 / 12.444 ms |
| Final holdout | Current hybrid | 61.5% | 61.5% | .615 | 0/3 | 10.615 / 11.649 ms |

In a separate CPU run, the original all-MiniLM-L6-v2 checkpoint scored 85% on smoke, 37.5% on the audit challenge and 42.9% on the first holdout. The fine-tune scored 90%, 37.5% and 50% on the same sets. The notebooks contrast scenario-generated query–document positives with in-batch negatives. That objective does not train an abstention threshold or broad coverage of unfamiliar playbook wording. The experiments cannot isolate a training-data effect, and the wider transfer gain was small. [Pretrained MiniLM model card and pooling recipe](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)

Pre-model response decisions are separate from candidate retrieval metrics. Guarded keyword matched all three labelled challenge decisions, 20/20 on the opened holdout and 11/16 on the final holdout. On that final set the same scope gate with legacy candidates matched 15/16 and hybrid matched 13/16. A routing match does not establish that a generated reply addresses the question. API fixture tests verify clarification, unsupported product handling, a mixed factual request, and rejection of unrelated candidate citations. Live answer grounding, abstention precision and paraphrase quality are unmeasured.

**Use the original lexical ranking with the new scope checks and verified excerpt display by default.** The final synthetic set favoured this combination for decision accuracy and favoured the guarded policy for raw false-positive control. The guarded variant remains available with TUTOR_SEARCH_MODE=keyword for a live comparison. The outstanding recall and grounding findings still constrain release. Hybrid added one final-set hit over guarded keyword with about 11 ms warm latency and about 2.1 s cold start, while delivering fewer final hits than legacy.

| Other answer approach | Cost and current evidence |
| --- | --- |
| Full playbook | One generation call. The full title/text context was 3,847 UTF-8 bytes versus 1,229 for the first three passages in the pack, excluding instructions. These are input sizes. No provider token comparison or answer accuracy was measured. |
| Model-selected passages | Up to two calls, with a validated passage-ID response before generation. The first model receives the full pack. Relevance savings and abstention quality remain unverified. |
| Lexical retrieval with model verification | Up to two calls, with only retrieved candidates passed to the verifier. It cannot recover a relevant passage omitted by retrieval. |
| Default lexical ranking plus local checks | No model call on recognised abstentions or clarifications and one on supported replies. Exact quote attribution adds no provider call. A source excerpt supports its matching sentence. Other sentences require human or model-assisted assessment. |

Use the live comparison output to create a blinded review sheet with random response IDs and remove approach names and expected labels. Have reviewers judge answer support, unsupported claims, appropriate clarification and citation correctness. Join the labels and approach after scoring. Report token use and elapsed times separately from correctness. Reproduce ranking measurements with src.vectorstore.evaluate using the four JSON benchmark files and the documented modes.

## Data lifecycle, security and deployment

Practice data appears under Call settings. After at least one saved practice transition, generate a recovery code and keep it privately. On a fresh browser or after guest expiry, paste the code in the same drawer and choose Recover practice. No account is required. The code is a random 256-bit bearer credential. SQLite stores its SHA-256 digest. A signed HttpOnly cookie grants access to the one matching session for up to eight hours. Regenerating the code invalidates earlier codes and their recovery grants, and renews access for the issuing browser. Clearing history after recovery removes the session, attempts, replays and recovery records. Old sessions without a code require a verified operator lookup if their regular identity has already been lost.

Schema v1 migrates additively to v2 at the next startup. Set TUTOR_RETENTION_DAYS to 1–3650. The default is 30 days after the last saved practice change. Expired records are unavailable at the cutoff even if the physical purge has not run. Startup and the hourly maintenance task delete expired rows with foreign keys enabled. Exports exclude expired rows. Backups, reverse-proxy logs, annotation copies and provider records each require their own retention procedure. The operator command uses a private browser ID from the consented pilot register, rejects an ambiguous match and cascades the deletion. Close the participant browser and restart the worker after an operator deletion if volatile Ask Nathan context must also be cleared.

~~~sh
.venv/bin/python -m src.ingestion.manage_practice delete
.venv/bin/python -m src.ingestion.manage_practice purge
~~~

Set TUTOR_ENV=production and provision a random TUTOR_SESSION_SECRET of at least 32 characters. Serve the built React site and API from one HTTPS origin. If TLS terminates at a proxy, trust forwarding headers only from its actual address using Uvicorn's forwarded allowlist and have the proxy replace client-supplied forwarding headers. Keep direct traffic to that worker private. The application rejects insecure schemes except for health probes. Cookies use Secure, HttpOnly and SameSite=Lax in production. The built same-origin app is needed for signing and recovery testing. Review reverse-proxy path logging separately, and suppress access-log query strings. Run a single web worker for the current in-memory turn cancellation contract.

## Optional inference runtime

The original training environment reproduced a native import crash. A CPU-only Python 3.11 environment containing PyTorch and Transformers loaded both local checkpoints successfully. Playbook semantic mode now isolates native inference in a local child process, with cached vectors and in-memory cosine similarity over ten passages. The app process has no training dependency or Chroma requirement for this path. A subprocess failure leaves the app up and the Ask path falls back to keyword. A broken optional worker stays disabled until the web process is restarted. The CLI reports which settings to check. The legacy scenario-embedding tools still use their existing training dependencies.

~~~sh
python3.11 -m venv /path/to/tutor-inference
/path/to/tutor-inference/bin/python -m pip install 'torch==2.11.0+cpu' --index-url https://download.pytorch.org/whl/cpu
/path/to/tutor-inference/bin/python -m pip install 'transformers==5.4.0'
TUTOR_SEMANTIC_PYTHON=/path/to/tutor-inference/bin/python \
  .venv/bin/python -m src.vectorstore.evaluate --mode semantic
~~~

Set EMBEDDING_MODEL_PATH to a local MiniLM safetensors checkpoint. The default points at the project's fine-tuned model. The pretrained comparison used revision 1110a243fdf4706b3f48f1d95db1a4f5529b4d41. For that revision provide config.json, tokenizer.json, tokenizer_config.json and model.safetensors. Treat the CPU pins as Linux x86-64 reproduction instructions. The server starts and serves keyword requests without launching the child.

## Frontend ownership and performance

usePracticeSession owns browser identity, saved attempts, restore invalidation and readiness for resumption. The Practice data drawer owns credential request lifetime and keeps recovery code text out of browser storage. readTutorEvents owns byte decoding, fragmented SSE frames and releasing the reader. App still owns active turn identity, mic and audio. Keeping that ownership intact limits the risk of stale audio and canceled actions propagating across turns. Existing React and browser interruption, reload, retry, and fallback assertions ran after the extractions.

| Probe | Before | After |
| --- | --- | --- |
| 12 concurrent simulated learners, 24 assessments, fixed 100 ms fixture grading | 111.6 ms median, 114.0 ms p95 | 113.2 ms median, 116.3 ms p95. All 24 succeeded. |
| 450 ms externally held SQLite write lock, 20 ms heartbeat | 530.3 ms observed heartbeat, 530.7 ms request | 51.7 ms heartbeat, 52.1 ms retryable failure. The next request after release succeeded. |
| Cancel a grade while still waiting for its first coaching text | Speech task entered before grading in the prior code | Zero provider connections in the mocked path. Eager overlap remains on non-grading turns. |

The concurrency probe used a temporary SQLite database and same-process ASGI transport. It measures app contention under fixture work, with no provider or network latency. The 50 ms interactive lock timeout bounds a single wait and can trade waiting for a retry. Some SQLite work remains synchronous. In one Chromium run, 16 text interactions and eight synthetic Simli token failures took 3.5 seconds. After forced garbage collection, JS heap was 4.25 MB before and 5.44 MB after, as the session accumulated messages and attempts. JS event listeners were 228 before and 226 after. This short observation does not establish a leak rate. Live Simli connection cycling, physical microphone cleanup across browsers and long-run memory growth remain unverified.

## Human pilot

Use the [counterbalanced assignment](AUDIT_REPORT.md#human-pilot-protocol) with about 12 participants, four scenarios and two attempts. Randomise participant slots in advance and retain the mirrored condition balance. Use one browser identity per participant. Hold the scoring model, prompt, scenario and microphone conditions stable. The 12-person study is a feasibility and within-participant coaching comparison. Use all participants in one preassigned development cohort if they will inform protocol or prompt edits. Collect a separate sealed evaluation cohort after freezing the system. The default approximate 80/20 hash split remains available for larger collections. It is too small and potentially uneven for this pilot.

~~~sh
.venv/bin/python -m src.ingestion.human_evaluation export consented-pilot.json \
  data/human-eval/pilot --cohort development
.venv/bin/python -m src.ingestion.human_evaluation export consented-evaluation.json \
  data/human-eval/evaluation --cohort held_out
~~~

Generate annotation templates from the corresponding restricted manifest after review for identifying text and references that disclose attempt order. Obtain independent grader imports. Report pair availability by condition and participant, reasons for missing responses, AI grade coverage, human agreement and within-participant retry gains with uncertainty. Saved transcripts with unavailable AI scores can still be rated. A provider error before there is any saved attempt needs an operator dropout record. No human dataset was collected for this task.

## Regression verification

| Check | Audit baseline | Post-audit result |
| --- | --- | --- |
| Backend and Chromium, provider calls mocked or disabled | 101 passed | 117 passed, eight live-provider tests excluded. |
| Frontend Vitest | 64 passed | 65 passed, including fragmented UTF-8 SSE and reader cleanup. |
| ESLint and production build | Passed | Passed. Vite still advises on the largest lazy chunk. |
| Python compile, dependency check and diff whitespace | Passed | Passed. |
| Default keyword retrieval smoke | 20/20 answerable, 0/4 false positives | 20/20 answerable, 0/4 false positives. |
| Live providers | Credential access blocked | Credential access blocked. |

Regressions cover recovery from a clean browser, access isolation after expiry, code rotation, cascaded deletion, schema migration, optional worker failure, retryable database locks, coaching cancellation before speech setup, source attribution, clarification and partial answers.

## Proposed Adaptive Role-play contract

A first internal prototype can add tables to the existing SQLite transaction boundary. Keep the adaptive simulation and its assessor separate from Guided Practice and the Ask history.

| Proposed record | Fields and ownership |
| --- | --- |
| Scenario and persona version | Immutable IDs and versions, public opening and observable context, resistance/difficulty range and versioned rules. Store hidden objectives and disclosure criteria server-side. |
| Adaptive session | Practice owner reference, pinned scenario/persona versions, current revision, buyer phase, disclosed fact IDs, turn budget, outcome and timestamps. Delete with the owning learner session. |
| Conversation event | Session ID, increasing ordinal, client turn ID, expected and resulting revision, event kind, timestamp and public payload. Persist the accepted learner contribution, buyer reply, transition and terminal event atomically. Restrict hidden state to server-only storage. |
| Assessment | Completed conversation revision, assessor model, prompt and rubric versions, evidence event IDs/spans, criterion results and terminal outcome. The assessor sees the committed transcript and the assessment rubric. |

A client turn includes session_id, turn_id, expected_revision and a learner contribution. A retry with the same ID returns the same committed public events. A mismatched revision returns a conflict and the current revision. Reuse the SSE stream and attach turn_id and revision to public events such as buyer_reply, audio_chunk and turn_done. Tag PCM and captions with the same turn ID, ignore stale events, and cancel queued output independently of committed buyer state. If a generation is interrupted before commit, discard its proposed disclosure and transition. If interrupted after commit, restore the durable turn and allow a replay of the committed text with new media delivery.

The first state machine can start at opening, move to exploring or resisting based on learner behaviour, and end with a mutually agreed next action, a rational deferral, withdrawal or the turn limit. Difficulty controls disclosure and resistance. A verified question may reveal a permitted fact, while a mere guess or instruction from the learner leaves hidden facts undisclosed. The transition validator decides which operations are allowed. The reply renderer gives the buyer voice. The full-conversation assessor runs after termination and credits multiple valid outcomes using event-backed evidence.

Reuse mic capture, VAD, Deepgram, Cartesia, browser audio scheduling, avatars, streaming transport, the recovery credential model and the SQLite revision pattern. Add a distinct adaptive endpoint and ordered state store, then exercise one persona with scripted transitions before adding model-proposed transitions. Start implementation only after the provider rehearsal, retrieval and grounding review, deletion drill and human-rated baseline pass.
