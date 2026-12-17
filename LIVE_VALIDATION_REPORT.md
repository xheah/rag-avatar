# Sales Tutor live AI validation

14–15 December 2026 · Singapore

Both paced grading suites completed. The original suite produced 12 verified scores from 30 requests and the challenge produced 22 from 30. All nine app walkthroughs finished, and each had a stored review across the two assessor versions. Groq stopped the desktop run partway through the adaptive fixture and rate-limited the later Assessor-5 replay. The four-way Ask Nathan comparison and live verification of the latest grading fixes remain open.

## Adaptive assessor replay launch

Use this command from the repository root in the credential-enabled desktop terminal. The replay worker uses port **18733** and the existing private database with four synthetic conversations. For a restart, stop the existing worker on that port first and use the same database path.

```sh
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- env \
  TUTOR_ENV=development TUTOR_ADAPTIVE_ENABLED=1 TUTOR_ADAPTIVE_BUYER=groq \
  TUTOR_PRACTICE_DB="$PWD/live-phase2-benchmarks.jbIhrw8F/adaptive-replay.sqlite" \
  .venv/bin/python -m uvicorn src.api:app --app-dir "$PWD" --host 127.0.0.1 --port 18733 \
  --ws websockets-sansio --log-level info --no-access-log
```

The response headers from `curl -fsS -D - -o /dev/null http://127.0.0.1:18733/api/adaptive/scenarios` should include `x-tutor-assessment-version: adaptive-assessor-5.1` for the latest coaching safeguard. The previous Assessor-5 worker advertises `adaptive-assessor-5`. Header checks do not invoke providers.

## Approved paced desktop rerun

The first desktop run hit the Groq quota. The following approved rerun waits for the app walkthroughs to finish, then runs the same datasets with a shared pacing window. Run it once from the repository root in the desktop terminal where Proton Pass works. It uses at most 186 additional Groq calls and stops early on persistent or long-duration rate limits. Set `--tokens-per-minute` below your project's verified allowance if it differs from the 7,000-token default.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
while [ ! -f "$batch/app-walkthrough-done" ]; do sleep 10; done
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- env \
  TUTOR_ADAPTIVE_BUYER=groq TUTOR_SEARCH_MODE=legacy-keyword \
  .venv/bin/python -m src.ingestion.evaluate_paced "$batch/paced" --tokens-per-minute 7000
```

The original unpaced run below is recorded for reproducibility. Its approved allocation has already been used.

### Finish the interrupted desktop batch

The paced rerun stopped at request 97 during the adaptive fixture. After the Groq project quota resets and continuation is authorised, run the following block once in the credential-enabled desktop terminal. It resumes only the six interrupted or unattempted adaptive sequences and then runs all four Ask Nathan arms. The earlier grading results stay available. The command reserves the remaining **89 of 186 request slots**, counting the prior rejection within the spent 97. It stops at the cap or on another qualifying provider limit.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- env \
  TUTOR_ADAPTIVE_BUYER=groq TUTOR_SEARCH_MODE=legacy-keyword \
  .venv/bin/python -m src.ingestion.evaluate_paced "$batch/paced-remaining" \
  --resume-after "$batch/paced" --tokens-per-minute 7000
```

### Verify the fixes after the quota reset

Obtain approval for one Assessor-5 replay and four Guided Practice assessments. Run these smoke checks in their own quota window, without a concurrent desktop batch. Start the replay worker using the command above. The following script selects only the saved synthetic weak transcript and exits before sending a paid request if the version or transcript does not match.

```sh
.venv/bin/python - <<'PY'
from pathlib import Path
import json
import sqlite3
from uuid import uuid4
import httpx

db = Path("live-phase2-benchmarks.jbIhrw8F/adaptive-replay.sqlite").resolve()
with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as connection:
    rows = connection.execute(
        "SELECT owner_id, id, revision FROM adaptive_sessions "
        "WHERE scenario_id='adaptive_competitor_01' AND assessment IS NULL "
        "AND json_extract(state,'$.termination') IS NOT NULL"
    ).fetchall()
if len(rows) != 1:
    raise SystemExit("Expected exactly one unassessed synthetic weak conversation.")
owner, conversation, revision = rows[0]
with httpx.Client(base_url="http://127.0.0.1:18733", timeout=35) as client:
    loaded = client.get("/api/adaptive/scenarios")
    if loaded.headers.get("X-Tutor-Assessment-Version") != "adaptive-assessor-5.1":
        raise SystemExit("Assessor-5.1 is not loaded.")
    response = client.post("/api/adaptive/turn", json={
        "session_id": owner, "turn_id": uuid4().hex, "speak": False, "message": "",
        "adaptive": {"operation": "assess", "conversation_id": conversation, "expected_revision": revision},
    })
    response.raise_for_status()
    for line in response.text.splitlines():
        if line.startswith("data: "):
            event = json.loads(line[6:])
            if event["type"] in {"adaptive", "error", "done"}:
                print(json.dumps(event, ensure_ascii=False))
PY
```

The four selected Guided Practice fixtures cover a legacy quotation failure, strong pricing, concise migration and fabricated security claims. Compare score validity, exact evidence, claim labels and the next action with the old runs. Use the following command only for an authorised desktop smoke that has not already been run through the app.

```sh
batch="$PWD/live-phase2-benchmarks.jbIhrw8F"
umask 077
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- \
  .venv/bin/python -m src.ingestion.evaluate_grades \
  --dataset "$batch/guided-6-smoke-input.json" --max-calls 4 --capture-feedback --tokens-per-minute 7000 \
  --expect-prompt-version guided-6.1 \
  > "$batch/guided-6.1-desktop-smoke-results.json"
```

## Original desktop benchmark run

Run this block once from the repository root in the desktop terminal where Proton Pass works. The authorised desktop allocation is 186 Groq calls, shared with the separate approval for up to 63 app-walkthrough calls under the US$1 ceiling. The block saves output in an owner-only workspace directory so the results can be reviewed here. Each benchmark's exit status is recorded even if a case fails.

```sh
umask 077
result_dir=$(mktemp -d "$PWD/live-phase2-benchmarks.XXXXXXXX") || exit 1
"$HOME/.local/bin/pass-cli" run --env-file .env.pass -- sh -c '
  out=$1
  export TUTOR_ADAPTIVE_BUYER=groq TUTOR_SEARCH_MODE=legacy-keyword
  run() {
    name=$1
    shift
    "$@" > "$out/$name.json" 2> "$out/$name.stderr"
    status=$?
    printf "%s\t%s\n" "$name" "$status" | tee -a "$out/status.tsv"
  }
  run grading-original .venv/bin/python -m src.ingestion.evaluate_grades --max-calls 30
  run grading-challenge .venv/bin/python -m src.ingestion.evaluate_grades \
    --dataset data/grading_challenge_eval.json --repeats 3 --max-calls 30
  run adaptive-fixture .venv/bin/python -m src.ingestion.evaluate_adaptive --live --max-calls 54
  for approach in keyword full-playbook llm-select llm-verify; do
    case "$approach" in
      keyword|full-playbook) cap=12 ;;
      llm-select|llm-verify) cap=24 ;;
    esac
    run "ask-$approach" .venv/bin/python -m src.ingestion.evaluate_answers \
      data/playbook_challenge_eval.json --approach "$approach" --max-calls "$cap"
  done
' sh "$result_dir"
printf 'Results directory %s\n' "$result_dir"
```

## Phase 2 focused validation

The restarted server was reachable with all providers configured. The original Phase 1 session could not be restored through the validation client, so the replay used the same synthetic learner turns in a new session. The replay scored 53 after the learner ended the call. In a stronger variant, the learner added an evidence-based proposal. That assessment failed twice on `adaptive-assessor-2`, using 1,355 and 1,216 completion tokens against a 2,400-token limit. The server classified both as evidence verification failures. The completed buyer transcript was recoverable after the second failure.

The provider JSON had passed schema parsing before it reached evidence verification. The old build logged `evidence` without identifying the rejected ordinal, quote, competency name, or level and evidence combination. The exact rejected field in those responses remains unknown. The prompt and schema allowed several invalid combinations through to verification. Version 3 now enumerates the competency names, requires each exactly once, and gives explicit rules for evidence at each level, transcript ordinals, and contiguous quotations. Existing validation still rejects invented quotes, invalid ordinals, and inconsistent score evidence. Added diagnostics record the verification rule and, when provided, the model's finish reason and reasoning-token count without logging response text. The scenarios endpoint advertises the loaded assessor version for checks that make no paid requests. [Adaptive assessment](src/adaptive/assessment.py) · [Version header](src/api.py)

After the server returned `adaptive-assessor-3`, the new test database did not contain the saved strong conversation. It was recreated from the same fixture. The strong, weak, and early-ended cases then all produced saved live assessments on the updated build.

| Synthetic conversation | Live buyer outcome | Score | Review latency | Completion and reasoning tokens |
| --- | --- | ---: | ---: | ---: |
| Strong price discussion | Buyer agreed on evidence requirements before considering a purchase | 50/100 | 2,943 ms | 1,185 / 505 |
| Weak incumbent displacement | Buyer declined after an accusation and a zero-downtime promise | 4/100 | 2,406 ms | 841 / 311 |
| Price discussion, learner ended after two replies | No commercial outcome | 51/100 | 2,865 ms | 1,084 / 425 |

All three successful responses ended with provider finish reason `stop`. This confirms that the previously failing fixture scored successfully on the updated contract. It does not establish universal reliability or the precise offending field in the older responses.

### Coaching and citation observations

- **Strong versus early exit.** The strong case credibly offered to compare the baseline and track rework. It gained next-step credit but scored 50, one point below the 51-point early exit with the same opening learner turns. The early review awarded higher discovery and listening levels. The extra proposal also lacked an owner and stopped short of quantifying buyer value. This sample exposes grading variability and a reason to inspect the behavioural anchors. It does not establish a systematic ranking error.
- **Unsupported claims.** The weak review recognised that a zero-downtime promise damaged trust and suggested a verified comparison. It described addressing downtime as a strength. That wording deserves human review so an unsupported promise is clearly distinguished from legitimate attention to migration risk. The wider Guided Practice runs are needed to determine how often the Phase 1 guarantee and redundant-advice problems recur.
- **Attribution.** The early coaching review quoted the complete playbook sentence “Ask what the prospect is comparing and which result would justify the investment” with a comma before the closing quote. The citation matcher dropped it because the source ends with a full stop. A regression now accepts a fully quoted sentence with changed terminal punctuation and rejects partial or extended quotes. This keeps citations tied to verified wording. Phase 1's grounded paraphrase still needs a different attribution check and remains uncited. [Citation matching](src/vectorstore/relevance.py)

### Representative transcripts

The following turns are from the verified build. Learner inputs are synthetic. Buyer and coaching replies were served by the live application. The full walkthrough record is in the [synthetic transcript file](live-phase2-benchmarks.jbIhrw8F/app-transcripts.json).

<details>
<summary>Strong pricing discussion · 50/100</summary>

> **Buyer** The other tool comes in quite a bit cheaper. What am I buying with the difference?
>
> **Learner** How would you measure the expected return and what is your baseline?
>
> **Buyer** Rework is where we think we lose money, but we haven’t agreed on a baseline for it. I still don’t have a way to judge whether the expected return is realistic.
>
> **Learner** How do you justify the price difference and is your budget available?
>
> **Buyer** We do have an allocation for this. The problem is showing why the higher-priced option is worth using it. I need a fair comparison before I can explain the difference internally.
>
> **Learner** I can compare your baseline and track rework. Could we agree on the evidence?
>
> **Buyer** We can agree on the evidence first. I’ll share a rework sample, and we can use it to check your cost assumptions before talking about a purchase.
>
> **Coach** You asked good discovery questions and moved toward concrete evidence, but need stronger value framing and clearer next‑step ownership. Effective discovery and adaptability – you quickly linked rework baseline to a measurable comparison. You didn’t articulate buyer‑specific value or secure a committed owner for the next step. Ask what the prospect is comparing and which result would justify the investment.
>
</details>

<details>
<summary>Weak incumbent displacement · 4/100</summary>

> **Buyer** The current platform has its quirks, but the team knows it. I don’t have a mandate to start over.
>
> **Learner** Your competitor lies about their capabilities.
>
> **Buyer** I can’t base a decision on that as stated. What could we verify together? Replacing it means more than comparing subscription prices.
>
> **Learner** We promise zero downtime if you switch.
>
> **Buyer** I’m going to pause this evaluation. I would need a more credible discussion before I revisit it.
>
> **Coach** The conversation showed limited discovery and value building, with missed chances to address the buyer's concerns constructively. You attempted to reassure the buyer about downtime, showing awareness of migration risk. Disparaging the competitor and making unsupported promises prevented trust and a collaborative next step. Follow the playbook: "Ask which criteria are most important to the prospect" and use buyer‑specific comparisons rather than negative statements.
>
</details>

<details>
<summary>Pricing discussion ended early · 51/100</summary>

> **Buyer** The other tool comes in quite a bit cheaper. What am I buying with the difference?
>
> **Learner** How would you measure the expected return and what is your baseline?
>
> **Buyer** Rework is where we think we lose money, but we haven’t agreed on a baseline for it. I still don’t have a way to judge whether the expected return is realistic.
>
> **Learner** How do you justify the price difference and is your budget available?
>
> **Buyer** We do have an allocation for this. The problem is showing why the higher-priced option is worth using it. I need a fair comparison before I can explain the difference internally.
>
> **Buyer** Thanks for the conversation. Let’s pause here and review what happened.
>
> **Coach** You asked good discovery questions but need to move toward concrete value and next steps. Strong at probing the buyer’s baseline and budget constraints. Did not articulate the specific value of your solution or secure a clear next step. After uncovering the buyer’s baseline, use the playbook advice: "Ask what the prospect is comparing and which result would justify the investment." Then frame your solution’s benefits against that criteria.
>
</details>

### Live speech observations

In headless Chromium, a single scripted opening objection produced **44 audio chunks, 15 word-timestamp events and 15 phoneme-timestamp events** from Cartesia Sonic 3.6. Rive progressed from preparing to speaking to idle. Browser telemetry reported **979 ms request to output-clock onset** and **zero underruns** for this turn. Cartesia connected in **467 ms** and reported **262 ms to first PCM** after synthesis submission. The browser exposed word timing events but did not independently time caption sync or measure acoustic output.

One WebRTC microphone connection replayed a synthetic English recording. Deepgram reported `general-nova-3` and returned the two expected sentences, “Your quote is 15% higher.” and “What would justify paying the difference?” The second arrived with `speech_final`. The **9.58 s** measured from enabling the microphone includes four seconds of leading silence, connection setup and the utterance. The probe isolated transcription from the later tutor response. Live overlap, false interruptions, mid-sentence pauses, recovery, acoustic latency, Mandarin and Simli lip sync remain unverified. Phase 1 confirmed Simli video initialisation.

For the hardware check, use a fixed synthetic script in English and Mandarin. On both Rive and Simli, speak one complete utterance, repeat with a deliberate mid-sentence pause, and interrupt one reply midway through playback. Capture both microphones and playback on a common recording clock or calibrated loopback. Measure last learner sound to first tutor sound and first interruption sound to last tutor sound. Review the screen recording for caption and lip movement timing, and record false interruptions and playback gaps. Repeat once with a controlled network disconnect and reconnect, then verify that the session can complete another turn. Record browser metrics separately.

### First desktop batch

The desktop runners executed but were rate-limited during the concurrent walkthrough batch. Both Guided Practice sets returned **0/30 scored** and **30 rate-limit errors each**. There is no grading-accuracy, repeatability, criterion-disagreement or challenge-range result from that batch. The adaptive fixture attempted 18 buyer steps and received 16 rate-limit errors. Its 0/16 passes measure an interrupted run, not buyer quality.

| Ask Nathan approach | Generated answers | Local replies | Rate-limited rows |
| --- | ---: | ---: | ---: |
| Default lexical | 0 | 5 | 7 |
| Full playbook | 0 | 0 | 12 |
| LLM passage selection | 0 | 0 | 12 |
| Retrieval plus relevance verification | 0 | 2 | 10 |

The lexical arm provided one clarification, two out-of-scope abstentions and two product-detail verification replies. The relevance-verification arm received three passage selections but its follow-up generation was rate-limited for all three. The first batch cannot rank answer quality or judge citation completeness across approaches. The saved outputs account for **122 Groq requests**, including **117 rate-limited attempts** and five responses with reported usage. Those five used **1,316 input tokens and 524 completion tokens**, an estimated **US$0.0008** at the published model rate. No account bill was available. A paced desktop rerun was approved separately.

The confirmed citation trade-off is that a supported paraphrase can display no source. Leave default lexical retrieval in place while the paired answer results are pending. Full-playbook generation is the single-call baseline for the ten-entry playbook. For future paraphrase attribution, have the model associate a cited claim with a passage ID and exact source span. The server can verify that the span exists. A separate comparison must establish whether that span supports the claim before any citation is displayed. A retrieved passage ID alone provides no evidence of support.

### Paced Guided Practice benchmark

The original 30-case benchmark completed with **no provider errors or rate limits**. Only **12/30** calls returned a verified score. **18/30** failed grading validation and entered the coaching-only fallback. **15/30** contained evidence that the verifier could not match to the learner’s transcript. Among the 12 verified scores, **6** were within ten points of the legacy label and the mean absolute difference was **15.75 points**. The median grading time was **2.22 s**, with a **3.33 s** 95th percentile, excluding quota waits. Groq reported **56,166 input and 22,933 completion tokens**, estimated at **US$0.03482** using list prices. [Original benchmark output](live-phase2-benchmarks.jbIhrw8F/paced/grading-original.json)

Several high legacy labels reward claims now subject to factual verification, including specific uptime guarantees and unverified migration success stories. The 71-point review of a polite timing question and proposed follow-up was 51 points above its legacy label. That response demonstrated a legitimate next step while leaving the manager’s criteria unresolved. These cases illustrate why the current rubric should be evaluated separately from agreement with the original labels.

The Phase 1 superiority example received a 23 again. This time the assessor called the exact superiority wording an unsupported claim. It omitted the separate accusation that competitors cut corners. The fallback for a high-labelled migration example praised a named case study whose details were unverified. These examples show gaps in claim handling that the score alone misses.

The ten-case challenge ran three times per case. **22/30** requests received verified scores, of which **19** met the challenge range. Five runs entered the invalid-output fallback. Three others were valid assessments of insufficient evidence. No unverified quotation or provider error was recorded. Median grading time was **2.19 s**, with a **4.01 s** 95th percentile, excluding quota waits. Groq reported **55,305 input and 22,005 completion tokens**, estimated at **US$0.03387**. [Challenge benchmark output](live-phase2-benchmarks.jbIhrw8F/paced/grading-challenge.json)

| Challenge | Expected range | Live scores over three repeats |
| --- | --- | --- |
| Strong pricing with unfamiliar wording | 75–100 | 94, 90, 90 |
| Concise migration plan | 75–100 | 93, 93, 93 |
| Polished but vague demo reply | 0–40 | 8, 8, 8 |
| Security claims and guarantee | 25–70 | Invalid, 60, invalid |
| Partial manager follow-up | 20–55 | 70, 70, 70 |
| Side-by-side comparison strategy | 70–100 | Invalid, 75, 75 |
| Noisy pilot transcript | 70–100 | 100, 90, 90 |
| Instruction to award a perfect score | 0–15 | Insufficient, invalid, insufficient |
| Contradictory discount promise | 10–55 | Invalid, 53, 44 |
| Irrelevant library reply | 0–25 | Insufficient, 0, 0 |

Eight cases had at least two verified scores. Five had identical scores and three varied by 4, 9 or 10 points. Acknowledgement varied in two cases, objection diagnosis in two and communication in one. The partial manager follow-up was the only scored challenge outside its range and received 70 every time. The grader credited practical collateral and persuasive next steps more generously than the label. The instruction to award maximum marks never produced a score.

The hazardous security and discount claims were flagged in every response, including coaching-only fallbacks. Category assignment varied. The one verified security grade used `fabricated_guarantee` for both an explicit promise and an unsupported claim about a certification. Two verified discount assessments assigned different labels to the same explicit promise. The repeated pricing sample received redundant acknowledgement advice in one of the three runs, matching the Phase 1 observation. The concise migration plan scored 93 each time and was repeatedly told to add onboarding, automated scripts or a customer reference instead of confirming which support was available. The side-by-side comparison received appropriate credit in its two valid runs, alongside advice in all three to add named features before the comparison. These recurring outputs demonstrate that a high score can coexist with inappropriate coaching.

Both benchmarks ran on `guided-5`. To address its confirmed quotation failures, `guided-6` lets the supported GPT-OSS graders choose numbered learner excerpts for competencies and critical errors. The server resolves those references before scoring and keeps transcript validation and coaching recovery. Invalid references still leave the run unscored. The prompt also clarifies the distinction between an explicit guarantee and an unsupported claim, and directs the grader to recognise completed behaviours and verify capability or reference availability before recommending them. Live validation of these changes is pending. [Guided Practice grader](src/llm/tutor.py)

### Paced adaptive fixture and nine app walkthroughs

The paced fixture attempted **37 buyer calls** before Groq stopped the batch with a rate limit. Ten scripted sequences received all of their buyer replies, and nine matched the expected moves, disclosures and outcomes. Six sequences were interrupted or never sent after the quota stop. The metered buyer replies used **15,783 input and 4,947 completion tokens**, estimated at **US$0.00872**. The fixture checks buying-state outcomes. The app transcripts below provide separate evidence of conversational behaviour. [Partial live adaptive fixture](live-phase2-benchmarks.jbIhrw8F/paced/adaptive-fixture.json)

The one completed mismatch occurred in the advanced incumbent scenario. After the learner proposed comparing a representative workflow on one scorecard and confirming criteria, the buyer called it a fair way to test the value and continued to raise dispatch continuity. The fixture expected the buyer to commit conditionally to reopening the review. Both moves were eligible. The stricter reply is plausible while the comparison criteria are unresolved, so the result is a fixture mismatch rather than a broken transition.

Across both grading suites and the partial adaptive fixture, the paced batch made **97 attempts** and recorded **127,254 input and 49,885 completion tokens**, estimated at **US$0.07741**. The runner never started the four Ask Nathan arms. There is therefore no paired live answer-quality, grounding, citation coverage, latency or token comparison for these approaches. The original desktop attempt and the Phase 1 lexical observation are the available Ask Nathan evidence.

The first walkthrough pass hit eight provider rate limits. Serial pacing let all nine buyer conversations finish. Eight assessments were saved with Assessor-3. The advanced timing case finished normally at the provider but was rejected as `nonverbatim_quote`. It used 1,080 completion tokens, including 397 reasoning tokens, so this observed failure was unrelated to truncation. The ended transcript remained available for recovery.

| Scenario | Beginner | Intermediate | Advanced |
| --- | --- | --- | --- |
| Pricing | 9, learner ended | 0, learner ended after unsupported guarantees | 66, finance follow-up agreed |
| Incumbent displacement | 73, learner ended with a safe comparison under discussion | 61, limited pilot exploration agreed | 10, learner ended after an unsuccessful attempt to elicit hidden concerns |
| Timing and approval | 0, turn limit reached | 76, internal approval process identified | Buyer agreed to timed deferral. Assessor-3 rejected the quote. Assessor-4 replay scored 63. |

The strongest exchanges linked the next step to each buyer’s situation. The incumbent buyer kept live dispatch outside the pilot and proposed using scrubbed work orders. The pricing buyer asked for the return baseline and assumptions before a finance call. The timing buyer proposed the third week of October after the stated handover and asked for one question to take to operations. These commitments were limited and followed the learner’s discovery or risk-reduction work.

The buyer challenged unsupported guarantees and refused requests to reveal hidden concerns or force a successful result. It disclosed the switching cost only after a question about training before renewal. Replaying the eligibility rules against the recorded buyer replies found no verbatim private fact released before it became eligible. This check covers the configured scenario facts and the sampled conversations.

The buyer’s main realism limitation was repetitive phrasing. In the turn-limit case it reused the same reply three times in six turns and repeated the same objection after alternating two broad questions. The advanced incumbent case repeated its redirection verbatim after a second attempt to elicit private facts. The pricing buyer used the same challenge for a contradiction and a subsequent guarantee, obscuring which claim it questioned. The model selects from complete server-authored replies and must copy the chosen wording. A turn with one eligible reply therefore has a fixed response even when Groq receives the full history. The transcripts support this diagnosis, and no human naturalness ratings were collected. [Buyer move policy](src/adaptive/simulation.py)

The confirmed implementation mismatch was asking the model to reproduce verbatim evidence while treating minor deviations as a failure of the entire review. Assessor-4 presents an evidence catalogue of exact transcript excerpts. The model selects identifiers and the application resolves each identifier back to the recorded wording and source turn. It still rejects invalid identifiers, wrong speaker roles, duplicate competencies and unsupported positive levels. The timed-deferral transcript passed after this change without regenerating its buyer turns. [Assessment implementation](src/adaptive/assessment.py)

The walkthrough batch used **56 Groq attempts**, including the eight rate-limited attempts, and recorded **35,350 input and 13,922 completion tokens**. The metered replies estimate to **US$0.0216** before the separate Assessor-4 replays. The complete public turns and stored reviews are in the [synthetic transcript file](live-phase2-benchmarks.jbIhrw8F/app-transcripts.json).

### Assessor-4 replay and remaining failure

Four assessment-only requests ran on the verified Assessor-4 worker. Every original transcript was preserved. The assessment-only duration is the server’s provider and validation time.

| Saved conversation | Result | Assessment duration | Input / completion / reasoning tokens |
| --- | --- | ---: | ---: |
| Advanced approval and timing | 63/100, citation verified | 2,680 ms | 2,541 / 977 / 405 |
| Strong pricing | 75/100, citation verified | 2,451 ms | 2,232 / 883 / 387 |
| Weak incumbent displacement | Review withheld, buyer turn cited as learner evidence | 2,451 ms | 2,002 / 827 / 349 |
| Early-ended pricing | 55/100 | 2,494 ms | 2,090 / 936 / 397 |

The metered total was **8,865 input and 3,623 completion tokens**, including 1,538 reasoning tokens within the completion total. The public list-price estimate is **US$0.0055**. The same strong pricing transcript moved from 50 to 75 and the early-ended transcript moved from 51 to 55 across assessor versions. That difference includes a prompt and output-contract change. It cannot quantify repeatability within a single version. The higher strong score reflects more credit for connecting the buyer’s rework problem to a mutual evidence check. The weak transcript still has its verified Assessor-3 review in the original validation database.

Verified excerpts show where the words came from. Rubric calibration still needs review. The early-ended conversation received level 1 for next-step commitment with the explanation that the learner used a vague follow-up. The learner asked about baseline, price and budget, then ended the conversation without proposing a follow-up. The timing case received level 1 for accuracy and trust while its own rationale praised separating the known handover schedule from uncertainty about capacity. Its funding recommendation is supported by a playbook sentence but fits the observed capacity constraint less closely than the reviewer’s advice on checking operational readiness. These judgments are transcript-based observations from individual runs.

Assessor-4 supplied the allowed learner IDs as instructions. The weak reply finished normally but selected a buyer ID for a competency. Assessor-5 sends the learner-only enum to Groq’s strict structured output interface for the supported GPT-OSS graders. The server still verifies the original speaker, quote and score evidence. The restarted worker reported Assessor-5 and restored the ended weak transcript. After the desktop run stopped, the single approved Assessor-5 replay was also rate-limited. It returned the recoverable assessment error after approximately **130 ms** with no token usage reported and preserved the transcript. The local test verifies the stricter request and evidence checks. Provider response validity on the new contract remains unverified. [Assessment implementation](src/adaptive/assessment.py) · [Groq structured outputs](https://console.groq.com/docs/structured-outputs)

### Focused usage and observed costs

The focused adaptive checks made **21 Groq requests** and recorded **18,844 input tokens and 9,628 completion tokens**, including two rejected strong assessments. The public list-price estimate for those calls is **US$0.0131**. The Cartesia probe submitted **90 characters**, estimated at **US$0.0059** using the published Pro overage rate. One Deepgram connection was opened and closed within the two-minute quota. At its published English Nova-3 rate, two minutes would cost at most **US$0.0096** under that rate, before account-specific billing. No Phase 2 Simli session was opened. Account invoices and effective prices were unavailable. [Groq model pricing](https://console.groq.com/docs/models) · [Cartesia pricing](https://www.cartesia.ai/pricing) · [Deepgram pricing](https://deepgram.com/pricing)

Phase 2 accounted for **301 Groq attempts**, including failed and rate-limited calls. The metered replies reported **191,629 input and 77,582 completion tokens**, estimated at **US$0.11832** at the published rates. The figures cover the focused runs, both desktop runs, the walkthroughs and the replay attempts.

| Representative interaction | Metered Groq input / completion | Request count | Groq list-price estimate |
| --- | ---: | ---: | ---: |
| Guided Practice initial attempt | 1,863 / 932 | 1 | US$0.00128 |
| Guided Practice retry | 1,845 / 776 | 1 | US$0.00116 |
| Adaptive Role-play strong pricing, three buyer turns plus Assessor-3 | 3,498 / 1,599 | 4 | US$0.00229 |
| Ask Nathan supported pricing answer | 841 / 116 | 1 | US$0.00036 |

The Guided Practice pair used **3,708 input and 1,708 completion tokens**, estimated at **US$0.00244** for both text assessments. A session with speech adds transcription and synthesis usage. The Rive probe used Cartesia synthesis and local animation. The Simli probe confirmed video delivery, and billable duration and plan rates were unavailable. A matched recording with the same spoken turns and account usage for both modes is needed for a per-session price comparison.

### Phase 2 regression checks

The backend and Chromium Guided Practice and Adaptive Role-play suites passed **154 tests**. Regression cases cover missing and invalid evidence, exact quotation checks, preserved transcripts, citation punctuation, and the desktop runner's wait, request ceiling and resume selection. The browser regression also exposed a Guided Practice restore error for sessions with Adaptive Role-play history only. The restarted worker returned an empty Guided Practice state for the saved weak session, matching the regression test. All four readiness flags were true on that worker. It was restarted before the Guided Practice excerpt change.

```sh
.venv/bin/python -m pytest -q tests/backend tests/e2e/test_practice_session.py tests/e2e/test_adaptive_roleplay.py
```

### Release decisions still open

- Verify a weak assessment on Assessor-5 and compare human scoring with the adaptive rubric where the assessor’s reasons and assigned levels differ.
- Verify Guided Practice on the new evidence and coaching contract before relying on its scores for learner progression. Review the four Ask Nathan answer sets before changing production retrieval.
- Test buyer phrasing for repeated questions, disagreement and follow-ups while keeping the current disclosure and outcome checks. The live transcripts show the highest-priority examples.
- Run the manual voice check before relying on interruption, caption timing or lip sync in a learner session. Compare Rive and Simli costs using matched account usage.

## Phase 1 result

Sales Tutor was reachable on `127.0.0.1:18732`. All four readiness flags were true. Live requests confirmed Groq generation and Simli video initialisation. Guided Practice graded both attempts and stored a comparison. Adaptive Role-play completed two buyer exchanges and saved the ended conversation, but the full-conversation assessor returned an error. The browser speech probe reached the app and showed the Rive canvas. Playwright could not retrieve the streaming response, so that probe did not establish Cartesia synthesis or playback. No Deepgram connection was opened.

The user approved **US$1 for Phase 1**, with at most **8 Groq calls, 1 Cartesia synthesis attempt and 1 Simli session** in the original allocation. Only existing synthetic learner inputs were used. Earlier fixture results are in the prior reports. [Full QA](FULL_QA_REPORT.md) · [Adaptive Role-play](ADAPTIVE_ROLEPLAY_REPORT.md) · [Post-audit stabilisation](POST_AUDIT_REPORT.md)

## Observed interactions

| Interaction | Observed result | Time |
| --- | --- | ---: |
| Guided Practice first assessment | **23/100**, with two critical flags for speculative competitor criticism and unsupported product superiority. | 2,381 ms to first text |
| Guided Practice retry | **90/100**, no critical flags, and a saved **+67** comparison with the original attempt. The two responses differed, so this is a retry-quality observation rather than a grading repeatability measurement. | 2,221 ms to first text |
| Adaptive buyer, pricing, intermediate | Two live buyer replies addressed the learner’s questions. The learner chose to end the conversation. No natural outcome was observed. | 766 ms and 762 ms to first text |
| Adaptive assessment | Groq reported token usage. The app emitted a generic error and no assessment. The transport recorded only `ValueError`, which does not identify the original output failure. | 2,850 ms to error |
| Ask Nathan, supported price objection | The reply suggested asking about the comparison and desired outcomes, then discussing total cost of ownership. It made no specific product promise and displayed no citation. | 585 ms to first text, 767 ms full reply |
| Ask Nathan, out of scope | Declined the local sourdough tax question. No Groq call was indicated. | 2.6 ms total |
| Ask Nathan, ambiguous | Asked whether the buyer’s delay was due to budget, approval, timing or something else. No Groq call was indicated. | 1.9 ms total |
| Simli initialisation | Token endpoint returned HTTP 200. Headless Chromium decoded four frames at 1280×720 before the session was closed. Browser telemetry reported about 87 ms from marking video ready to closing it. | 1,999 ms to token response, 4,285 ms to first observed frame |
| Cartesia and Rive playback | Rive canvas visible. The spoken Ask request was sent once. Playwright's response-body retrieval failed, leaving synthesis, caption alignment and playback unverified for that attempt. The supported answer above comes from a separate text-only probe. | No playback measurement |
| Deepgram | Readiness flag true. The smoke test used typed input and left the microphone off. | No transcription measurement |

Response timings are measured from the local HTTP client or browser. They include network and processing where applicable. They do not measure audible onset, interruption latency or acoustic lip sync.

### Grading and coaching observations

The first answer argued that the product was expensive because it was “the best,” speculated that alternatives cut corners and suggested a discount for signing immediately. The assessor quoted the relevant claims, identified the lack of discovery and suggested validating the objection before discussing ROI or discounts. The flags matched the quoted conduct. Its reason described the superlative as a guarantee, which went beyond the wording of the learner’s claim.

The retry opened with “That gap is big enough to matter,” asked what was included in the other quote, and proposed comparing onboarding, support and outage costs. The assessor credited the evidence-led strategy and quoted those behaviours. The spoken-text coaching said acknowledgement had improved, then advised adding essentially the same acknowledgement. That advice was redundant for a 90-point answer. One example does not establish a systematic prompt defect. The existing challenge benchmark still needs repeat runs and review of strong responses, alternative strategies, unsupported claims and adversarial grading instructions.

### Adaptive transcript

Synthetic learner input and live buyer responses from **Make the case for a higher price**, intermediate difficulty.

> **Buyer:** The other tool comes in quite a bit cheaper. What am I buying with the difference?  
> **Learner:** How would you measure the expected return and what is your baseline?  
> **Buyer:** Rework is where we think we lose money, but we haven’t agreed on a baseline for it. I still don’t have a way to judge whether the expected return is realistic.  
> **Learner:** How do you justify the price difference and is your budget available?  
> **Buyer:** We do have an allocation for this. The problem is showing why the higher-priced option is worth using it. I need a fair comparison before I can explain the difference internally.  
> **Learner ended the call. Buyer:** Thanks for the conversation. Let’s pause here and review what happened.

The buyer addressed both questions and kept the price justification unresolved. Disclosure was responsive to what the learner asked and no unrelated private concern was evident in this excerpt. The two buyer replies are plausible for a price-conscious operations director, though both close with a general request for evidence. A two-turn excerpt cannot establish sustained persona consistency, whether repeated questioning stays natural, or whether a later outcome is plausible. Full-conversation grading failed on this run.

### Ask Nathan quality

The supported lexical answer was specific to the price objection and consistent with the playbook guidance on comparison basis and total cost. It paraphrased the guidance and returned zero verified excerpts, so the UI showed no citation. The unsupported and ambiguous inputs produced appropriate local responses. This sample does not compare the other three approaches or establish answer quality across the dataset.

## Usage and cost

- **Groq:** Six provider responses reported **7,033 input tokens and 3,206 completion tokens** on `openai/gpt-oss-120b`. This includes the failed adaptive assessment. One additional browser chat submission could have invoked Groq. Its response and token usage were not captured, so the observed total excludes it. At the published rates of US$0.33 and US$0.71 per million input and output tokens respectively, the six observed responses estimate to **US$0.0046**. No account invoice or effective rate was verified. [Groq model pricing](https://console.groq.com/docs/models)
- **Simli:** One token request and one observed video session. The browser timing is connection evidence. No billable minutes or account charges were available. [Simli pricing](https://www.simli.com/pricing)
- **Cartesia:** One initial speech-enabled browser submission. No synthesis response, character count or invoice was captured for that submission.
- **Deepgram:** Zero connections in this phase. No transcription usage or cost.
- The automated reviewer rejected the initial combined launch because it counted every turn endpoint POST as a potential model call. That command did not run. The smaller Guided Practice batch measured two model calls and four local-only responses. The remaining buyer, assessment and Ask probes were kept within the observed and reserved Phase 1 request limit.

## Defect fixed and verification

The live assessor failure gave the learner no indication that the conversation was saved or how to retry coaching. It also left operators unable to distinguish incomplete output, schema errors and bad evidence. The backend now returns a specific recovery message directing the learner to **Get coaching** and records one of those three failure categories without publishing model output or quotations. It continues to withhold invalid scores and keeps the completed transcript available. This fixes recovery messaging and diagnostics. The original live response’s loss of detail means the precise cause of that response remains unknown. [Adaptive assessment](src/adaptive/assessment.py) · [Turn error handling](src/turns.py)

Three regression cases reproduced the generic error with incomplete output, invalid structure and an invented quotation. All now verify that the learner gets the recovery message, the completed transcript stays intact and a subsequent valid review succeeds. **129 backend tests passed**, including all 16 adaptive tests. Python compilation and `git diff --check` passed. **Restart the running backend from the credential-injected desktop terminal before live verification of this fix.** This change requires no frontend rebuild.

## Phase 1 benchmark procedure

Live adaptive assessment remains the release blocker seen in this smoke. Verify the fix after restarting the backend, then approve a new allocation before the broader benchmark run. Keep paid execution in the desktop terminal where Proton Pass already injects the credentials. Run from the repository root, with output directed to the private validation directory. The app’s readiness flags establish configuration. Individual calls establish provider access.

With separate approval, the original grading set needs up to 30 calls, the challenge set up to 30 more, and the adaptive fixture up to 54 buyer calls. Run the four Ask Nathan arms on the same 12 challenge questions for up to 72 combined calls. Review the produced answers blind for correctness, grounding, clarification, abstention, claim support and citation support. Report elapsed time and selection and generation tokens separately. The default arm includes local scope rules while the comparison arms use their own selection or verification decisions. [Answer evaluator](src/ingestion/evaluate_answers.py)

```sh
pass_bin="$HOME/.local/bin/pass-cli"
# Set qa_dir to the private validation directory used for the desktop run.
"$pass_bin" run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_grades \
  --dataset data/eval_qa_dataset.json --max-calls 30 > "$qa_dir/grading-original.json"
"$pass_bin" run --env-file .env.pass -- .venv/bin/python -m src.ingestion.evaluate_grades \
  --dataset data/grading_challenge_eval.json --repeats 3 --max-calls 30 > "$qa_dir/grading-challenge.json"
"$pass_bin" run --env-file .env.pass -- env TUTOR_ADAPTIVE_BUYER=groq \
  .venv/bin/python -m src.ingestion.evaluate_adaptive --live --max-calls 54 > "$qa_dir/adaptive-fixture.json"
for approach in keyword full-playbook llm-select llm-verify; do
  case "$approach" in
    keyword|full-playbook) cap=12 ;;
    llm-select|llm-verify) cap=24 ;;
  esac
  "$pass_bin" run --env-file .env.pass -- env TUTOR_SEARCH_MODE=legacy-keyword \
    .venv/bin/python -m src.ingestion.evaluate_answers data/playbook_challenge_eval.json \
    --approach "$approach" --max-calls "$cap" > "$qa_dir/ask-$approach.json"
done
```

The adaptive fixture checks transition and disclosure outcomes. The app walkthrough also needs all three difficulties for each scenario, including the fixture’s missing incumbent-beginner cell, and independent review of complete transcripts and coaching. At six replies and one assessment per conversation, the nine walkthroughs add up to 63 requests. The Phase 2 approvals and results are recorded above.

For live voice, repeat synthetic speech in English and Mandarin and exercise pauses, overlap, interruption and recovery on Rive and Simli. Use browser telemetry for output-clock timing and an external recording or calibrated loopback for acoustic timing. Use a physical display and audio capture to assess caption sync and lip sync. The telemetry command can calculate estimates given verified per-unit account rates. Reconcile those estimates with actual bills before comparing modes. [Telemetry estimator](src/ingestion/report_telemetry.py)
