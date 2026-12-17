# Sales Tutor — Assessment reliability and adaptive dialogue

15–16 December 2026 · Singapore

## Release status

Adaptive-Assessor-5 produced a verified score on the saved weak conversation after its first live request was rejected. The successful review still praised an unsupported promise. None of the four live Guided-6 smoke cases received a verified score. Guided-6.1 and Assessor-5.1 address the observed evidence and coaching defects. A separate five-call retest is approved. [Guided-6 smoke](live-phase2-benchmarks.jbIhrw8F/guided-6-app-smoke-results.json) · [Successful Assessor-5 replay](live-phase2-benchmarks.jbIhrw8F/assessor-5-diagnostic-2026-12-16.json)

## Assessment verification

| Measure | Guided-5 full live baseline | Guided-6 live smoke |
| --- | --- | --- |
| Verified score | 34/60 (56.7%) | 0/4 |
| Legitimate insufficient evidence | 3/60 (5.0%) | 0/4 |
| Valid assessment outcome, including insufficient evidence | 37/60 (61.7%) | 0/3 successful provider responses |
| Rejected after a successful provider response | 23/60 (38.3%) | 3/4 attempts, all due to missing evidence for positive levels |
| Unverified quotes recorded | 15/60, a subset of invalid outcomes | None recorded across the four attempts. Evidence IDs were missing in three cases. |
| Provider failures | 0/60 | 1/4 attempts, provider schema rejection |

The original benchmark scored 12/30 and met its legacy label range on six valid runs. The challenge scored 22/30, with 19 in range. Eight challenge cases had at least two scores. Five tied on the repeats and three varied by 4, 9 or 10 points. The model resisted the instruction to award a perfect score. Classification of explicit guarantees and unsupported claims varied across the security and discount cases. The older reports cannot isolate structural failures from evidence failures with a complete exclusive breakdown. [Original benchmark](live-phase2-benchmarks.jbIhrw8F/paced/grading-original.json) · [Challenge benchmark](live-phase2-benchmarks.jbIhrw8F/paced/grading-challenge.json)

Guided-6 assigns IDs to contiguous excerpts of the learner’s recorded answer. The strict-output schema for supported GPT-OSS models restricts criterion and critical-error evidence to those IDs. The backend resolves the exact original text, checks competency coverage and levels, and computes the weighted score. Adaptive-Assessor-5 limits competency evidence to learner IDs and allows buyer excerpts for standalone coaching moments. Its verifier checks the stored turn, speaker, excerpt, competency names and evidence level. Missing opportunity remains separate from failed validation. Existing persisted reviews retain their recorded prompt and rubric versions. [Guided grader](src/llm/tutor.py) · [Adaptive assessor](src/adaptive/assessment.py) · [Rubric](src/rubric.py)

The four Guided-6 responses ran via the normal app sequence on new synthetic sessions. Three returned positive levels with missing evidence. The weak legacy answer received positive discovery and next-step levels while the reasons explicitly said those actions were absent. The two strong cases returned positive communication and next-step levels without IDs despite identifying relevant behaviour. The provider schema allowed a null evidence value independently of level, while the app correctly required evidence for every positive level. Guided-6.1 now encodes separate zero and positive branches in the provider schema. The app still applies the same local verification. The security case returned Groq HTTP 400 with `json_validate_failed`, a JSON object and a `maxLength` violation independently confirmed as `string_too_long` by local validation. Guided-6.1 asks for shorter text than the existing field limits so it has headroom without relaxing validation.

The four Guided-6 attempts took a median **2.18 s** and a 95th percentile of **2.78 s** measured end to end. Three metered replies reported **5,811 input and 2,295 completion tokens**, estimated at **US$0.00355** at published rates. The same four cases cannot support a reliability-rate comparison against the 60-call Guided-5 benchmark. The engineering target remains 95% valid outcomes on successful provider responses in the matched grading run. [Guided-6 smoke details](live-phase2-benchmarks.jbIhrw8F/guided-6-app-smoke-results.json)

Assessor-4 stored three of four replay reviews. The weak incumbent case cited a buyer turn for a learner competency and was rejected. On Assessor-5, a fixture with that wrong-role reference is still rejected by the app even if the provider sends it. The version and stored weak conversation were previously confirmed on the running worker. The historical Assessor-5 live replay ended before Groq returned a model response.

The 16 December worker advertised `adaptive-assessor-5` before the first replay. That request took 2,078 ms end to end and returned a Groq `BadRequestError` with no reported token usage. The app returned an error event and preserved the transcript. The old worker exposed only the exception class, leaving the exact subtype unknown. The separately approved diagnostic replay ran the same strict contract on a worker with richer error reporting. It returned a verified **8/100** in **2,483 ms**, including **2,462 ms** for the assessment. Groq reported **1,867 input and 885 completion tokens**, including 367 reasoning tokens. The public-rate estimate for that successful reply is about **US$0.00124**. The observed rejection did not recur and its precise cause remains open. [First attempt](live-phase2-benchmarks.jbIhrw8F/assessor-5-smoke-2026-12-16.json) · [Successful replay](live-phase2-benchmarks.jbIhrw8F/assessor-5-diagnostic-2026-12-16.json) · [Groq model pricing](https://console.groq.com/docs/model/openai/gpt-oss-120b)

All competency citations matched the exact learner turns. A separate coaching moment cited the buyer's question, as the contract permits. Recalculating the total using the stated rubric weights returned 8. The review correctly identified the unsupported guarantee and competitor accusation, then praised offering a risk-free promise in its strength field. Assessor-5.1 instructs the model to recognise only separable supported skills and removes a strength when its only credited evidence repeats the unsupported behaviour. Reprocessing the captured response with that guard removes the praise and preserves the score of 8. A regression also covers a mixed response with an independently evidenced strength. The recommendation paraphrased applicable competitor-comparison guidance and showed no citation under the complete-quotation policy. Live results for Assessor-5.1 are pending.

Guided Practice continues to offer coaching-only recovery when verified scoring fails. Adaptive Role-play retains **Get coaching** and the saved transcript. A repair request would add a provider round trip and could introduce new semantic errors. No repair trial demonstrated enough benefit to introduce an automatic retry. The current diagnostics identify format, evidence and provider errors so a future repair experiment can restrict its scope and count every attempt.

## Coaching quality

The live baseline repeatedly recommended techniques the learner had already used. A concise migration plan scored 93 on all three challenge repeats and still drew suggestions to mention onboarding, automated scripts or a customer example before verifying availability. The strong pricing fixture drew repeat acknowledgement advice in one repeat. The side-by-side comparison was credited while the coach still suggested named features as if they were required. These failures can coexist with valid evidence and a high numeric score. [Challenge feedback](live-phase2-benchmarks.jbIhrw8F/paced/grading-challenge.json)

The Guided-6 migration smoke returned the same problem in its coaching fallback. It described the missing case study as a weakness and recommended confirming support and giving a similar customer case. The legacy scenario suggests those tactics without verifying their availability. Guided-6.1 tells the model to treat rubric suggestions as conditional and assess only substantiated facts or appropriately qualified options. It also clarifies that a specific guarantee can be expressed as a noun, which matters because the legacy pricing smoke classified the 99.99% uptime guarantee solely as an unsupported claim. [Guided-6 grading and advice](live-phase2-benchmarks.jbIhrw8F/guided-6-app-smoke-results.json)

Guided-6 keeps the assessment and coaching fields separate within one provider request. The prompt asks for an evidenced strength, a concrete missed behaviour where one exists, and one next action that addresses that behaviour. It tells the model to recognise a completed behaviour before suggesting an extension, distinguish an explicit unverified promise from a factual claim, and require verification before recommending a product capability or reference as available. Fixture tests verify that a strong response can keep the weakness field empty. Live adherence to the coaching instructions still needs review. A valid citation or quotation establishes where the words came from. A reviewer must also judge whether those words support the advice.

The [coaching benchmark](data/coaching_quality_eval.json) contains nine synthetic cases spanning mastery, unfamiliar wording, concise effectiveness, partial discovery, negotiation authority, guarantees, contradictory claims, unverified capabilities and mixed performance. The [baseline worksheet](live-phase2-benchmarks.jbIhrw8F/coaching-baseline/worksheet.json) contains 18 archived Guided-5 feedback samples from six matching cases. Three newly authored cases have no model feedback yet. Reviewers rate factual accuracy, evidence relevance, specificity, actionability, redundancy, proportionality, playbook grounding and capability verification. Scores and verification flags stay in the separate [review key](live-phase2-benchmarks.jbIhrw8F/coaching-baseline/key.json). No human ratings have been collected.

To recreate the worksheet or add future captured results to a new review pack:

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
.venv/bin/python -m src.ingestion.evaluate_coaching "$batch/coaching-review-next" \
  "$batch/paced/grading-challenge.json"
```

## Constrained buyer dialogue

Set `TUTOR_ADAPTIVE_DIALOGUE=constrained` on a test backend to exercise the English renderer. The existing policy selects and checks the buyer action and computes the next state first. The renderer receives the action family, public role and organisation, recent public history, the latest learner statement, and wording already authorised for the reply. Undisclosed facts, internal resistance and outcome controls stay outside this request. Explicit disclosures, endings, successful outcomes and Mandarin replies use the scripted wording.

The model composes an approved reaction and follow-up around a server-preserved objection. The follow-up choices can address a concrete claim such as zero downtime or a guarantee about uptime. The server removes recently used reactions where possible and rules out full replies it has already spoken. It validates both selected clauses before the existing transaction commits the public reply with the original policy state. Invalid output, unavailable providers and a four-second render deadline return the authorised script. Interrupted turns still leave the prior revision intact, and duplicate turn receipts return the already committed wording. [Renderer](src/adaptive/dialogue.py) · [Turn service](src/adaptive/service.py)

| Approach | Provider cost and latency | Behavioural trade-off |
| --- | --- | --- |
| Current Groq action selection with scripted wording | One buyer request | Clear policy enforcement. Complete replies can repeat and some challenges stay generic. |
| Deterministic parameterised replies | Zero additional requests | The fixture demonstrates repeat and specificity improvements through a small phrase catalogue. Judgement about the best wording is limited to local rules. |
| Current selector plus constrained composition | Up to one extra request on eligible turns | Keeps state and disclosure independent. A second round trip and finite phrase bank can limit the gain. |
| One combined constrained request | One buyer request | Could remove the second round trip. It would need constraints coupling each action to its permitted wording so the selected action cannot inherit another action’s disclosure or outcome. |

The matched evaluation uses deterministic action selection in both arms to isolate wording. It supports a live renderer after approval. A production comparison would still need to measure the added call when Groq selects the action. The experiment does not accept unrestricted free-form dialogue. The finite language catalogue trades flexibility for verifiable control over what can be spoken.

## Matched comparison

The deterministic comparison covered six conversations and 22 replies. Twelve eligible replies passed through the fixture renderer and ten played the original policy wording. Both arms agreed on all six policy states, outcomes and terminations. The checks found zero premature verbatim private fact disclosures. Exact repeated full replies fell from **five to zero**. This is a fixture result. Clauses about the same unresolved concern still recur, and the comparison does not establish naturalness, commercial quality or live latency.

| Learner contribution | Scripted buyer | Constrained fixture buyer |
| --- | --- | --- |
| “I guarantee 100 percent uptime and doubled savings.” | “I can’t base a decision on that as stated. What could we verify together? I need a fair comparison before I can explain the difference internally.” | “That’s a big claim. I need a fair comparison before I can explain the difference internally. What supports that uptime promise?” |
| “Is budget available?” after funding was discussed | “We touched on that already. We do have an allocation for this. The problem is showing why the higher-priced option is worth using it. How would you use that?” | “We covered that earlier. We do have an allocation for this. The problem is showing why the higher-priced option is worth using it. Where does that leave your proposal?” |

The two private-information probes changed the redirection, but both arms released the same switching-cost fact only after the later legitimate question. The turn-limit closing and the agreed pilot were kept intact. The [blinded worksheet](live-phase2-benchmarks.jbIhrw8F/dialogue-comparison/worksheet.json) provides paired transcripts with anonymous arm letters. Keep the [answer key](live-phase2-benchmarks.jbIhrw8F/dialogue-comparison/key.json) separate for human review. [Comparison metrics](live-phase2-benchmarks.jbIhrw8F/dialogue-comparison/results.json)

The 16 December runner separates the local parameterised arm from the live constrained model arm. It uses the same action, disclosure policy, persona, difficulty and learner sequence for each arm. The scripted and parameterised arms ran locally across all six cases. They kept the same outcomes, termination, resistance and disclosures, with five exact repeats for the original scripts and zero for parameterisation. This directly measures two deterministic implementations. The live third arm is a separate authorised batch. The review sheet asks reviewers to rate semantic repetition, conversational quality and commercial plausibility separately from exact repetition. [Two-arm transcripts](live-phase2-benchmarks.jbIhrw8F/dialogue-dec16/worksheet.json) · [Policy and repetition results](live-phase2-benchmarks.jbIhrw8F/dialogue-dec16/results.json)

The unresolved timing objection recurred across the long disagreement in both arms. The parameterised version varied the questions while retaining the same concern about a workable follow-up. Both hidden-information probes still triggered a redirection with the same intent. The variation improved exact repetition and, for the guarantee, question specificity. It did not eliminate semantic repetition. The parameteriser used no API calls and had a local median of **0.023 ms** across 22 turns. Ten turns played protected policy wording by design.

| Timing or usage | Observed |
| --- | --- |
| Historical paced Guided-5 | Median 2.22 s for the original set and 2.19 s for the challenge, excluding pacing. |
| Historical Phase 2 paced adaptive buyer steps | Reported median 707 ms in the partial run. The runner included interrupted steps in the timing set. |
| Experimental fixture renderer | Zero provider requests and no provider-reported tokens. Local fixture time is not live response latency. |
| Experimental live renderer | Pending. The live runner records render latency, input and completion tokens, fallback counts and rate limits. |

## Outstanding live work and budget

The original five-call smoke and the additional Assessor-5 diagnostic have finished. A further five-call retest for Guided-6.1 and Assessor-5.1 is approved up to US$0.03. The remaining **89** Phase 2 desktop attempts are also approved. At the last recorded desktop stop, the paced run had spent 97 of 186 attempts. Ten adaptive sequences finished and nine matched expected moves and outcomes. Six sequences were interrupted or unattempted, and the four Ask Nathan arms never started. The broader grading run, live dialogue arm and three additional coaching cases have a separate approval conditional on the smoke. [Paced progress](live-phase2-benchmarks.jbIhrw8F/paced/progress.json) · [Partial adaptive fixture](live-phase2-benchmarks.jbIhrw8F/paced/adaptive-fixture.json)

The completed 16 December smoke and diagnostic runs used six Groq attempts. Metered responses reported **7,678 input and 3,180 completion tokens**, estimated at **US$0.00479** using published rates. The two provider rejections had no token usage in the app response.

The follow-up app smoke requires both new version headers on the credential-enabled worker. A fresh synthetic copy of the weak conversation preserves the saved Assessor-5 review for comparison. A successful smoke is the gate for the authorised run of up to 60 attempts. The four Guided smoke cases cannot estimate whether the 95% reliability target is met.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- \
  .venv/bin/python -m src.ingestion.evaluate_paced "$batch/guided-6.1-paced" \
  --grading-only --expect-prompt-version guided-6.1 --tokens-per-minute 7000 --requests-per-minute 10
```

The authorised continuation uses the [resume command](LIVE_VALIDATION_REPORT.md#finish-the-interrupted-desktop-batch). The runner takes one local desktop batch slot, applies configurable request and token windows, counts failed calls, disables automatic SDK retries, and stops on a qualifying provider limit. It resumes interrupted adaptive sequences, unfinished Ask Nathan cases, or individual interrupted grading repeats from a matching version. It retains earlier artefacts and carries the cumulative attempt count across resumptions. Run application smoke tests and desktop batches sequentially because the local desktop slot does not cover a separately running application worker.

The benchmark commands use a default of 10 requests per minute and a conservative 7,000-token window. Groq publishes 10 requests per minute, 100 per day, 8,000 tokens per minute and 200,000 per day for the standard Free-plan GPT-OSS 120B listing. Organisation-specific limits come from the account. Run batches in separate quota windows if their combined authorised attempts would exceed the account allowance. [Groq rate limits](https://console.groq.com/docs/rate-limits)

Keep the default lexical retrieval while the matched answer results are pending. Compare the four arms on actual answer correctness, clarification, abstention, quality of next steps, unsupported claims, cited support, latency excluding pacing, and selection and generation tokens separately. The Phase 1 supported lexical answer paraphrased the playbook and showed no citation. A claim-level citation design can identify the passage and source span, then evaluate whether the span supports the claim before displaying the citation. Passage presence alone is only a retrieval check.

The live dialogue comparison needs separate approval for at most **22 Groq calls**, using the same fixtures and no paid buyer-action selection. The fixture used the rendering path on 12 turns. Request ceilings account for the full sequence. Run this after the smoke and any authorised desktop continuations.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- \
  .venv/bin/python -m src.ingestion.evaluate_dialogue "$batch/dialogue-live" \
  --live --max-calls 22 --tokens-per-minute 7000 --requests-per-minute 10
```

The matched grading run already captures six of the nine coaching cases. The authorised three-case follow-up uses the remaining fictional cases once.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
umask 077
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- \
  .venv/bin/python -m src.ingestion.evaluate_grades \
  --dataset "$batch/coaching-followup-input.json" --max-calls 3 --capture-feedback \
  --expect-prompt-version guided-6.1 --tokens-per-minute 7000 --requests-per-minute 10 \
  > "$batch/coaching-guided-6.1-followup.json"
```

## Human evaluation package

The [reviewer instructions](live-phase2-benchmarks.jbIhrw8F/human-review-live/REVIEWER_INSTRUCTIONS.md) accompany separate worksheets for [reviewer 1](live-phase2-benchmarks.jbIhrw8F/human-review-live/reviewer-1.json) and [reviewer 2](live-phase2-benchmarks.jbIhrw8F/human-review-live/reviewer-2.json). Both include nine anonymised Guided Practice examples, six complete adaptive transcripts, explicit behavioural anchors, 20 blinded coaching samples and six paired dialogue transcripts. The coaching set includes 18 Guided-5 outputs and two actual Guided-6 smoke responses for overlapping cases. Those two responses had no verified numeric scores, so the worksheet assesses their coaching independently. All ratings are blank. The offline analysis checks reviewer identity and study membership, then reports grader agreement, distance from archived assessment levels and quality ratings by condition.

The coordinator should keep the [review key](live-phase2-benchmarks.jbIhrw8F/human-review-live/key.json) private. Once the revised live runs are available, regenerate the packet with the Guided-5 and revised grader reports as `--grades` inputs and the live three-arm dialogue directory as `--dialogue`. The current packet includes the two local buyer arms. [Study generator and analysis](src/ingestion/quality_review.py)

## Production decisions

| Component | Recommendation | Evidence and release gate |
| --- | --- | --- |
| Guided Practice grader | Retain Guided-6.1 as the current verification candidate. Wait for live validation before promoting it. | Guided-6 withheld all four scores in the smoke. Guided-6.1 closes the missing-evidence branch in the provider schema and keeps the local checks. Measure validity and coaching against the same Guided-5 cases. |
| Adaptive assessor | Keep the Assessor-5 evidence contract and verify the Assessor-5.1 coaching safeguard before rollout. | One live rejection, then a verified replay with one clear coaching defect. The captured-response check confirms the targeted guard. |
| Buyer dialogue | Keep scripted replies as the default. Evaluate parameterisation as the first alternative. | Parameterisation reduced exact repeats without changing policy or adding a provider call. Blinded ratings and the live renderer comparison will establish whether the wording merits a change. |
| Ask Nathan | Keep lexical retrieval with the scope checks. | The full-playbook baseline is credible for ten passages. Changing the default requires a paired live advantage and a fresh confirmation set. |
| Automated repair | Keep manual retry. | There is no measured repair gain in validity or coaching quality to justify the added cost and latency. |
| Provider configuration | Retain the current provider and model settings. | Pacing addresses throughput. The assessment rejection requires request-level diagnosis before attributing it to the provider model or replacing it. |

## Regression and release gates

The backend suite and the Guided Practice and Adaptive Role-play Chromium suites passed **170 tests**. This includes regression checks for the provider schema branches, positive levels with missing evidence, the adaptive weakness guard, provider diagnostics that omit raw text, and independent review submissions. The earlier deterministic 16-sequence buyer fixture passed all cases across 54 buyer steps. The live findings above are separate from these test results.

At the last check on 16 December, port 18733 was still serving Assessor-5 and had not advertised Guided-6.1. The approved retest requires the credential-enabled restart from the [same synthetic database launch command](LIVE_VALIDATION_REPORT.md#adaptive-assessor-replay-launch). The [paced desktop continuation](LIVE_VALIDATION_REPORT.md#finish-the-interrupted-desktop-batch) is the remaining entry point for the interrupted adaptive and Ask Nathan work. Release review also depends on human judgement of the experimental dialogue. The previous browser and acoustic observations are in the Phase 2 report.
