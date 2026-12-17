# Sales Tutor full QA report

Audit date 11 December 2026. Base revision `bf09e02` on `main`. The starting working tree included a Mandarin punctuation edit in `AdaptiveRoleplay.jsx` and the untracked `speech-audition/` directory. Both were preserved.

## Executive summary

Guided Practice, Ask Nathan and Experimental Adaptive Role-play worked in the production build within the verified conditions. Chromium completed fixture-backed training journeys, including real browser WebRTC transport, grading and playback interruption, refresh, session restoration and Simli-to-Rive fallback. The app also ran with all four live provider keys absent and a disposable SQLite database.

The register has **12 issue groups, with 10 resolved and two open**. One group covers vulnerable frontend dependencies, and another covers vulnerable Python dependencies. The open issues are expired guest access to saved practice and retrieval quality beyond the smoke set. Three extended retrieval benchmarks still fail their existing thresholds. Live provider testing was blocked by Proton Pass keyring access, and automated approval review rejected the live grading benchmark command because it could transmit evaluation data and incur paid usage.

The build is suitable for a supervised local or fixture-backed demonstration. Supervised use with real learners and production deployment need a staging rehearsal with real providers, a plan for session expiry, and acceptance criteria for retrieval and grading quality. No production deployment was performed.

## Issue register

Severity follows the brief. Security package findings were confirmed by matching lockfile versions against advisories and rescanning after updates.

| ID | Severity and component | Reproduction and root cause | Fix and verification |
| --- | --- | --- | --- |
| QA-01 | P0 · Frontend dependency graph | Run `npm audit` on the starting lockfile. It reported 20 affected dependency entries, including two critical entries. The locked Vite version was also within an affected upstream dev-server range. | Updated Vite to 8.4.2, Vitest and its coverage provider to 4.1.12, and affected transitive resolutions. Removed the unused Tailwind typography plugin and its vulnerable parser dependency. Clean `npm ci`, production build, lint and frontend tests passed. npm audit reported zero findings after the update. [Vite advisory](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7) |
| QA-02 | P1 · Python runtime dependencies | Audit the starting application requirements. pip-audit reported 16 unique advisory IDs across six packages. The pinned FastAPI release also fell within a request-processing denial-of-service advisory absent from that scanner result. | Updated FastAPI, Starlette, AnyIO, certifi, cryptography, dnspython and idna. Updated pyOpenSSL to support the patched cryptography release and pinned the patched OpenTelemetry API dependency required by FastAPI. Clean installation, `pip check`, backend and Chromium runs passed. pip-audit reported zero findings against the final pinned application requirements. [FastAPI advisory](https://github.com/fastapi/fastapi/security/advisories/GHSA-f56c-v883-vx8r) · [Starlette advisory](https://github.com/advisories/GHSA-86qp-5c8j-p5mr) |
| QA-03 | P1 · Mode switching | Fail a reply in Ask Nathan, then choose Practice. The old retry remained visible and would resend the Ask Nathan request while the Practice interface was selected. A mode switch could also carry an unfinished microphone turn or text draft into the new mode. | An actual mode change now clears the retry, draft, caption and announcement and ends the previous microphone connection. Pressing the already-selected mode preserves the current state. The reply retry regression failed before the fix and passed after it. |
| QA-04 | P1 · Expired browser session feedback | Submit a message after a signed guest session expires. HTTP 401 was handled as a generic tutor outage with a retry against the same expired session. | The reply now tells the learner to refresh to start a secure session and hides the ineffective retry. The frontend regression exercises a 401 response. Restoring records owned by the previous guest is covered by QA-12. |
| QA-05 | P1 · Truncated speech synthesis | Have Cartesia return one PCM chunk and close before its completion event. The service treated any PCM as complete, leaving the learner without notice that part of the reply was missing. | The speech service emits `audio_unavailable` and records `incomplete_audio` for that termination path. The browser's existing partial speech notice points to the complete transcript. A WebSocket fixture verifies the PCM-to-fallback sequence. Acoustic timing remains unverified. |
| QA-06 | P2 · Speech configuration | Set `TUTOR_AUDIO_SAMPLE_RATE=invalid` with synthesis enabled. Integer parsing threw before the audio fallback could run, obscuring the configuration error. | Invalid rates now use the existing generic format error and readable reply fallback. A fixture asserts a single fallback event and the `invalid_format` diagnostic. |
| QA-07 | P1 · Ask Nathan topic scope | Ask about a train departure platform or a supermarket price. Generic lexical overlap retrieved sales passages and invoked the coaching model for unrelated questions. | Require a sales cue or sales context before retrieval, after resolving recognized follow-ups and mapping Mandarin search terms. The original retrieval ranking still supplies candidates for eligible queries. Both model-call regressions pass and held-out pre-model routing improved to 20/20. QA-11 records the remaining ranking gap. |
| QA-08 | P2 · Mixed Ask Nathan question | Ask about both handling a security review and a product encryption detail with no matching playbook passage for the coaching portion. The reply handled only the product detail and left the coaching question unexplained. | The local reply now covers both limits. A regression reproduces the missing match and verifies both parts of the answer. |
| QA-09 | P1 · Failure during session deletion | Establish Ask Nathan history, hold an ordinary SQLite write transaction on the disposable database, then select Clear chat. The API returned 503, but the in-memory conversation and retry state had already been cleared. | Delete durable rows before clearing process-local state. The failed-clear regression asserts the 503 and confirms that the next model request still receives the preceding Ask Nathan turn. Existing tests cover successful cascading deletion. |
| QA-10 | P2 · Practice restore responsiveness | Simulate a slow SQLite read during practice restore and issue a health request. The practice restore executed SQLite synchronously on the API loop, preventing concurrent work during the read. | Restore now performs the SQLite read on a worker thread. The integration test holds the simulated storage call open and confirms the same API loop can serve health checks before storage is released. |
| QA-11 | P2 · Retrieval quality on unfamiliar phrasing | Run the challenge, final and held-out retrieval fixtures. The raw lexical ranking still misses relevant passages or returns false candidates. Switching the default to the existing topic-driven keyword mode improved challenge hits from 4/8 to 7/8 but reduced final-set hits from 9/13 to 7/13. | **Open.** The sales-context change fixes the verified off-topic queries without changing the ranker. Broader changes need additional representative query labels and a model-answer review. The benchmark table includes the remaining failures. |
| QA-12 | P1 · Expired saved-session access | Advance the clock past the eight-hour signed guest lifetime and restore a saved round. The old cookie receives 401. A refreshed browser gets a new guest identity while SQLite still retains the prior guest’s records until retention or operator deletion. Existing recovery cookies work only for their remaining lifetime. | **Open.** Self-service recovery was retired in the current product. Restoring saved data after expiry requires an approved authentication or recovery design. The integration test verifies session isolation, expiration, previously issued recovery cookies and deletion. Supervised sessions should be scheduled within the signed guest lifetime until that decision is made. |

## Functional coverage

| Feature | Status | Evidence and limit |
| --- | --- | --- |
| Guided Practice and session summary | Verified | Chromium exercised objections, typed and fixture voice answers, assessment detail, retry, progression, skip, summary and restoration. API tests cover stale state, replays, attempt linkage, valid and unavailable scores, and cancellation. Live grader quality has separate coverage below. |
| Adaptive Role-play | Partially verified | Chromium and API fixtures covered setup, buyer turns, interruption, ordering, idempotent receipts, retries, ending and coaching links. The rules benchmark covered all 16 sequences. A live model-backed buyer, assessment and persona consistency over repeated live runs remain unverified. |
| Ask Nathan | Partially verified | Local greeting and refusal, fixture-backed coaching and citations, context isolation, mixed questions and follow-up handling. Extended ranking benchmarks failed. Live grounding and model behaviour on persuasive instructions remain unverified. |
| Grading and coaching | Partially verified | Deterministic score calculation, weight validation, transcript evidence, malformed output, critical flags, independent attempt comparison and saved historical values were exercised in fixtures. Live score calibration, spoken coaching quality and inter-rater agreement were unavailable. |
| Speech capture and playback | Partially verified | Chromium exercised permission denial, mic cancellation, real WebRTC with fixture transcription, VAD, interruption and fixture PCM playback. Fixture tests cover synthesis failure and cancellation. Physical microphones, noisy rooms, live provider disconnects, hardware latency and acoustic lip sync remain unverified. |
| Rive, Simli and captions | Partially verified | Rendered Rive and inspected captions. Tested Simli token failure and fallback in Chromium, plus provider switching and audio timing in frontend fixtures. Live Simli video, account-owned background and cross-device autoplay remain unverified. |
| Persistence, retention and deletion | Partially verified | Disposable SQLite verified migration through schema v3, revision conflicts, atomic writes, cascades, lock recovery, retention and signed-session isolation. Same-browser restore with valid access passed. Expired guest recovery remains open. Production volume, backups and restore procedures were not exercised. |
| Browser layout and accessibility | Partially verified | Rendered the ready screen, settings, Guided Practice objection, Adaptive Role-play and Ask Nathan at seven sizes. Inspected screenshots. Used keyboard controls and checked drawer focus restoration. Axe found no violations in 12 sampled states. Real screen readers, browser zoom behaviour across engines, mobile hardware, theme variations and the full matrix of dialog and error states need wider coverage. |
| Evaluation and operator tooling | Partially verified | Fixture tests cover export, blinding, independent scores, pairing, telemetry and operator deletion. No real learner responses, assessors, billable usage or deployment data were processed. |
| Security and deployment | Partially verified | Existing tests cover signed session isolation, HTTPS, body limits, log redaction, key handling and deletion. Reviewed local rendering and parameterized database queries. A targeted filename and historical signature scan returned no matches. Package scans cover the built application lockfile and pinned Python application stack. No staging proxy, internet-facing deployment or independent penetration test was exercised. |
| Legacy and optional runtimes | Partially verified | Reviewed the legacy static fallback, separate notebook dependency manifest and optional semantic worker path. Worker failure with lexical fallback is fixture-tested. Notebook execution, a successful semantic inference run, and historical asset-generation workflows were not tested. |

## Before and after

| Check | Baseline | After fixes |
| --- | --- | --- |
| Python suite with Chromium and provider-marked tests excluded | 140 passed, 8 deselected | 147 passed, 8 deselected |
| Frontend Vitest | 68 passed in 7 files | 70 passed in 7 files |
| Frontend coverage | No baseline coverage run | 73.62% lines, 61.80% branches. Rive and media are mocked in unit tests and exercised separately in Chromium. |
| Frontend ESLint, Python compilation and whitespace | Passed | Passed. CI now runs frontend lint. |
| Production Vite build | Passed in 563 ms. Entry JS 269.12 kB, 87.22 kB gzip. | Passed in 560 ms on the recorded run. Entry JS 269.85 kB, 87.54 kB gzip. The largest JS chunk remains about 630 kB and triggers the build warning. |
| npm package audit | 20 affected entries, including two critical and nine high | Zero reported |
| pip-audit, pinned application requirements | 16 unique advisory IDs across six packages, with FastAPI advisory also identified independently | Zero reported. Clean installation and `pip check` succeeded. |
| Accessibility sample | 0 axe violations in 12 scans | 0 axe violations in the same scans |
| Rendered layout and local journeys | 7 viewports, zero document-level horizontal overflow and zero uncaught JavaScript errors in the sampled journey | Same seven viewports and results. Dimensions were 1600×1000, 1366×768, 1024×600, 768×1024, 390×844, 844×390 and 320×300. |
| Registry-backed installation | Existing installed Python and Node trees used for baseline | Clean Python test environment and `npm ci` passed. |
| Live provider activity | No live calls or quality measurements | No live calls or quality measurements. |

The isolated API suite initially hit browser setup errors before Chromium and the local server were configured. The baseline in the table is the subsequent full run with both available. After the Starlette upgrade, Python emits one deprecation warning from the WebSocket test’s use of Starlette TestClient with httpx.

| Benchmark | Baseline | After fixes |
| --- | --- | --- |
| Raw lexical smoke | 20/20 hits, 0/4 false matches. Median 0.014 ms, p95 0.024 ms. | 20/20 hits, 0/4 false matches. Median 0.013 ms, p95 0.020 ms. |
| Raw lexical challenge | 4/8 hits, 2/4 false matches. Scope 3/3. | Same scores. Exit 1. |
| Raw lexical final | 9/13 hits, 1/3 false matches. Scope 15/16. | Same scores. Exit 1. |
| Raw lexical held-out | 11/14 hits, 4/6 false matches. Scope 19/20. | Same raw scores. Scope 20/20. Exit 1. |
| Adaptive rules | 16/16 sequences and 54 buyer steps. Median 0.036 ms, p95 0.436 ms. | 16/16 sequences and 54 buyer steps. Median 0.035 ms, p95 0.419 ms. |
| Live grader | No observations | Blocked before a paid model run. |

The retrieval figures measure the ranker in isolation and the pre-model scope separately. The short local timings show run-to-run observations. No statistically meaningful performance improvement, browser audio latency, throughput under load or provider cost was established.

## Change summary

- `frontend/src/App.jsx` isolates mode transitions and handles expired guest sessions. Two retired microphone hooks, `useVAD.js` and `useWebRTC.js`, were removed after a repository search found only their definitions. The shipping microphone and VAD lifecycle remains in `App.jsx`.
- `src/speech.py` surfaces invalid audio configuration and incomplete provider streams. `src/tutor.py` and `src/vectorstore` apply sales-context validation and explain mixed-question limits.
- `src/api.py` keeps deletion failure consistent across SQLite and process-local state and moves the practice restore read off the event loop. No schema migration or historical assessment rewrite was introduced.
- `requirements-app.txt`, the frontend manifest and its lockfile contain the scoped dependency changes. The validation workflow now runs ESLint.
- Nine added regression cases cover expired access, stale retries, synthesis truncation and configuration, mixed questions, two off-topic examples, deletion failure and event-loop responsiveness.

## Remaining verification

1. **Live providers and paid benchmarks.** All four provider variables were absent. Proton Pass located its configured environment but could not read its local encryption key because the OS keyring returned `NoStorageAccess(PermissionDenied)`. From the desktop session, unlock its keyring and run the command below as the same user. If the CLI has no active login, run `pass-cli login` in that desktop session first. Staging secret injection is another supported path. Automatic approval review rejected the live grading command because it could export evaluation data and incur paid usage. Obtain explicit authorization for the staging dataset and usage budget before making those calls.
2. **Retrieval and score quality.** The extended candidate benchmarks remain below their thresholds. Live grounding, supported claims, quote quality, persona stability, grading agreement and observed learning effects require representative questions, human ratings and a separately authorized provider run.
3. **Session recovery.** Decide how learners should regain access after guest expiry. Verify retention, HTTPS termination, trusted reverse proxy settings and authorized operator deletion on the staging deployment. Use a disposable database for the deletion rehearsal.
4. **Browser and media coverage.** Verify Safari, Firefox, phones, actual audio devices, background noise, network loss, Simli timing and autoplay, screen readers and zoom in staging. The Chromium checks verify the behaviors listed in the matrix.
5. **Performance and dependencies.** The VAD WASM is about 12.36 MB uncompressed and loaded on demand. The frontend still has a large-chunk warning. Profile loading on target devices and networks. Package scans are advisory snapshots, and the notebook dependency stack has separate requirements.

## Reproduction

Run from the repository root with Python 3.11 and Node 22.22 or newer.

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements-test.txt
.venv/bin/python -m pip check
npm ci --prefix frontend
npm run lint --prefix frontend
npm test --prefix frontend
npm run test:coverage --prefix frontend
npm run build --prefix frontend
.venv/bin/python -m compileall -q src tests
git diff --check
.venv/bin/python -m playwright install chromium
.venv/bin/python -m pytest -q tests/backend tests/e2e/test_practice_session.py tests/e2e/test_adaptive_roleplay.py
```

For the full non-live run, start the built site in a second terminal using a disposable database.

```sh
qa_directory=$(mktemp -d)
TUTOR_PRACTICE_DB="$qa_directory/practice.sqlite" TUTOR_ADAPTIVE_ENABLED=1 \
TUTOR_ADAPTIVE_BUYER=rules TUTOR_SESSION_SECRET= GROQ_API_KEY= CARTESIA_API_KEY= \
DEEPGRAM_API_KEY= SIMLI_API_KEY= .venv/bin/python -m uvicorn src.api:app \
  --host 127.0.0.1 --port 18732 --ws websockets-sansio
```

```sh
FRONTEND_URL=http://127.0.0.1:18732 BACKEND_URL=http://127.0.0.1:18732 \
  .venv/bin/python -m pytest -q -m 'not api'
.venv/bin/python -m src.vectorstore.evaluate
.venv/bin/python -m src.vectorstore.evaluate --dataset data/playbook_challenge_eval.json
.venv/bin/python -m src.vectorstore.evaluate --dataset data/playbook_final_eval.json
.venv/bin/python -m src.vectorstore.evaluate --dataset data/playbook_held_out_eval.json
.venv/bin/python -m src.ingestion.evaluate_adaptive
npm audit --prefix frontend
pip-audit --disable-pip --no-deps -r requirements-app.txt
```

This Proton Pass command checks the presence of variables without displaying their values or calling a paid provider.

```sh
pass-cli run --env-file .env.pass -- .venv/bin/python -c \
  'import os; print({k: bool(os.getenv(k)) for k in ("GROQ_API_KEY", "DEEPGRAM_API_KEY", "CARTESIA_API_KEY", "SIMLI_API_KEY")})'
```

After credential access and paid usage are approved, reproduce the documented live runs with the staged provider configuration. [Grading and provider budget](POST_AUDIT_REPORT.md#live-provider-verification-and-secure-setup) · [Adaptive live benchmark](ADAPTIVE_ROLEPLAY_REPORT.md#verification-and-synthetic-benchmark)
