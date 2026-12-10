# Sales Tutor website feature report

Sales Tutor is an avatar-led sales training website. Learners can practise a single objection, ask for playbook guidance, or run a multi-turn conversation with Nathan as a buyer. The same call stage supports typed responses, optional voice, captions and transcripts. Guided Practice and Ask Nathan are available in the standard build. Adaptive Role-play is experimental and appears when the deployment enables it.

## 1. Training modes at a glance

| Mode | Learner goal | What Nathan does | What the learner can review |
| --- | --- | --- | --- |
| **Practice** | Improve one objection-handling response at a time | Presents a fixed objection, assesses the response and coaches the next attempt | Competency scores when verified, feedback, evidence, retry comparisons, history and round summary |
| **Ask Nathan** | Get practical help with a sales question | Uses the sales playbook to answer, clarify or identify information that needs verification | Current chat, reply details and verified playbook excerpts when available |
| **Role-play** | Practise a sustained buyer conversation | Plays a fictional prospect, discloses information when appropriate and negotiates or declines a next step | Committed conversation, outcome, post-conversation coaching and links to relevant turns |

## 2. Guided Practice

### A complete practice round

1. Choose **Practice → Start practice**. Nathan presents the first objection and asks how you would respond.
2. Use the microphone or **Type a response**. **Read objection** opens the full prompt. Its drawer also offers **Skip scenario** before an answer is submitted.
3. After each submitted answer, Nathan gives a focused coaching response. The stage shows the current scenario and attempt number.
4. Choose **Retry objection** to repeat the objection, **Next scenario** to advance, or **Finish practice** on the last scenario. Recognised typed or spoken commands include “retry,” “continue,” and “end practice.”
5. Open **Practice summary** after finishing or ending the round. It counts completed, skipped and unfinished scenarios and lists recorded assessments.

### The ten standard scenarios

| # | Objection or situation | Skill focus |
| --- | --- | --- |
| 1 | A comparable offer costs half as much | Shift the cost discussion toward defensible value and return |
| 2 | The buyer asks how the product differs from Competitor X | Compare relevant, verified differences fairly |
| 3 | The buyer has no budget and asks to revisit in six months | Distinguish timing, available funds and urgency |
| 4 | The buyer needs their manager’s approval | Clarify the approval process and equip the internal sponsor |
| 5 | The buyer relies on a legacy tool and fears a painful migration | Identify disruption and propose a manageable transition |
| 6 | The buyer asks for a demo and has ten minutes | Establish enough context to make a short demo relevant |
| 7 | The buyer proposes a month-long trial | Agree on a baseline, success criteria and review |
| 8 | Security needs confirmation for every requirement by Friday | Clarify the request and verify claims before committing |
| 9 | The buyer asks for information and leaves follow-up open | Agree on relevant material and a useful next action |
| 10 | The buyer offers to sign this week for another 15% off | Explore the underlying constraint and negotiate a mutual trade |

The standard round follows the scenario bank’s order. Operators can configure a different subset and order for a pilot. A retry reuses the saved objection and its scenario requirements. [Guided Practice scenario bank](data/sales_scenarios.json)

### Scoring, coaching and comparison

| Competency | Default weight |
| --- | ---: |
| Acknowledgement | 15% |
| Objection diagnosis | 25% |
| Relevant and accurate response | 30% |
| Communication quality | 15% |
| Appropriate next step | 15% |

Each level uses behavioural anchors on a 0–4 scale. Nathan receives the current response, scenario requirements and relevant playbook material. The backend validates the assessment and transcript quotations, then calculates the weighted percentage. Usable coaching can be saved with the overall score marked unavailable when verification or evidence is insufficient. Assessments can flag unsupported claims, fabricated guarantees or misleading information with transcript evidence.

**Review feedback** opens strengths, the priority for improvement, a specific action to try, competency reasons and quotations, scenario requirements, applicable playbook guidance and the learner’s wording. When both grades qualify for comparison, the retry view shows the score change, changes by competency and evidence behind credited improvements. The retry is graded on its own response before comparison.

**Transcript → Practice history** lists up to 100 saved Guided Practice attempts, with the current round prioritised. **Resume practice** restores an in-progress round after reload. **View last round** opens a completed or ended round. Scores and feedback are retrieved from the saved record. [Guided Practice operations](docs/guided-practice.md)

## 3. Ask Nathan

**Ask Nathan** accepts open-ended typed or spoken sales questions. It can handle greetings, suggest wording for a sales conversation and use recent Ask turns to interpret follow-up questions.

| Playbook topics |
| --- |
| Price objections and return on investment |
| Budget versus timing |
| Fair competitor comparison |
| Internal approval |
| Migration risk |
| Discovery |
| Pilot design and success criteria |
| Security and procurement review |
| Follow-up |
| Negotiation of scope and terms |

The default retrieval mode uses lexical ranking with upfront scope checks. Recognised ambiguous questions can get a clarifying question. For account-specific prices, guarantees, certifications or other claims the playbook cannot establish, Nathan directs the learner to verify the information. A mixed question can get guidance for its supported portion. Questions without useful playbook matches receive a fallback.

**Reply details** explains how a response was handled. **Playbook sources** appears when Nathan repeats a verified sentence from the retrieved material. These excerpts support the matching sentences. Grounding of the rest of a generated reply still requires review. Ask context is temporary and scoped to Ask turns. [Sales playbook](data/sales_playbook.json) · [Retrieval and grounding evaluation](POST_AUDIT_REPORT.md#retrieval-experiments)

## 4. Experimental Adaptive Role-play

Set `TUTOR_ADAPTIVE_ENABLED=1` to show **Role-play**. Select a scenario and difficulty, read the briefing and start the conversation. Nathan plays a buyer with a professional role, business goal, constraints and concerns that emerge through dialogue. The stage shows the scenario and difficulty, with **Read briefing** available during the conversation.

### Scenarios and possible outcomes

| Scenario | Buyer context | Constructive outcomes |
| --- | --- | --- |
| **Make the case for a higher price** | An operations director needs to justify spending more on a workflow tool | Review a business case, involve finance, or agree what evidence to gather |
| **Displace an incumbent carefully** | An IT service delivery manager needs to protect an active dispatch workflow | Arrange a technical comparison, explore a contained pilot, or establish a reason to reconsider |
| **Find a workable time to move** | A head of operations faces a service handover and internal approval requirements | Agree to a dated follow-up, establish the approval path, or arrange an exploratory discussion |

| Difficulty | Buyer behaviour | Reply limit |
| --- | --- | ---: |
| **Beginner** | Clearer opening, two active concerns, easier initial discovery and more tolerance for imperfect wording | 6 |
| **Intermediate** | Three concerns, relevant clarification and a credible next step | 8 |
| **Advanced** | Three concerns, more selective disclosure, greater starting resistance and stronger challenges to unsupported claims | 10 |

Nathan can disclose a fact, revisit an unresolved issue, challenge an unsupported claim, become more receptive, accept a next step or decline. The backend determines which replies and changes are allowed and validates the model’s choice before committing the learner turn and buyer reply. Interrupting a committed reply stops its audio while leaving the accepted turn in the conversation. Learners see the public dialogue and outcome. Buyer rules and internal state stay on the server.

The conversation can finish naturally, at the reply limit, or through **End conversation** or “end this role-play.” Technical failures preserve the last accepted turn and offer a recovery path. After termination, Nathan switches to coach. A separate assessment uses the committed conversation and covers discovery, objection diagnosis, listening and adaptability, value articulation, accuracy and trust, and next-step commitment. Unobserved competencies are labelled in the review. A total requires at least two learner replies and three observed competencies.

**Review coaching** shows the outcome, overall assessment, strengths, missed opportunities, an action to try next and competency details. Evidence buttons open the cited transcript turns. **Retry scenario** starts a new conversation with the same scenario version and difficulty. The browser restores the latest saved role-play. An older conversation can be retrieved by ID through the session API.

A normal model-backed buyer turn requires Groq. `TUTOR_ADAPTIVE_BUYER=rules` provides a scripted local preview. Conversation assessment still requires Groq when there are learner responses. [Adaptive implementation, behaviour benchmark and live test instructions](ADAPTIVE_ROLEPLAY_REPORT.md)

## 5. Call stage, voice and accessibility

| Control or feature | What it does |
| --- | --- |
| **Nathan’s call stage** | Keeps the avatar central and shows activity such as connecting, listening, speaking, evaluating or coaching |
| **Turn mic on / off** | Requests browser microphone permission and sends spoken input for transcription |
| **Type a response** | Opens the keyboard composer. Enter sends, Shift+Enter adds a new line and Escape closes it |
| **Spoken replies** | Mutes or unmutes Nathan independently of the learner’s microphone |
| **Captions** | Controls subtitle display. Live learner speech and Nathan’s replies are labelled separately |
| **Stop reply / Cancel reply** | Stops playback or cancels generation. Speaking over a reply can also interrupt playback when the microphone is enabled |
| **Retry reply** | Reissues a recoverable failed reply with its original turn ID |
| **Transcript** | Opens a scrollable record with speaker labels and access to details, sources or saved practice history as applicable |
| **Animated** | Uses the default Rive avatar, driven by browser playback |
| **Photorealistic** | Requests Simli video when Simli and Cartesia are configured. A playback prompt can appear if the browser blocks autoplay |
| **Video avatar** | Selects Daniel or Mei and pairs the chosen face with its Cartesia voice |
| **Conversation language** | Selects English or Mandarin for dialogue, microphone transcription, and spoken replies |
| **Dark mode / Light mode** | Changes the theme and remembers the choice in the browser |
| **Clear chat** | Opens a confirmation to delete the current session’s history |

Voice input uses browser voice activity detection, a WebRTC microphone connection and Deepgram transcription. Cartesia generates English or Mandarin speech and timing cues. The browser schedules the audio it plays. In Simli mode a derived 16 kHz feed drives lip-sync while the remote audio track remains muted. A failed or expired video session falls back to Rive. Text remains available when speech synthesis or microphone access is unavailable. Guided Practice and Ask Nathan accept up to 4,000 characters per text message. Adaptive Role-play limits learner replies to 1,500 characters.

The interface supports responsive layouts, named controls, live status announcements, keyboard focus management, Escape to close drawers and reduced-motion preferences. Longer readable role-play captions link to the transcript. Chromium checks covered desktop and narrow mobile layouts. Formal screen-reader coverage, broad browser and device testing, and physical playback timing still need verification. [Voice and accessibility audit](AUDIT_REPORT.md#functional-assessment) · [Adaptive browser checks](ADAPTIVE_ROLEPLAY_REPORT.md#verification-and-synthetic-benchmark)

## 6. Saved data and deletion

- **Saved practice** uses SQLite for Guided Practice rounds and attempts, Adaptive Role-play sessions and events, assessments, and turn receipts used to prevent duplicate writes. The browser keeps a pseudonymous session ID. Ask Nathan history lives in server memory.
- **Resuming practice** uses browser storage and valid access to the original session. The Practice data menu and recovery-code endpoints have been retired.
- **Clear chat → Delete history** clears the current session and its related attempts and role-play events. An authorised operator can delete the session using the maintenance CLI and the private pilot browser ID.
- **Retention** defaults to 30 days after the last saved practice change. Operators can configure `TUTOR_RETENTION_DAYS`. Expired records become inaccessible and are removed by maintenance. Backups, logs and exports have their own retention procedures.
- **Production safeguards** include signed guest cookies, HTTPS enforcement, request limits and redaction of session identifiers in application logs. Deployments configure their own proxy logging and access controls. [Storage, retention and deletion operations](docs/guided-practice.md#practice-data-and-migration)

| Provider | Data it receives |
| --- | --- |
| **Deepgram** | Microphone audio during voice transcription |
| **Groq** | Relevant text and context for Ask replies, Guided Practice assessment, role-play simulation or conversation assessment |
| **Cartesia** | Nathan’s reply text, which can include coaching excerpts |
| **Simli** | Audio derived from Nathan’s reply and the avatar session configuration |

The practice database stores transcripts and assessments. Provider-side retention and data residency depend on the deployment’s accounts and remain unverified. [Privacy and deployment review](AUDIT_REPORT.md#privacy-and-deployment-review)

## 7. Deployment and operator capabilities

| Capability | Operator use |
| --- | --- |
| **Configuration checks** | `/healthz` checks that the app responds. `/readyz` reports which provider settings are present |
| **Provider settings** | Configure `GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY` and `SIMLI_API_KEY` according to the deployed features |
| **Role-play controls** | Enable the experimental tab, choose a scripted or Groq buyer, and configure independent buyer and assessment models |
| **Avatar settings** | Configure Simli faces, their language-specific Cartesia voices and an account-owned background. Rive is the default |
| **Scenario and rubric settings** | Maintain versioned scenario code or data. Guided Practice supports custom competency weights and scenario ordering |
| **Feedback comparison** | Supervised pilots can assign ordinary feedback or targeted coaching for Guided Practice |
| **Human evaluation** | Guided Practice CLI tools support consent-based exports, blinded grader templates, independent rating imports, agreement statistics and paired retry comparisons |
| **Benchmarks and telemetry** | Offline retrieval and role-play benchmarks, budgeted live grading and answer comparisons, and telemetry analysis for generation, browser audio, interruptions, usage and cost estimates |
| **Maintenance** | Configurable SQLite location, schema migration, authorised deletion and expiry purge |

The React website uses FastAPI endpoints for streamed chat and audio, voice setup, saved sessions and avatar configuration. The site can show Guided Practice objections and handle some local Ask Nathan replies without credentials. Live Guided Practice grading and generated Ask Nathan coaching require Groq. Keyword retrieval is the default for Ask Nathan. Mandarin queries use mapped sales terms to search the English playbook. Optional semantic and hybrid retrieval use an isolated local inference worker with keyword fallback. The human evaluation and maintenance tools run through operator commands. [Project setup and configuration](README.md) · [Human evaluation and telemetry](docs/guided-practice.md)

## 8. Verification and known limits

| Check | Result |
| --- | --- |
| Backend and Chromium regression | 138 passed in the fixture run. Eight provider-marked cases were excluded |
| Frontend regression | 68 passed |
| ESLint and production build | Passed |
| Default keyword retrieval smoke benchmark | 20 of 20 answerable questions found a relevant result at k=3. Zero of four unsupported cases returned a candidate |
| Adaptive synthetic benchmark | All 16 sequences passed, covering 54 buyer steps, one explicit stop and all nine successful outcome paths |

The browser suite exercised Guided Practice, Ask Nathan, role-play resumption and coaching, keyboard and mobile controls, role-play interruption, Mandarin practice resumption and Simli-to-Rive fallback using fixture providers. Frontend tests verified the avatar switch, microphone reconnection, and the selected language and profile sent with the next reply. Both deterministic benchmarks passed.

Live provider reliability, live grading agreement, acoustic latency, operating costs and learning effectiveness remain unverified. Retrieval has weaker coverage on unfamiliar questions than on the smoke set. Adaptive Role-play remains experimental. [Adaptive verification](ADAPTIVE_ROLEPLAY_REPORT.md#verification-and-synthetic-benchmark) · [Post-audit evidence and live setup](POST_AUDIT_REPORT.md)
