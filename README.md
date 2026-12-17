# Sales Tutor

Sales practice and coaching through React, FastAPI, Nathan’s Rive avatar, and optional microphone and spoken replies. The HTTP API, website, and terminal share the same practice session logic.

## Run the application

Use Python 3.11 and Node 22.22 or later.

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements-app.txt
npm ci --prefix frontend
npm run build --prefix frontend
.venv/bin/python -m uvicorn src.api:app --ws websockets-sansio
```

Open http://127.0.0.1:8000. Update the React build after changing the frontend. Run `./run.sh` for development with Vite’s proxy. Run `.venv/bin/python -m src.main` for terminal practice.

Set `GROQ_API_KEY` for coaching and rubric assessment. Set `CARTESIA_API_KEY` for spoken replies and `DEEPGRAM_API_KEY` for the microphone. The app starts without keys so the website, scenario selection, and local retrieval can be tested. Use `/readyz` to check which providers are configured. Practice can show usable coaching when a grade is unavailable. A total requires a complete assessment with verified transcript evidence.

Choose **Practice** to start with one of ten prospect objections, or **Ask Nathan** for open-ended coaching. Turn on the microphone or use the keyboard. After each response, Nathan gives one coaching priority. Choose **Retry objection** to hear the same prompt and apply the feedback, or **Next scenario** to advance. Use **Read objection** to revisit the prompt or skip it before answering. **Review feedback** shows the five competency levels, supporting quotes, reasons, any critical errors, and comparisons with the preceding attempt. **Transcript → Practice history** opens earlier attempts. At the end of the round, open **Practice summary** to review your results.

Switching training modes closes the current microphone connection and clears unsent text and reply notices. Turn the microphone back on if you want to speak in the new mode.

### Experimental Adaptive Role-play

Set `TUTOR_ADAPTIVE_ENABLED=1` on the backend to show **Role-play** alongside **Practice** and **Ask Nathan**. Choose pricing and ROI, an incumbent supplier, or timing and internal approval, then choose a difficulty. Nathan stays in character through multiple responses. Use **End conversation** or say “end this role-play” to finish early and receive coaching on the available evidence. **Review coaching** links to the relevant transcript turns. Choose **Retry scenario** to start again with the same scenario version and difficulty.

The buyer defaults to Groq. Set `TUTOR_ADAPTIVE_BUYER=rules` for a local scripted preview. Groq is still required to assess a conversation with learner responses. Optional `TUTOR_ADAPTIVE_BUYER_MODEL` and `TUTOR_ADAPTIVE_GRADER_MODEL` settings override the model for those respective calls. The feature flag defaults to off. Keep the experimental mode on a controlled test deployment while provider reliability and learning effectiveness are evaluated. [Adaptive Role-play implementation and verification](ADAPTIVE_ROLEPLAY_REPORT.md)

On a test backend, `TUTOR_ADAPTIVE_DIALOGUE=constrained` enables experimental English reactions and follow-ups on eligible turns. The renderer uses Groq even when the behavioural policy runs in `rules` mode. The server authorises the move and its disclosures, then validates the selected wording before committing the turn. Invalid or unavailable dialogue uses the authorised scripted reply. [Assessment and dialogue evaluation](AI_QUALITY_IMPROVEMENT_REPORT.md)

### Check your call setup and set your languages

Open **Call settings → Call setup** to check the microphone level, read a test phrase to see its transcription, and play a short reply to check your speakers and the avatar’s lip sync. Opening Call setup pauses the live conversation microphone. Close the panel and turn the microphone back on when you’re ready to talk to Nathan. The test phrase and sample reply stay out of the conversation transcript. A speaker test tone plays when the voice sample is unavailable.

Choose English or Simplified Chinese under **Interface language** for menus, labels, and notices. This preference is saved in the browser. Use **Conversation language** separately to set the language Nathan speaks and the microphone transcribes.

Open **Call settings → Call presets** and choose **Save current settings** to save a named combination of avatar mode, video profile, conversation language, captions, and spoken replies. Select **Apply** next to a preset to switch to it. Presets are saved in the current browser and do not turn on the microphone.

Under **Call settings → Microphone mode**, choose **Push-to-talk**, then select **Enable push-to-talk** on the call controls. Hold **Hold to talk** with a mouse or touch, or focus the button and hold Space or Enter. Release to send once transcription finishes. The microphone sends speech only while the button is held. Select **Hands-free** to use automatic turn detection.

Open **Call settings → Caption preferences** to preview and change the caption size, contrast, and how long the last timed caption stays visible after Nathan finishes speaking. These preferences are saved in the browser independently of the **Captions** toggle.

Open **Call settings → Conversation language** and choose **English** or **普通话（简体中文）**. The choice applies to typed and spoken replies across Guided Practice, Ask Nathan and Adaptive Role-play. If the mic is on, it reconnects with the new language. Existing transcript turns and saved feedback retain the language in which they were generated. In Mandarin, Ask Nathan searches the English playbook using mapped sales terms and keeps verified quotations in their original wording. [Deepgram language support](https://developers.deepgram.com/docs/models-languages-overview) · [Cartesia Sonic model documentation](https://docs.cartesia.ai/build-with-cartesia/tts-models/latest)

Open **Transcript** to search by keyword, bookmark turns, or select excerpts and download them as a plain-text file. Bookmarks are saved in the current browser and cleared when you clear chat history.

### Choose a video avatar

For video, configure `SIMLI_API_KEY` and `CARTESIA_API_KEY` in the backend environment. With Proton Pass, add `SIMLI_API_KEY=pass://SHARE_ID/ITEM_ID/FIELD` to `.env.pass` using your actual item reference, then restart `./run.sh`. In **Call settings**, select **Photorealistic** and choose **Daniel** or **Mei** under **Video avatar**. Switching during video reconnects Simli and uses the new avatar’s paired Cartesia voice for the next reply. The browser remembers your language and video avatar selections. [Simli preset faces](https://docs.simli.com/api-reference/preset-faces) · [Cartesia voice catalog](https://signalwire.com/docs/platform/voice/tts/cartesia)

| Setting | Backend environment variables |
| --- | --- |
| Animated avatar voices | `CARTESIA_VOICE_ID` for English and `CARTESIA_MANDARIN_VOICE_ID` for Mandarin |
| Daniel face, display name and voices | `SIMLI_FACE_ID`, `SIMLI_AVATAR_NAME`, `SIMLI_VOICE_ID`, `SIMLI_MANDARIN_VOICE_ID` |
| Mei face and voices | `SIMLI_MEI_FACE_ID`, `SIMLI_MEI_VOICE_ID`, `SIMLI_MEI_MANDARIN_VOICE_ID` |

Daniel shares the animated avatar’s voices by default. Mandarin uses Cartesia’s Tao voice for both and Jing for Mei. The browser plays the original Cartesia audio and sends Simli a 16 kHz copy for lip sync. The muted WebRTC audio track helps time local playback. **Animated** ends the video session. Rive opens by default and returns if video fails or expires. A Simli session uses your account quota and lasts up to five minutes, with a one-minute idle timeout. [Cartesia Mandarin voice samples](https://www.cartesia.ai/languages/chinese)

If speech is unavailable or stops mid-reply, the full reply is available in the transcript. Check `/readyz` for the `speech` flag and the backend’s synthesis logs for configuration errors, provider failures or an incomplete stream. Restart the backend after changing voice overrides in the environment or `.env.pass`.

### Set an office background for Simli

Upload [the daylight office image](frontend/src/assets/simli-daylight-office.webp) once using the same Simli account as the app. Simli's Trinity-2 renderer places it behind Nathan inside the streamed video. With Proton Pass, run the following from the project root. If your environment already has `SIMLI_API_KEY`, run the Python command directly.

```sh
pass-cli run --env-file .env.pass -- .venv/bin/python - <<'PYTHON'
import os
import httpx

with open("frontend/src/assets/simli-daylight-office.webp", "rb") as photo:
    response = httpx.post(
        "https://api.simli.ai/assets/backgrounds",
        headers={"x-simli-api-key": os.environ["SIMLI_API_KEY"]},
        files={"image": ("simli-daylight-office.webp", photo, "image/webp")},
        timeout=60,
    )
response.raise_for_status()
print("SIMLI_BACKGROUND_ID=" + response.json()["id"])
PYTHON
```

Add the printed line to `.env.pass` or your backend environment, restart the backend, and start a new **Photorealistic** session. An unset ID uses the face’s original background. The image ID must come from the account that owns the Simli API key. See [Simli’s background documentation](https://docs.simli.com/api-reference/trinity-2/backgrounds).

## Content and evaluation

- Edit coaching guidance in [data/sales_playbook.json](data/sales_playbook.json). Keep each entry’s ID stable. Ask Nathan shows **Playbook sources** for exact sentences reproduced in the answer.
- Edit the ten practice questions and their requirements in [data/sales_scenarios.json](data/sales_scenarios.json). Bump the scenario version when editing a question or changing its requirements. The active scenario is recorded when presented so a retry reuses it even after a catalog edit. Mandarin prompts and sales search terms live in [src/mandarin.py](src/mandarin.py). Adaptive translations and disclosure cues live in [data/adaptive_mandarin.json](data/adaptive_mandarin.json) and are matched by scenario version.
- Run `python -m src.vectorstore.evaluate` to check the keyword search against the local smoke set. The [playbook test questions](data/playbook_eval.json) include paraphrases and queries with no relevant answer.
- Ask Nathan checks for sales context before searching and defaults to the original lexical ranking. If a mixed question contains an unverifiable product detail and there is no playbook match for the coaching portion, Nathan explains both limits. Compare the `keyword`, `semantic` and `hybrid` settings with the evaluator’s `--mode` flag. Semantic and hybrid use the optional local inference worker configured through `TUTOR_SEMANTIC_PYTHON` and `EMBEDDING_MODEL_PATH`. See the [inference setup and comparison](POST_AUDIT_REPORT.md#optional-inference-runtime).
- Set `GROQ_MODEL` and `GROQ_GRADER_MODEL` independently. The app sends the current transcript, scenario, shared behavioural anchors and relevant playbook excerpts to the grader with a JSON schema in the prompt. The backend validates the returned assessment and transcript quotations before calculating a total and comparing attempts.
- The default competency weights are 15 acknowledgement, 25 diagnosis, 30 relevant and accurate response, 15 communication quality, and 15 appropriate next step. Override them through `TUTOR_COMPETENCY_WEIGHTS` as a JSON object with all five IDs from [src/rubric.py](src/rubric.py) and positive integer values. Weights are normalised and fixed per round. Change the rubric or prompt version when materially changing the grading criteria or instructions.
- Run `.venv/bin/python -m src.ingestion.evaluate_grades` for the [30 synthetic regression examples](data/eval_qa_dataset.json). It calls live Groq and compares with the original synthetic labels. Human calibration uses a separate workflow. See [Guided Practice operations](docs/guided-practice.md) for the database schema, consented exports, human grading, and latency and cost reports.
- Run the extended [synthetic grading](data/grading_challenge_eval.json) or [retrieval challenge](data/playbook_challenge_eval.json) datasets with the respective evaluator’s `--dataset` flag. The grading evaluator’s `--repeats` flag measures consistency across live model calls. See the [audit report](AUDIT_REPORT.md) for evidence and the pilot protocol.

## Streaming and deployment

- Run the built site and API on one HTTPS origin. Preserve the streaming response headers at the reverse proxy and configure a request body limit. The backend serves only the published browser assets, with Rive and microphone processing loaded on demand.
- Set `TUTOR_ENV=production` and a random `TUTOR_SESSION_SECRET` of at least 32 characters on an HTTPS host. The app issues signed guest cookies and enforces per-address quotas. Run one API worker to keep in-flight cancellation and Ask Nathan history local to the same process. Practice attempts persist in SQLite. **Clear chat** deletes the current browser session’s practice records and clears its active transcript.
- Configure `TUTOR_RETENTION_DAYS` for saved practice. Learners can resume in the same browser with valid session access. See [Guided Practice operations](docs/guided-practice.md#practice-data-and-migration) for retention and operator-assisted deletion.
- Configure `WEBRTC_STUN_URL` and, if needed, backend `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, and `WEBRTC_TURN_PASSWORD` for deployment outside the local network. Test the microphone from the networks and browsers your reps use.
- Tune `STT_ENDPOINT_MS`, `TUTOR_AUDIO_SAMPLE_RATE`, and `TUTOR_AUDIO_ENCODING` from timed voice trials. The default is a 500 ms endpoint, 44.1 kHz audio, and 32-bit PCM. The browser also supports 16-bit PCM.
- Capture the structured server and browser logs to compare speech completion to browser audio output, track interruption timing, and estimate provider costs. The log records share a server trace ID or client turn ID.

## Verify

```sh
.venv/bin/python -m pip install -r requirements-test.txt
npm run lint --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
.venv/bin/python -m src.vectorstore.evaluate
.venv/bin/python -m playwright install chromium
.venv/bin/python -m pytest -q tests/backend tests/e2e/test_practice_session.py tests/e2e/test_adaptive_roleplay.py
.venv/bin/python -m src.ingestion.evaluate_adaptive
```

The browser practice tests use local provider fixtures and a real WebRTC connection. Measure model quality, actual provider latency, cost per practice session, and headset sync in staging before a pilot. See the [full QA report](FULL_QA_REPORT.md) for verified coverage, benchmark results, and the remaining deployment checks.
