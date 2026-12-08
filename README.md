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

Set `GROQ_API_KEY` for coaching and rubric assessment. Set `CARTESIA_API_KEY` for spoken replies and `DEEPGRAM_API_KEY` for the microphone. The app starts without keys so the website, scenario selection, and local retrieval can be tested. Use `/readyz` to check which providers are configured.

Choose **Practice** for scored scenarios or **Ask Nathan** for open-ended coaching. Turn on the microphone to speak or open the keyboard control to type. Subtitles sit over the avatar while you talk. Use **Transcript** to revisit the conversation, the scenario indicator for the current objection and skip action, and **View feedback** to review assessment details. A practice round ends with its recorded results.

### Try the Simli video avatar

Add `SIMLI_API_KEY` to the backend environment. If you use Proton Pass, add `SIMLI_API_KEY=pass://SHARE_ID/ITEM_ID/FIELD` to your local `.env.pass` using your actual item reference, then restart `./run.sh`. Keep `CARTESIA_API_KEY` configured. Sales Tutor uses Simli’s Daniel preset by default. Set `SIMLI_FACE_ID` to choose another face. Cartesia synthesizes spoken replies in English in both avatar modes.

In **Call settings**, select **Photorealistic**, then choose **Start practice**. Both avatars play the original Cartesia audio in the browser. Simli receives a 16 kHz copy for lip sync, and the browser uses the muted WebRTC audio track to time the start of local playback. Select **Animated** to end the video session and switch back to Rive. Rive opens by default and returns if the video connection fails or expires. Each video session is capped at five minutes with a one-minute idle timeout and uses your Simli account quota.

## Content and evaluation

- Edit coaching guidance in [data/sales_playbook.json](data/sales_playbook.json). Keep each entry’s ID stable. The chat uses these passages and shows them in the expandable **Thinking** section.
- Edit practice questions and numbered criteria in [data/sales_scenarios.json](data/sales_scenarios.json). Change the scenario version when revising its rubric. The original grading prompt returns a score and feedback for the current scenario. The app looks up the rubric by scenario ID and selects the next question. Coaching searches the playbook.
- Run `python -m src.vectorstore.evaluate` to check the keyword search against the local smoke set. The [playbook test questions](data/playbook_eval.json) include paraphrases and queries with no relevant answer.
- Run the semantic and hybrid comparisons in a separate embedding environment with ChromaDB 1.5.5, Sentence Transformers 5.3.0, and the local fine-tuned checkpoint. Set `EMBEDDING_MODEL_PATH` if it lives outside `models/finetuned-minilm-sales-tutor`. Use `--mode semantic` or `--mode hybrid` with the evaluator. The index identity includes the playbook and checkpoint fingerprints. Set `TUTOR_SEARCH_MODE` after evaluating a configuration locally.
- Set `GROQ_MODEL` and `GROQ_GRADER_MODEL` to compare coaching and grading models independently. Run `python -m src.ingestion.evaluate_grades --dataset path/to/scored_answers.json` against reviewed answers. This calls Groq and uses the same grader and scoring as the app. By default it uses the synthetic examples in [data/eval_qa_dataset.json](data/eval_qa_dataset.json). A human-scored set uses the same `scenario_id`, `rep_answer_query`, and `expected_score` fields. The notebook environment is documented by `requirements.txt`.

## Streaming and deployment

- Run the built site and API on one HTTPS origin. Preserve the streaming response headers at the reverse proxy and configure a request body limit. The backend serves only the published browser assets, with Rive and microphone processing loaded on demand.
- Set `TUTOR_ENV=production` and a random `TUTOR_SESSION_SECRET` of at least 32 characters on an HTTPS host. The app issues signed guest cookies and enforces per-address quotas. Run one API worker for the in-memory session store. Sessions expire after an hour of inactivity and **Clear chat** deletes the active transcript and practice state.
- Configure `WEBRTC_STUN_URL` and, if needed, backend `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, and `WEBRTC_TURN_PASSWORD` for deployment outside the local network. Test the microphone from the networks and browsers your reps use.
- Tune `STT_ENDPOINT_MS`, `TUTOR_AUDIO_SAMPLE_RATE`, and `TUTOR_AUDIO_ENCODING` from timed voice trials. The default is a 500 ms endpoint, 44.1 kHz audio, and 32-bit PCM. The browser also supports 16-bit PCM.
- Correlate the structured server and browser timing records by trace ID. They record model, retrieval, text delivery, speech connection, first PCM, scheduled audible output, underruns, and the outcome when available.

## Verify

```sh
.venv/bin/python -m pip install -r requirements-test.txt
npm test --prefix frontend
npm run build --prefix frontend
.venv/bin/python -m src.vectorstore.evaluate
.venv/bin/python -m playwright install chromium
.venv/bin/python -m pytest -q tests/backend tests/e2e/test_practice_session.py
```

The browser practice tests use local provider fixtures and a real WebRTC connection. Measure model quality, actual provider latency, cost per practice session, and headset sync in staging before a pilot.
