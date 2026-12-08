import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, ChevronDown, List, ScrollText } from 'lucide-react';
import officeBackdrop from './assets/sales-office.webp?inline';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { CallStage, IconButton } from './components/CallStage';
import { ConversationDrawer } from './components/ConversationDrawer';
import { appendPhonemeCues, audioTimeAt, captionAt, createSpeechChunk, mouthAtTime, SPEECH_PREROLL_SECONDS } from './components/nathanSpeech';
import { createSimliPcm, simliLeadIn, watchSimliOnset } from './components/simliAudio';
import { readSimliStage } from './components/simliStage';
import { useVideoAvatar } from './hooks/useVideoAvatar';
import { applyTheme, otherTheme, readTheme, themeAction } from '../../src/static/theme';

const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;
const SOUND_KEY = 'sales-tutor-spoken-replies';
const CAPTIONS_KEY = 'sales-tutor-captions';

function reportTurn(turn) {
  if (!turn.traceId || !navigator.sendBeacon) return;
  const end = performance.now() - turn.startedAt;
  const data = {
    trace_id: turn.traceId, input: turn.input, end_ms: end, first_text_ms: turn.firstTextMs,
    first_audio_ms: turn.firstAudioMs <= end ? turn.firstAudioMs : undefined,
    speech_final_ms: turn.speechFinalMs, buffer_underruns: turn.underruns,
  };
  navigator.sendBeacon('/api/telemetry', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}

function decodeAudio(data) {
  return Uint8Array.from(atob(data), character => character.charCodeAt(0));
}

function audioSamples(bytes, encoding) {
  if (encoding === 'pcm_s16le') return Float32Array.from(new Int16Array(bytes.buffer), value => value / 32768);
  return new Float32Array(bytes.buffer);
}

function waitForIce(peer, signal) {
  if (!peer.iceGatheringState || peer.iceGatheringState === 'complete' || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', finish);
      peer.removeEventListener('icegatheringstatechange', changed);
      resolve();
    };
    const changed = () => { if (peer.iceGatheringState === 'complete') finish(); };
    const timeout = setTimeout(finish, 2200);
    peer.addEventListener('icegatheringstatechange', changed);
    signal.addEventListener('abort', finish, { once: true });
  });
}

const STATUS = {
  idle: 'Ready',
  connecting: 'Connecting microphone',
  listening: 'Listening',
  transcribing: 'Transcribing',
  preparing: 'Preparing reply',
  speaking: 'Nathan speaking',
  evaluating: 'Evaluating response',
  detected: 'You’re speaking',
  feedback: 'Feedback available',
  complete: 'Practice complete',
  ended: 'Practice ended',
  error: 'Connection issue',
  video: 'Connecting video',
};

function closeVoiceConnection(connection) {
  if (!connection) return;
  clearTimeout(connection.timeout);
  connection.controller.abort();
  connection.pc?.close();
  connection.stream?.getTracks().forEach(track => track.stop());
  void connection.vad?.destroy().catch(() => {});
}

function stopReplyAudio(turn) {
  clearTimeout(turn.playbackTimer);
  turn.stopVideoClock?.();
  turn.pendingAudio.length = 0;
  const video = turn.video;
  if (video) {
    turn.video = null;
    video.onLost = null;
    if (turn.sentVideoAudio) {
      try {
        video.client.ClearBuffer();
      } catch {
        video.fail();
      }
    }
  }
  for (const source of turn.sources) {
    source.onended = null;
    source.stop();
    source.disconnect();
  }
  turn.sources.clear();
}

function App() {
  const [sessionId] = useState(() => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-'));
  const [messages, setMessages] = useState([]);
  const [theme, setTheme] = useState(readTheme);
  const [inputValue, setInputValue] = useState('');
  const [voiceState, setVoiceState] = useState('idle');
  const [speechActive, setSpeechActive] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [replyState, setReplyState] = useState('idle');
  const [clearing, setClearing] = useState(false);
  const [chatFeedback, setChatFeedback] = useState(null);
  const [quiz, setQuiz] = useState(null);
  const [asking, setAsking] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [line, setLine] = useState(null);
  const [roundStart, setRoundStart] = useState(0);
  const [recentScore, setRecentScore] = useState(null);
  const [captions, setCaptions] = useState(() => localStorage.getItem(CAPTIONS_KEY) !== 'off');
  const [spokenReplies, setSpokenReplies] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const [videoStage, setVideoStage] = useState(null);
  const { current: videoAvatar, video, audio, mode, notice, toggle: toggleAvatar, needsPlay, playVideo } = useVideoAvatar();

  const audioContextRef = useRef(null);
  const voiceRef = useRef(null);
  const activeReply = useRef(null);
  const nextTurnId = useRef(0);
  const clearPending = useRef(false);
  const chatLog = useRef(null);
  const keyboardControl = useRef(null);
  const captionHandoff = useRef(null);
  const composerInput = useRef(null);
  const followChat = useRef(true);
  const askRef = useRef(false);
  const spokenRef = useRef(spokenReplies);

  const voiceActive = voiceState !== 'idle';
  const practicing = quiz?.phase === 'question';
  const finishedPractice = quiz?.phase === 'complete' || quiz?.phase === 'ended';
  const assessments = messages.filter(message => message.assessment && message.turnId >= roundStart);
  const assessed = assessments.at(-1);
  const idleStatus = quiz?.phase === 'complete' || quiz?.phase === 'ended' ? quiz.phase
    : quiz?.feedback && !asking ? 'feedback' : 'idle';
  const status = replyState !== 'idle' ? replyState : mode === 'connecting' ? 'video'
    : speechActive ? 'detected' : voiceActive ? voiceState : voiceError || chatFeedback?.error ? 'error' : idleStatus;

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    if (!line || line.speaker !== 'You') return;
    const timer = setTimeout(() => setLine(current => current === line ? null : current), 4500);
    return () => clearTimeout(timer);
  }, [line]);

  useEffect(() => {
    if (!recentScore) return;
    const timer = setTimeout(() => setRecentScore(null), 6500);
    return () => clearTimeout(timer);
  }, [recentScore]);

  const toggleTheme = () => {
    const next = otherTheme(theme);
    applyTheme(next, true);
    setTheme(next);
  };

  const updateReply = useCallback((turn, changes) => {
    setMessages(previous => previous.map(message => (
      message.turnId === turn.id ? { ...message, ...changes } : message
    )));
  }, []);

  const prepareAudio = useCallback(() => {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
        audioContextRef.current = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
      }
      const context = audioContextRef.current;
      if (context.state === 'suspended') void context.resume().catch(() => {});
      return context;
    } catch {
      return null;
    }
  }, []);

  const finishReply = useCallback(turn => {
    if (activeReply.current !== turn) return;
    clearTimeout(turn.playbackTimer);
    cancelAnimationFrame(turn.textFrame);
    if (turn.video) turn.video.onLost = null;
    activeReply.current = null;
    setReplyState('idle');
    if (turn.streamFinished && !turn.canceled && turn.text && (!turn.mediaDuration || !turn.captionWords.length)) {
      const fallback = { speaker: 'Nathan', text: turn.text };
      // Leave a brief reading window for a submitted response when Nathan has no timed captions.
      const delay = turn.input === 'control' ? 0 : 700 - (performance.now() - turn.startedAt);
      if (delay > 0) captionHandoff.current = setTimeout(() => setLine(fallback), delay);
      else setLine(fallback);
    }
    if (turn.summary && !clearPending.current) setDrawer(current => current ?? 'summary');
    reportTurn(turn);
  }, []);

  const finishPlayback = useCallback(turn => {
    if (activeReply.current !== turn || turn.pendingAudio.length || turn.sources.size) return;
    clearTimeout(turn.playbackTimer);
    const settle = () => {
      if (activeReply.current !== turn || turn.sources.size) return;
      if (turn.streamFinished) finishReply(turn);
      else setReplyState('preparing');
    };
    // A source can finish rendering while its last samples are still queued at the output.
    const remaining = turn.audio?.state === 'running' ? turn.audioEnd - audioTimeAt(turn.audio, performance.now()) : 0;
    if (remaining > 0.005) turn.playbackTimer = setTimeout(settle, remaining * 1000);
    else settle();
  }, [finishReply]);

  const sampleSpeech = useCallback(displayTime => {
    const turn = activeReply.current;
    if (turn?.audio?.state !== 'running') return null;
    return mouthAtTime(turn.audioChunks, turn.visemes, audioTimeAt(turn.audio, displayTime));
  }, []);

  const clearUserCaption = useCallback(() => setLine(current => current?.speaker === 'You' ? null : current), []);

  const readCaption = useCallback(() => {
    const turn = activeReply.current;
    if (turn?.audio?.state !== 'running') return '';
    return captionAt(turn.audioChunks, turn.captionWords, audioTimeAt(turn.audio, performance.now()));
  }, []);

  const cancelReply = useCallback(({ quiet = false } = {}) => {
    const turn = activeReply.current;
    if (!turn) return;
    turn.canceled = true;
    turn.controller.abort();
    stopReplyAudio(turn);
    finishReply(turn);
    if (!quiet && !turn.streamFinished) setChatFeedback({ message: 'Reply canceled.' });
  }, [finishReply]);

  const sendReply = useCallback(async (text, options = {}) => {
    if (!text.trim() || activeReply.current || clearPending.current) return;
    const action = options.action ?? (askRef.current ? 'ask' : 'auto');
    const speak = spokenRef.current;
    const audio = speak ? prepareAudio() : null;
    const videoSession = audio && videoAvatar.current?.ready ? videoAvatar.current : null;
    const id = options.id ?? ++nextTurnId.current;
    const clientId = options.clientId ?? `${sessionId}-${id}`;
    const turn = {
      id,
      controller: new AbortController(),
      audio,
      video: videoSession,
      pendingAudio: [],
      input: options.input ?? 'text',
      startedAt: performance.now(),
      speechFinalMs: options.speechFinalMs,
      underruns: 0,
      audioEnd: 0,
      mediaDuration: 0,
      sources: new Set(),
      audioChunks: [],
      visemes: [],
      captionWords: [],
      streamFinished: false,
    };
    activeReply.current = turn;
    const playAudio = (samples, rate, preroll = SPEECH_PREROLL_SECONDS) => {
      const audioBuffer = turn.audio.createBuffer(1, samples.length, rate);
      audioBuffer.getChannelData(0).set(samples);
      const source = turn.audio.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(turn.audio.destination);

      const now = turn.audio.currentTime;
      const start = turn.audioEnd > now ? turn.audioEnd : now + preroll;
      if (turn.audioChunks.length && turn.audioEnd < now) turn.underruns++;
      const chunk = createSpeechChunk(start, turn.mediaDuration, samples, rate);
      if (turn.firstAudioMs === undefined) {
        const firstVoice = chunk.levels.findIndex(level => level > 0.014);
        if (firstVoice >= 0) {
          const at = performance.now();
          turn.firstAudioMs = at - turn.startedAt
            + Math.max(0, start + firstVoice * chunk.step - audioTimeAt(turn.audio, at)) * 1000;
        }
      }
      source.onended = () => {
        turn.sources.delete(source);
        source.disconnect();
        finishPlayback(turn);
      };
      source.start(start);
      turn.sources.add(source);
      turn.audioEnd = chunk.end;
      turn.audioChunks.push(chunk);
      turn.mediaDuration += audioBuffer.duration;
      setReplyState('speaking');
    };

    const startVideoAudio = (synced = false) => {
      turn.stopVideoClock?.();
      turn.stopVideoClock = null;
      const queued = turn.pendingAudio.splice(0);
      if (activeReply.current !== turn || turn.audio?.state !== 'running') return;
      turn.playingVideoAudio = true;
      // The remote onset already includes Cartesia's leading silence.
      let leadIn = synced ? simliLeadIn(queued) : 0;
      for (const { samples, rate } of queued) {
        const skip = Math.min(samples.length, Math.round(leadIn * rate));
        leadIn = Math.max(0, leadIn - skip / rate);
        turn.mediaDuration += skip / rate;
        if (skip < samples.length) playAudio(samples.subarray(skip), rate, synced ? 0 : SPEECH_PREROLL_SECONDS);
      }
      finishPlayback(turn);
    };
    if (videoSession) {
      videoSession.onLost = () => {
        turn.video = null;
        startVideoAudio();
      };
    }
    followChat.current = true;
    clearTimeout(captionHandoff.current);
    setLine(turn.input === 'control' ? null : { speaker: 'You', text });
    setChatFeedback(null);
    setReplyState('preparing');
    if (options.id) updateReply(turn, { content: '', explanation: null, assessment: null });
    else setMessages(previous => [...previous,
      { role: 'user', key: `user-${id}`, content: text },
      { role: 'avatar', key: `tutor-${id}`, turnId: id, content: '' },
    ]);

    let idleTimeout;
    const resetIdleTimeout = () => {
      clearTimeout(idleTimeout);
      idleTimeout = setTimeout(() => turn.controller.abort(), CHAT_IDLE_TIMEOUT_MS);
    };
    resetIdleTimeout();
    let reader;
    try {
      const response = await fetch('/api/chat_stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text, session_id: sessionId, turn_id: clientId, action, speak,
        }),
        signal: turn.controller.signal,
      });
      if (!response.ok || !response.body) throw new Error('The tutor is unavailable. Please try again.');
      if (activeReply.current !== turn) return;

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let raw = '';
      let content = '';
      let buffer = '';
      let published = '';
      const publishText = () => {
        turn.textFrame = undefined;
        if (activeReply.current === turn && content !== published) {
          published = content;
          updateReply(turn, { content });
        }
      };
      while (!turn.streamFinished) {
        const { value, done } = await reader.read();
        if (activeReply.current !== turn) return;
        if (done) break;
        resetIdleTimeout();
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop();

        for (const event of events) {
          if (!event.startsWith('data:')) continue;
          const payloadText = event.slice(5).trim();
          if (payloadText === '[DONE]') continue;
          let payload;
          try {
            payload = JSON.parse(payloadText);
          } catch {
            continue;
          }
          if (!payload || typeof payload !== 'object') continue;
          if (payload.trace_id) turn.traceId = payload.trace_id;
          if (payload.type === 'error') {
            throw new Error(payload.message || 'The tutor couldn’t reply. Please try again.');
          }
          if (payload.type === 'evaluating') {
            setReplyState('evaluating');
          } else if (payload.type === 'chunk' && typeof payload.content === 'string') {
            raw += payload.content;
            if (payload.format === 'text') content = raw.trim();
            else {
              const taggedSpeech = raw.match(/<speech>([\s\S]*?)(?:<\/speech>|$)/i);
              const plainText = raw.trimStart().startsWith('<') ? '' : raw;
              content = (taggedSpeech ? taggedSpeech[1].replace(/<(?:\/[a-z]*)?$/i, '') : plainText).trim();
            }
            if (content && turn.firstTextMs === undefined) {
              turn.firstTextMs = performance.now() - turn.startedAt;
              setReplyState(state => state === 'evaluating' ? 'preparing' : state);
              publishText();
            } else if (turn.textFrame === undefined) turn.textFrame = requestAnimationFrame(publishText);
          } else if (payload.type === 'explanation') {
            updateReply(turn, { explanation: payload.content });
          } else if (payload.type === 'quiz' && payload.content) {
            const nextQuiz = payload.content;
            setQuiz(nextQuiz);
            if (nextQuiz.feedback) {
              updateReply(turn, { assessment: nextQuiz.feedback, assessmentNumber: nextQuiz.number - Number(nextQuiz.phase === 'question') });
              setRecentScore({ score: nextQuiz.feedback.score });
            }
            turn.summary = nextQuiz.phase === 'complete' || nextQuiz.phase === 'ended';
            if (nextQuiz.phase === 'question') {
              if (nextQuiz.number === 1) {
                setRoundStart(turn.id);
                setRecentScore(null);
              }
              askRef.current = false;
              setAsking(false);
            }
          } else if (payload.type === 'audio_unavailable') {
            turn.audioUnavailable = true;
          } else if (payload.type === 'audio_chunk' && turn.audio?.state === 'running') {
            try {
              const samples = audioSamples(decodeAudio(payload.content), payload.encoding);
              const rate = payload.sample_rate ?? AUDIO_SAMPLE_RATE;
              if (!samples.length) continue;
              const waitForVideo = turn.video && !turn.playingVideoAudio;
              if (waitForVideo) turn.pendingAudio.push({ samples, rate });
              if (turn.video) {
                const session = turn.video;
                turn.videoPcm ??= createSimliPcm(rate);
                try {
                  const pcm = turn.videoPcm(samples);
                  if (pcm.length) {
                    session.client.sendAudioData(pcm);
                    if (!turn.sentVideoAudio) {
                      turn.sentVideoAudio = true;
                      turn.stopVideoClock = watchSimliOnset(
                        turn.audio, session.audio, () => startVideoAudio(true), session.fail,
                      );
                    }
                  }
                } catch {
                  session.fail();
                }
              }
              if (!waitForVideo) playAudio(samples, rate, turn.video ? 0 : SPEECH_PREROLL_SECONDS);
            } catch (error) {
              console.error('Audio playback error', error);
            }
          } else if (payload.type === 'phoneme_timestamps' && turn.audio) {
            appendPhonemeCues(turn.visemes, payload.content, audioTimeAt(turn.audio, performance.now()));
          } else if (payload.type === 'word_timestamps' && turn.audio) {
            const { words, start, end } = payload.content ?? {};
            if (!Array.isArray(words) || !Array.isArray(start) || !Array.isArray(end)) continue;
            words.forEach((word, index) => {
              const from = start[index], to = end[index];
              if (typeof word !== 'string' || !Number.isFinite(from) || !Number.isFinite(to)) return;
              const previous = turn.captionWords.at(-1);
              if (!previous || from >= previous.start && (from !== previous.start || word !== previous.word)) {
                turn.captionWords.push({ word, start: from, end: to });
              }
            });
          } else if (payload.type === 'done') {
            if (payload.status === 'canceled') {
              cancelReply();
              return;
            }
            turn.streamFinished = true;
            break;
          }
        }
      }

      if (!turn.streamFinished) throw new Error('The reply was interrupted. Please try again.');
      if (!content) throw new Error('The tutor returned an empty reply. Please try again.');
      cancelAnimationFrame(turn.textFrame);
      publishText();
      turn.text = content;
      if (turn.pendingAudio.length && !turn.sentVideoAudio) startVideoAudio();
      const hasAudio = turn.mediaDuration || turn.pendingAudio.length;
      if (spokenRef.current && speak && (turn.audioUnavailable || !hasAudio)) {
        setChatFeedback({ message: hasAudio ? 'Speech stopped. The full reply is in the chat.' : 'Audio unavailable for this reply.' });
      }
      if (!turn.sources.size) finishPlayback(turn);
      else if (turn.audio.state !== 'running') {
        stopReplyAudio(turn);
        setChatFeedback({ message: 'Audio unavailable for this reply.' });
        finishReply(turn);
      }
    } catch (error) {
      if (activeReply.current !== turn) return;
      setChatFeedback({
        error: true,
        message: turn.controller.signal.aborted
          ? 'The tutor took too long to reply. Please try again.'
          : error.message,
        retry: { text, action, id, clientId, input: options.input },
      });
      turn.controller.abort();
      stopReplyAudio(turn);
      finishReply(turn);
    } finally {
      clearTimeout(idleTimeout);
      // Release the response after the terminal SSE event or a canceled turn.
      await reader?.cancel?.().catch(() => {});
    }
  }, [cancelReply, finishPlayback, finishReply, prepareAudio, sessionId, updateReply, videoAvatar]);

  const submitText = event => {
    event.preventDefault();
    const text = inputValue.trim();
    if (!text || activeReply.current || clearPending.current) return;
    setInputValue('');
    void sendReply(text);
    setKeyboardOpen(false);
    keyboardControl.current?.focus({ preventScroll: true });
  };

  const stopVoiceMode = useCallback((error = '') => {
    const connection = voiceRef.current;
    voiceRef.current = null;
    closeVoiceConnection(connection);
    setVoiceState('idle');
    setSpeechActive(false);
    setTranscript('');
    setVoiceError(error);
  }, []);

  const toggleVoiceMode = async () => {
    if (voiceRef.current) {
      stopVoiceMode();
      return;
    }

    if (spokenRef.current) prepareAudio();
    setVoiceError('');
    setVoiceState('connecting');
    const connection = { controller: new AbortController(), transcript: '' };
    voiceRef.current = connection;
    const isCurrent = () => voiceRef.current === connection;
    const connectionError = () => {
      if (isCurrent()) stopVoiceMode('Voice connection unavailable. Try turning the microphone on again.');
    };

    try {
      const config = await fetch('/api/voice_config', { signal: connection.controller.signal })
        .then(response => response.ok ? response.json() : {}).catch(() => ({}));
      if (!isCurrent()) return;
      const pc = new RTCPeerConnection({ iceServers: config.iceServers ?? [] });
      connection.pc = pc;
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') connectionError();
      };
      const channel = pc.createDataChannel('chat');
      channel.onclose = connectionError;
      channel.onopen = () => {
        if (!isCurrent()) return;
        clearTimeout(connection.timeout);
        setVoiceState('listening');
      };
      channel.onmessage = event => {
        if (!isCurrent() || clearPending.current) return;
        let result;
        try {
          result = JSON.parse(event.data);
        } catch {
          return;
        }
        if (result.type !== 'Results') return;
        const text = result.channel?.alternatives?.[0]?.transcript?.trim();
        if (text) {
          const preview = [connection.transcript, text].filter(Boolean).join(' ');
          if (result.is_final) connection.transcript = preview;
          setVoiceState('transcribing');
          setTranscript(preview);
        }
        if (result.speech_final) {
          setSpeechActive(false);
          const finalText = connection.transcript || text;
          const speechFinalMs = connection.endAt === undefined ? undefined : performance.now() - connection.endAt;
          connection.transcript = '';
          connection.endAt = undefined;
          setTranscript('');
          setVoiceState('listening');
          if (finalText) {
            cancelReply({ quiet: true });
            void sendReply(finalText, { input: 'voice', speechFinalMs });
          }
        }
      };

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (!isCurrent()) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      connection.stream = stream;
      stream.getTracks().forEach(track => pc.addTrack(track, stream));
      connection.timeout = setTimeout(connectionError, 15000);

      const connect = async () => {
        await pc.setLocalDescription(await pc.createOffer());
        await waitForIce(pc, connection.controller.signal);
        if (!isCurrent()) return;
        const response = await fetch('/api/offer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type }),
          signal: connection.controller.signal,
        });
        if (!response.ok) throw new Error('Voice connection failed');
        const answer = await response.json();
        if (isCurrent()) await pc.setRemoteDescription(new RTCSessionDescription(answer));
      };
      const startInterruptionDetector = async () => {
        const { MicVAD } = await import('@ricky0123/vad-web');
        if (!isCurrent()) return;
        const vad = await MicVAD.new({
          model: 'v5',
          baseAssetPath: '/',
          onnxWASMBasePath: '/',
          // The small VAD model can run without spawning an ONNX worker.
          ortConfig: ort => { ort.env.wasm.numThreads = 1; },
          getStream: async () => stream,
          pauseStream: async () => {},
          startOnLoad: false,
          positiveSpeechThreshold: 0.8,
          negativeSpeechThreshold: 0.3,
          // Re-arm before transcription finalizes so the next turn can be interrupted too.
          redemptionMs: 320,
          onSpeechStart: () => {
            if (!isCurrent() || channel.readyState !== 'open') return;
            connection.endAt = undefined;
            cancelReply({ quiet: true });
            setSpeechActive(true);
            setVoiceState('transcribing');
          },
          onSpeechEnd: () => {
            if (!isCurrent()) return;
            connection.endAt = performance.now();
            setSpeechActive(false);
          },
          onVADMisfire: () => {
            if (isCurrent()) setSpeechActive(false);
            if (isCurrent() && !connection.transcript) {
              setVoiceState('listening');
              setTranscript('');
            }
          },
        });
        if (!isCurrent()) {
          await vad.destroy();
          return;
        }
        connection.vad = vad;
        await vad.start();
      };
      await Promise.all([connect(), startInterruptionDetector().catch(() => {
        if (isCurrent()) setVoiceError('Automatic interruption is unavailable. Use Stop reply while Nathan speaks.');
      })]);
    } catch (error) {
      if (!isCurrent()) return;
      if (error.name === 'NotAllowedError') {
        stopVoiceMode('Microphone access was denied. You can still type a reply.');
      } else if (['NotFoundError', 'NotReadableError', 'NotSupportedError'].includes(error.name)) {
        stopVoiceMode('Microphone capture is unavailable. You can still type a reply.');
      } else {
        connectionError();
      }
    }
  };

  useEffect(() => {
    const log = chatLog.current;
    if (log && followChat.current) log.scrollTop = log.scrollHeight;
  }, [messages, drawer]);

  useEffect(() => {
    const log = chatLog.current;
    if (!log || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (followChat.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [drawer]);

  useEffect(() => () => {
    clearTimeout(captionHandoff.current);
    const turn = activeReply.current;
    activeReply.current = null;
    turn?.controller.abort();
    if (turn) {
      cancelAnimationFrame(turn.textFrame);
      stopReplyAudio(turn);
    }
    const connection = voiceRef.current;
    voiceRef.current = null;
    closeVoiceConnection(connection);
    if (audioContextRef.current?.state !== 'closed') void audioContextRef.current?.close();
    audioContextRef.current = null;
  }, []);

  const handleClear = async () => {
    if (clearPending.current) return;
    clearPending.current = true;
    setClearing(true);
    cancelReply();
    setChatFeedback(null);
    clearTimeout(captionHandoff.current);
    setLine(null);
    setRecentScore(null);
    setDrawer(null);
    if (voiceRef.current) voiceRef.current.transcript = '';
    setSpeechActive(false);
    setTranscript('');
    setVoiceState(state => state === 'transcribing' ? 'listening' : state);
    try {
      const response = await fetch('/api/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '', session_id: sessionId }),
      });
      if (!response.ok) throw new Error('Clear failed');
      setMessages([]);
      setQuiz(null);
      setAsking(false);
      askRef.current = false;
      setChatFeedback({ message: 'Chat history cleared.' });
    } catch {
      setChatFeedback({ message: 'Chat couldn’t be cleared. Please try again.', error: true });
    } finally {
      clearPending.current = false;
      setClearing(false);
    }
  };

  const toggleSpokenReplies = () => {
    const next = !spokenRef.current;
    spokenRef.current = next;
    setSpokenReplies(next);
    localStorage.setItem(SOUND_KEY, next ? 'on' : 'off');
    const turn = activeReply.current;
    if (!next && turn) {
      turn.audio = null;
      stopReplyAudio(turn);
      finishPlayback(turn);
    }
  };
  const runPracticeAction = (action, text) => {
    askRef.current = false;
    setAsking(false);
    setDrawer(null);
    void sendReply(text, { action, input: 'control' });
  };
  const selectMode = next => {
    askRef.current = next;
    setAsking(next);
    clearTimeout(captionHandoff.current);
    setLine(null);
  };
  const toggleCaptions = () => {
    const next = !captions;
    setCaptions(next);
    localStorage.setItem(CAPTIONS_KEY, next ? 'on' : 'off');
  };
  const isBusy = clearing || replyState !== 'idle';


  const avatar = (
    <div className="stage-media" aria-hidden="true">
      <img className="avatar-stage__backdrop" src={officeBackdrop} alt="" fetchPriority="high" hidden={mode === 'video'} />
      <div className="portrait">
        <video ref={video} className="avatar-frame__video" hidden={mode === 'rive'} autoPlay playsInline muted
          onLoadedMetadata={() => void playVideo()}
          onLoadedData={({ currentTarget }) => setVideoStage(readSimliStage(currentTarget))} />
        {mode !== 'video' && <PhotorealisticAvatar sampleSpeech={sampleSpeech} />}
        <audio ref={audio} autoPlay muted onVolumeChange={({ currentTarget }) => {
          if (!currentTarget.muted) currentTarget.muted = true;
          if (currentTarget.volume !== 0) currentTarget.volume = 0;
        }} />
      </div>
    </div>
  );

  return (
    <div className="session training-workspace">
      <header className="session-header">
        <div className="session-brand">
          <AudioLines size={19} aria-hidden="true" />
          <h1>Sales Tutor</h1>
        </div>
        <div className="mode-switch" role="group" aria-label="Training mode">
          <button className="mode-option" type="button" aria-pressed={!asking} onClick={() => selectMode(false)}>Practice</button>
          <button className="mode-option" type="button" aria-pressed={asking} onClick={() => selectMode(true)}>Ask Nathan</button>
        </div>
        <button className="button transcript-control" type="button" aria-label="Open transcript"
          aria-haspopup="dialog" title="Open transcript" onClick={() => setDrawer('transcript')}>
          <List size={18} aria-hidden="true" /><span>Transcript</span>
        </button>
      </header>

      <main className="session-body">
        <CallStage avatar={avatar} mode={mode} videoStage={videoStage} status={status} statusLabel={STATUS[status]}
          voiceActive={voiceActive} micReady={voiceActive && voiceState !== 'connecting'}
          micAvailable={typeof navigator.mediaDevices?.getUserMedia === 'function'}
          speechActive={speechActive} voiceError={voiceError} onMic={() => void toggleVoiceMode()}
          spokenReplies={spokenReplies} onSound={toggleSpokenReplies} captions={captions} onCaptions={toggleCaptions}
          readCaption={readCaption} onSpokenCaption={clearUserCaption} transcript={transcript} line={line} onAvatar={() => void toggleAvatar()}
          videoNotice={mode === 'connecting' ? notice || 'Requesting a Simli session…' : notice}
          needsPlay={needsPlay} onPlay={() => void playVideo()} busy={isBusy} replyState={replyState}
          onStop={() => cancelReply()} practicing={practicing} asking={asking}
          onStart={() => runPracticeAction('start', 'Start quiz')} onEnd={() => runPracticeAction('end', 'End practice')}
          keyboardOpen={keyboardOpen} keyboardControl={keyboardControl} onKeyboard={setKeyboardOpen}
          composer={{ composerInput, inputValue, onInput: setInputValue, onSubmit: submitText }}
          themeLabel={themeAction(theme)} onTheme={toggleTheme} onClear={handleClear}
          feedback={chatFeedback} onRetry={() => void sendReply(chatFeedback.retry.text, chatFeedback.retry)}
          context={!asking && <div className="stage-context">
            {practicing && <button className="button stage-chip" type="button" aria-haspopup="dialog"
              onClick={() => setDrawer('scenario')}>
              Scenario {quiz.number} of {quiz.total}<ChevronDown size={14} aria-hidden="true" />
            </button>}
            {finishedPractice && <button className="button stage-chip" type="button" aria-haspopup="dialog"
              onClick={() => setDrawer('summary')}>
              <ScrollText size={15} aria-hidden="true" />Practice summary
            </button>}
            {assessed && !finishedPractice && (
              <button className="button stage-chip" type="button" aria-haspopup="dialog"
                onClick={() => setDrawer('feedback')}>
                {recentScore && <strong>{recentScore.score}%</strong>} View feedback
              </button>
            )}
          </div>} />

        <ConversationDrawer view={drawer} onClose={() => setDrawer(null)} messages={messages} chatLog={chatLog}
          onScroll={({ currentTarget }) => {
            const { scrollTop, scrollHeight, clientHeight } = currentTarget;
            followChat.current = scrollHeight - scrollTop - clientHeight < 64;
          }} quiz={quiz} busy={isBusy} onSkip={() => runPracticeAction('next', 'Skip scenario')}
          assessed={assessed} assessments={assessments} />
      </main>
    </div>
  );
}

export default App;
