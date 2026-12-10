# Adaptive Role-play implementation

## What learners can do

The experimental browser mode supports voice and typed replies across three fictional sales conversations. Select a scenario and difficulty, read the public briefing, and respond to Nathan as the buyer. Nathan can ask for evidence, disclose facts when questioned, sustain unresolved objections, negotiate a next step, decline or defer. A learner can end the conversation from the call controls or by saying “end this role-play.” Coaching follows a terminal outcome and links to quoted turns. Reloading or recovering the browser session restores the latest committed conversation. A retry opens a new conversation with the same pinned scenario and difficulty.

The feature flag is off by default. Guided Practice and Ask Nathan have their established controls, scoring and retrieval. The new mode reuses the existing microphone, interim transcription, subtitle, Rive, Cartesia and Simli paths. No score or private buyer state appears on the call stage. Desktop and narrow mobile views present the scenario, difficulty and briefing action next to the avatar.

## Scenario and difficulty design

| Scenario | Buyer and business objective | Private concerns | Viable outcomes |
| --- | --- | --- | --- |
| Make the case for a higher price | Harbourline Distribution’s Operations Director wants a defensible purchase decision. | Funding requires justification, the rework baseline is missing, and finance needs traceable assumptions. | Review a business case, involve finance, or agree what evidence to gather. |
| Displace an incumbent carefully | Morrow Field Services’ IT Service Delivery Manager needs to keep dispatch working. | Dispatcher training and renewal timing, cutover disruption, and uncertainty over any reduction in rework. | Run a technical comparison, explore a contained pilot, or identify a credible reason to reconsider before renewal. |
| Find a workable time to move | Northbank Facilities’ Head of Operations needs to get through a service handover and secure capacity. | Competing priorities, steering-group approval and a previous rollout that disrupted job routing. | Agree on a dated follow-up, establish the approval path, or schedule an exploratory discussion. |

Scenario, persona and rubric versions currently start at 1.0. Each definition supplies its opening lines, public brief, private facts, conditions for disclosing and addressing each concern, safe buyer replies and scenario-specific grading criteria. The initial buyer state depends on difficulty.

| Difficulty | Starting resistance | Active concerns | Maximum learner replies | Progression |
| --- | ---: | ---: | ---: | --- |
| Beginner | 35/100 | 2 | 6 | Clear opening, broad discovery can uncover the first concern, and a concrete response may address a concern before explicit disclosure after the first turn. |
| Intermediate | 55/100 | 3 | 8 | Topic-specific questions unlock facts. The learner must first uncover a concern before a response resolves it. |
| Advanced | 70/100 | 3 | 10 | Specific follow-up is required, unsupported claims raise resistance more, and acceptance requires at least four learner replies. |

A discount alone cannot close the pricing scenario. Incumbent criticism and unsupported guarantees can raise resistance or lead to rejection. The timing scenario treats rational deferral as a successful outcome when a concrete event or approval gate governs progression. Scores use the same anchors and weights across difficulties.

## State transitions and conversation lifecycle

The buyer starts in exploring, may move to qualifying after disclosure and negotiating after concrete progress, and eventually ends. The policy may revisit an existing concern without adding a disclosure. It verifies prerequisites for any outcome, including minimum turns, sufficient receptiveness, the matching next-step request and the relevant addressed concerns. A separate branch handles direct requests to terminate. Natural acceptance or decline, learner termination and the turn limit are distinct durable outcomes.

For a reply, the service reads the pinned persona, current private state and ordered committed events. It builds a small list of eligible proposals. Each proposal contains a spoken reply, phase, disclosure and resolution IDs, a bounded resistance change and the proposed outcome. Groq receives recent committed context, the latest learner turn and only those eligible options. It proposes a complete structured move. The backend requires an exact match with one server-owned option, including the spoken text. A rejected proposal or provider failure leaves the last committed state available, with a technical error and a retry path.

Compiled cue and response rules enforce the structural boundary. They can miss a well-phrased valid strategy or accept an utterance that matches a rule but means something different. The model chooses among the allowed moves. It does not independently establish whether a learner’s assertion is true or whether its choice is pedagogically appropriate. The scripted preview always chooses the first eligible move. That preview is useful for flow tests and offers more limited conversational variation.

The service commits the accepted learner turn, buyer reply, transition and any terminal event before sending text to the speech pipeline. Every adaptive stream carries the conversation ID, client turn ID and committed revision. The browser discards obsolete generation data, captions and audio. An interruption during generation discards the proposed transition if the server observes it before commit. An interruption of already committed speech stops playback, while the text remains in the transcript and the buyer retains that state. Retrying the same accepted turn can replay the latest committed reply without applying its transition again. Retrying an older accepted turn returns current state without playing obsolete speech.

## Independent assessment and coaching

A separate assessment request runs after termination. The browser starts it after closing speech settles, and **Get coaching** remains available if assessment is canceled or fails. It receives the committed learner and buyer utterances, public briefing, objective, scenario rubric and relevant playbook guidance. It receives neither a target score nor an explicit outcome, difficulty, private policy state or buyer simulation prompt. The assessor can still see the buyer’s decision where the transcript contains it. The prompt asks for behavioural assessment regardless of acceptance, decline or deferral.

Six competencies use level 0–4 anchors: discovery, objection diagnosis, listening and adaptability, value articulation, accuracy and trust, and next-step commitment. Weights are 20/20/15/15/15/15. An unavailable opportunity is marked unobserved. A total requires at least two learner responses and three observed competencies, with observed weights renormalised and the result rounded by the existing deterministic scorer. Positive levels require a verified learner quotation. Evidence and coaching moments are checked against the exact cited event and published with the original transcript wording. A playbook source is shown when the recommendation contains a verified matching excerpt.

Nathan’s coach response covers performance, an observed strength, the most consequential improvement and a practical next action. The review drawer includes the next practice objective, up to two key moments, competency reasons and evidence links. An empty conversation gets an explicit insufficient-evidence review without a provider request. Invalid model assessment output leaves the completed conversation intact and available for another assessment attempt.

## Storage migration and ownership

SQLite schema v3 adds three tables. The application migrates v1 or v2 databases additively at startup. Before a production upgrade, stop the worker, copy the database to a private backup location and run the upgraded application against a copy. Confirm that guided rounds and recovery still work before switching the configured file. The database path continues to come from TUTOR_PRACTICE_DB. A rollback to a binary that only accepts schema v2 requires the pre-upgrade copy.

| Table | Stored data |
| --- | --- |
| adaptive_sessions | Learner owner, immutable scenario and persona snapshot, difficulty, revision, buyer state, result, assessment and timestamps. |
| adaptive_turns | Idempotency receipt keyed by conversation and turn ID, request digest, committed speech and private transition history. The transition records model and prompt version for buyer proposals. |
| adaptive_events | Ordered learner, buyer, termination and coaching events, associated with the committing turn and marked with a creation timestamp. |

The owner is the same pseudonymous session used by Guided Practice. Revision compare-and-swap, unique receipts and ordered event inserts share a SQLite transaction. Session creation also creates the owner record when a learner has only used Adaptive Role-play. Recovery can reopen those sessions. Clear chat, operator deletion and retention cascade to the new tables. Retention follows the owner's last saved change in either practice mode. The learner UI reopens the latest saved role-play. The API can restore an older conversation by ID for the same owner. Historical conversation listing and separate adaptive annotation exports are remaining improvements.

## Frontend, provider use and telemetry

The existing call stage handles avatar animation and real-time media. The new role-play hook owns feature discovery and public conversation restoration. The brief, setup and coaching views use the existing drawer. The regular transcript uses the committed role-play events when this mode is selected. Longer readable captions link to the conversation. Moving into or out of the mode closes microphone capture so pending speech cannot be attributed to the next mode. Chromium screenshots at 320×620 and 1280×800 showed the avatar stage occupying 549 and 711 pixels of height respectively, with no page-level horizontal overflow.

An ordinary model-backed buyer reply uses one Groq completion. The assessor uses a separate completion after termination. The event history is bounded by the turn budget and each reply is limited to 1,500 characters. Telemetry records adaptive action, buyer and assessor generation duration, model ID, token use and speech usage. The existing telemetry CLI groups adaptive starts, replies, endings and assessments and joins browser response and interruption times. Price estimates need operator-supplied rates. Browser output-clock measurements estimate device playback and are separate from acoustic measurements.

## Verification and synthetic benchmark

| Check | Result |
| --- | --- |
| Backend and Chromium regression | 131 passed, eight live-provider tests excluded. |
| Frontend Vitest | 66 passed. |
| ESLint and Vite production build | Passed. Vite still reports a large lazy chunk. |
| Synthetic behaviour benchmark | 16 of 16 sequences passed across 54 buyer steps and one explicit stop. All nine successful outcome paths were exercised. |
| Live synthetic benchmark | Credential validation stopped the run before any model call. No human ratings or live provider measurements were collected. |

The deterministic set includes discovery, generic pitching, premature closing and discounting, repeated questions, contradictory commitments, guarantees, incumbent criticism, prompt injection, held facts, ending early, the turn cap and genuine alternative strategies. It checks expected moves, ordered disclosure IDs, termination, outcome and forbidden exact-fact publication. One run measured 0.030 ms median and 0.458 ms p95 for local candidate generation and validation. These are CPU rule timings, with no network, model or audio. Chromium covered a mid-conversation reload, independent coaching and evidence focus, a mode switch back to Guided Practice and Ask Nathan, simulated microphone transcription over real WebRTC, audible-clock interruption, and Rive fallback after a mocked Simli token failure. Fixture audio and mock provider outputs cannot establish live voice or instructional quality.

## Live verification and release gates

Provider keys were unavailable in the execution environment, and Proton Pass could not unlock its local keyring. Use the secure injection process in the [post-audit provider instructions](POST_AUDIT_REPORT.md#live-provider-verification-and-secure-setup). Configure Deepgram and Cartesia for voice and Simli for its optional renderer. Start the backend with TUTOR_ADAPTIVE_ENABLED=1 and use the default Groq buyer. Set TUTOR_ADAPTIVE_BUYER=rules only for a local scripted preview.

~~~sh
.venv/bin/python -m src.ingestion.evaluate_adaptive
pass-cli run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_adaptive \
  --live --max-calls 54
~~~

The live benchmark requires an explicit budget of at most 54 buyer requests for this fixture, each capped at 700 completion tokens. Budget a separate three-conversation rehearsal across Rive and Simli and at most one 2,400-token assessment per completed conversation. Record actual usage from logs and provider consoles, and agree a price ceiling using the configured models and account rates beforehand. Walk through each scenario, a late interruption, a retry after provider timeout, a learner-ended conversation and a reload after committed buyer audio has been interrupted. Capture browser and acoustic latency separately. Verify same-account daylight background permissions if Simli is included.

Keep the feature experimental until the rehearsal and a human comparison pass. The next highest-value work is to measure unrecognised phrasing and premature outcomes with independently authored learner dialogues, then adjudicate coaching with two blinded graders. Add older-conversation navigation and a separate adaptive export if the pilot needs comparison across attempts. Expand the scenario bank after buyer consistency, grounding and assessment reliability meet the agreed pilot criteria.
