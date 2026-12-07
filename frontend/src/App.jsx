import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { TutorMessage } from './components/TutorMessage';
import { appendPhonemeCues, audioTimeAt, createSpeechChunk, mouthAtTime, SPEECH_PREROLL_SECONDS } from './components/nathanSpeech';
import { useVideoAvatar } from './hooks/useVideoAvatar';
import { applyTheme, otherTheme, readTheme, themeAction } from '../../src/static/theme';

const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;
const VIDEO_AUDIO_RATE = 16000;
const VIDEO_PLAYOUT_GRACE_MS = 3000;
const SOUND_KEY = 'sales-tutor-spoken-replies';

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
  speaking: 'Speaking',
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
  const video = turn.video;
  if (video) {
    turn.video = null;
    video.playback = null;
    video.audio.muted = true;
    if (turn.videoStartedAt !== undefined) {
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
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [replyState, setReplyState] = useState('idle');
  const [clearing, setClearing] = useState(false);
  const [chatFeedback, setChatFeedback] = useState(null);
  const [quiz, setQuiz] = useState(null);
  const [asking, setAsking] = useState(false);
  const [spokenReplies, setSpokenReplies] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const { current: videoAvatar, video, audio, mode, notice, toggle: toggleAvatar, needsPlay, playVideo } = useVideoAvatar();

  const audioContextRef = useRef(null);
  const voiceRef = useRef(null);
  const activeReply = useRef(null);
  const nextTurnId = useRef(0);
  const clearPending = useRef(false);
  const chatLog = useRef(null);
  const composerInput = useRef(null);
  const followChat = useRef(true);
  const askRef = useRef(false);
  const spokenRef = useRef(spokenReplies);

  const status = replyState === 'idle' ? voiceState : replyState;
  const voiceActive = voiceState !== 'idle';

  useEffect(() => { applyTheme(theme); }, [theme]);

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
    activeReply.current = null;
    setReplyState('idle');
    reportTurn(turn);
  }, []);

  const finishPlayback = useCallback(turn => {
    if (activeReply.current !== turn || turn.video || turn.sources.size) return;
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

  const cancelReply = useCallback(() => {
    const turn = activeReply.current;
    if (!turn) return;
    finishReply(turn);
    turn.controller.abort();
    stopReplyAudio(turn);
    if (!turn.streamFinished) setChatFeedback({ message: 'Reply canceled.' });
  }, [finishReply]);

  const sendReply = useCallback(async (text, options = {}) => {
    if (!text.trim() || activeReply.current || clearPending.current) return;
    const action = options.action ?? (askRef.current ? 'ask' : 'auto');
    const speak = spokenRef.current;
    const videoSession = speak && videoAvatar.current?.ready ? videoAvatar.current : null;
    const id = options.id ?? ++nextTurnId.current;
    const clientId = options.clientId ?? `${sessionId}-${id}`;
    const turn = {
      id,
      controller: new AbortController(),
      audio: speak ? prepareAudio() : null,
      video: videoSession,
      input: options.input ?? 'text',
      startedAt: performance.now(),
      speechFinalMs: options.speechFinalMs,
      underruns: 0,
      audioEnd: 0,
      mediaDuration: 0,
      sources: new Set(),
      audioChunks: [],
      visemes: [],
      streamFinished: false,
    };
    activeReply.current = turn;
    const settleVideo = () => {
      if (activeReply.current !== turn || !turn.video || !turn.streamFinished) return;
      clearTimeout(turn.playbackTimer);
      const remaining = Math.max(0, (turn.videoEnd ?? 0) - performance.now());
      if (turn.videoStartedAt === undefined || turn.videoSilent) {
        turn.playbackTimer = setTimeout(() => {
          turn.video.playback = null;
          turn.video = null;
          finishPlayback(turn);
        }, turn.videoSilent ? remaining + 150 : 0);
      } else {
        turn.playbackTimer = setTimeout(() => turn.video?.fail(), remaining + VIDEO_PLAYOUT_GRACE_MS);
      }
    };
    if (videoSession) {
      videoSession.playback = {
        speaking: () => {
          if (turn.videoStartedAt === undefined || !spokenRef.current) return;
          if (turn.firstAudioMs === undefined) {
            const now = performance.now();
            turn.firstAudioMs = now - turn.startedAt;
            turn.videoEnd += now - turn.videoStartedAt;
          }
          turn.videoSilent = false;
          setReplyState('speaking');
          settleVideo();
        },
        silent: () => {
          if (turn.firstAudioMs === undefined) return;
          turn.videoSilent = true;
          settleVideo();
        },
        lost: () => {
          turn.video = null;
          finishPlayback(turn);
        },
      };
    }
    followChat.current = true;
    setChatFeedback(null);
    setReplyState('preparing');
    if (options.id) updateReply(turn, { content: '', explanation: null });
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
          ...(videoSession && { speech_format: 'video' }),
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
          if (payload.type === 'chunk' && typeof payload.content === 'string') {
            raw += payload.content;
            if (payload.format === 'text') content = raw.trim();
            else {
              const taggedSpeech = raw.match(/<speech>([\s\S]*?)(?:<\/speech>|$)/i);
              const plainText = raw.trimStart().startsWith('<') ? '' : raw;
              content = (taggedSpeech ? taggedSpeech[1].replace(/<(?:\/[a-z]*)?$/i, '') : plainText).trim();
            }
            if (content && turn.firstTextMs === undefined) {
              turn.firstTextMs = performance.now() - turn.startedAt;
              publishText();
            } else if (turn.textFrame === undefined) turn.textFrame = requestAnimationFrame(publishText);
          } else if (payload.type === 'explanation') {
            updateReply(turn, { explanation: payload.content });
          } else if (payload.type === 'quiz' && payload.content) {
            setQuiz(payload.content);
            if (payload.content.phase === 'question') {
              askRef.current = false;
              setAsking(false);
            }
          } else if (payload.type === 'audio_unavailable') {
            turn.audioUnavailable = true;
          } else if (payload.type === 'audio_chunk' && (turn.video || turn.audio?.state === 'running')) {
            try {
              const bytes = decodeAudio(payload.content);
              const rate = payload.sample_rate ?? AUDIO_SAMPLE_RATE;
              if (turn.video) {
                const session = turn.video;
                if (rate === VIDEO_AUDIO_RATE && payload.encoding === 'pcm_s16le' && bytes.length % 2 === 0) {
                  try {
                    const now = performance.now();
                    session.client.sendAudioData(bytes);
                    if (turn.videoStartedAt === undefined) {
                      turn.videoStartedAt = now;
                      session.audio.muted = false;
                      if (session.audio.srcObject) void session.audio.play().catch(session.fail);
                    }
                    turn.videoSilent = false;
                    const duration = bytes.length / (2 * rate);
                    turn.videoEnd = Math.max(turn.videoEnd ?? 0, now) + duration * 1000;
                    turn.mediaDuration += duration;
                    continue;
                  } catch {
                    session.fail();
                  }
                } else {
                  session.fail();
                }
              }
              if (turn.audio?.state !== 'running') continue;
              const samples = audioSamples(bytes, payload.encoding);
              const audioBuffer = turn.audio.createBuffer(1, samples.length, rate);
              audioBuffer.getChannelData(0).set(samples);
              const source = turn.audio.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(turn.audio.destination);

              const now = turn.audio.currentTime;
              // Prime the first mouth shape when playback starts or resumes after a gap.
              const start = turn.audioEnd > now ? turn.audioEnd : now + SPEECH_PREROLL_SECONDS;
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
            } catch (error) {
              console.error('Audio playback error', error);
            }
          } else if (payload.type === 'phoneme_timestamps' && turn.audio) {
            appendPhonemeCues(turn.visemes, payload.content, audioTimeAt(turn.audio, performance.now()));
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
      if (spokenRef.current && speak && (turn.audioUnavailable || !turn.mediaDuration)) {
        setChatFeedback({ message: turn.mediaDuration ? 'Speech stopped. The full reply is in the chat.' : 'Audio unavailable for this reply.' });
      }
      if (turn.video) settleVideo();
      else if (!turn.sources.size) finishPlayback(turn);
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
    composerInput.current?.focus({ preventScroll: true });
  };

  const stopVoiceMode = useCallback((error = '') => {
    const connection = voiceRef.current;
    voiceRef.current = null;
    closeVoiceConnection(connection);
    setVoiceState('idle');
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
          const finalText = connection.transcript || text;
          const speechFinalMs = connection.endAt === undefined ? undefined : performance.now() - connection.endAt;
          connection.transcript = '';
          connection.endAt = undefined;
          setTranscript('');
          setVoiceState('listening');
          if (finalText) {
            cancelReply();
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
          getStream: async () => stream,
          pauseStream: async () => {},
          startOnLoad: false,
          positiveSpeechThreshold: 0.8,
          negativeSpeechThreshold: 0.3,
          onSpeechStart: () => {
            if (!isCurrent() || channel.readyState !== 'open') return;
            connection.endAt = undefined;
            cancelReply();
            setVoiceState('transcribing');
          },
          onSpeechEnd: () => { connection.endAt = performance.now(); },
          onVADMisfire: () => {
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
  }, [messages]);

  useEffect(() => () => {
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
    if (voiceRef.current) voiceRef.current.transcript = '';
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
      composerInput.current?.focus({ preventScroll: true });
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
    void sendReply(text, { action, input: 'control' });
    composerInput.current?.focus({ preventScroll: true });
  };
  const toggleAsking = () => {
    askRef.current = quiz?.scenario ? !askRef.current : true;
    setAsking(askRef.current);
    composerInput.current?.focus({ preventScroll: true });
  };
  const isBusy = clearing || replyState !== 'idle';

  return (
    <div className="session">
      <header className="session-header">
        <h1>Sales Tutor</h1>
        <div className="session-actions">
          <button type="button" onClick={toggleTheme} className="button button--quiet">{themeAction(theme)}</button>
          <button type="button" onClick={handleClear} disabled={clearing} className="button button--quiet">
            {clearing ? 'Clearing…' : 'Clear chat'}
          </button>
        </div>
      </header>

      <main className="session-body">
        <section aria-label="Voice controls" className="voice-panel">
          <div className="portrait" aria-hidden="true">
            <video ref={video} className="avatar-frame__video" hidden={mode === 'rive'} autoPlay playsInline muted
              onLoadedMetadata={() => void playVideo()} />
            {mode !== 'video' && <PhotorealisticAvatar sampleSpeech={sampleSpeech} />}
            <audio ref={audio} autoPlay />
          </div>
          <div className="voice-info">
            <div className="voice-heading">
              <p role="status" className="status" data-state={status}>{STATUS[status]}</p>
              <button type="button" onClick={() => void toggleAvatar()} className="button button--quiet" disabled={isBusy}>
                {mode === 'connecting' ? 'Cancel video' : mode === 'video' ? 'Use Rive avatar' : 'Try video avatar'}
              </button>
            </div>
            <div className="voice-actions">
              <button type="button" onClick={toggleVoiceMode} className="button">
                {voiceActive ? <Mic size={16} strokeWidth={1.75} aria-hidden="true" /> : <MicOff size={16} strokeWidth={1.75} aria-hidden="true" />}
                {voiceActive ? 'Turn mic off' : 'Turn mic on'}
              </button>
              <button type="button" onClick={toggleSpokenReplies} className="button"
                aria-label="Spoken replies" aria-pressed={spokenReplies}>
                {spokenReplies ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}
                {spokenReplies ? 'Sound on' : 'Sound off'}
              </button>
              {replyState !== 'idle' && (
                <button type="button" onClick={() => {
                  cancelReply();
                  composerInput.current?.focus({ preventScroll: true });
                }} className="button button--quiet">
                  {replyState === 'speaking' ? 'Stop reply' : 'Cancel reply'}
                </button>
              )}
            </div>
          </div>
          {transcript && <div role="region" aria-label="Live transcript" className="live-transcript">{transcript}</div>}
          {voiceError && <p role="alert" className="error">{voiceError}</p>}
          {(mode === 'connecting' || notice) && (
            <div aria-live="polite" className="avatar-notice notice">
              {notice || 'Requesting a Simli session…'}
              {needsPlay && <button type="button" className="button" onClick={() => void playVideo()}>Play video</button>}
            </div>
          )}
        </section>

        <section aria-label="Sales Tutor chat" className="chat">
          <div className="lesson-toolbar">
            {quiz?.scenario && (
              <div className="lesson-question">
                {quiz.number && quiz.total && <h2>Scenario {quiz.number} of {quiz.total}</h2>}
                <p>{quiz.scenario}</p>
              </div>
            )}
            <div className="lesson-actions">
              {quiz?.scenario ? (
                <>
                  <button type="button" className="button" disabled={isBusy}
                    onClick={() => runPracticeAction('next', 'Skip scenario')}>
                    Skip scenario
                  </button>
                  <button type="button" className="button button--quiet" disabled={isBusy}
                    onClick={() => runPracticeAction('end', 'End practice')}>End practice</button>
                </>
              ) : (
                <button type="button" className="button button--primary" disabled={isBusy}
                  onClick={() => runPracticeAction('start', 'Start quiz')}>Start quiz</button>
              )}
              <button type="button" className="button button--quiet" onClick={toggleAsking} disabled={clearing}>
                {asking && quiz?.scenario ? 'Back to practice' : 'Ask Nathan'}
              </button>
            </div>
          </div>
          <div role="log" aria-label="Chat messages" className="chat-log" ref={chatLog} tabIndex={0}
            onScroll={({ currentTarget }) => {
              const { scrollTop, scrollHeight, clientHeight } = currentTarget;
              followChat.current = scrollHeight - scrollTop - clientHeight < 64;
            }}>
            {messages.map(message => <TutorMessage key={message.key} message={message} />)}
          </div>

          <form onSubmit={submitText} className="composer">
            {chatFeedback && (
              <p role={chatFeedback.error ? 'alert' : undefined} aria-live={chatFeedback.error ? undefined : 'polite'}
                className={chatFeedback.error ? 'error' : 'notice'}>{chatFeedback.message}</p>
            )}
            {chatFeedback?.retry && (
              <button type="button" className="button retry-reply" disabled={isBusy}
                onClick={() => void sendReply(chatFeedback.retry.text, chatFeedback.retry)}>Retry reply</button>
            )}
            <div className="composer-controls">
              <textarea rows={1} maxLength={4000} ref={composerInput} aria-label="Your response"
                placeholder={asking ? 'Ask a sales question…' : 'Type your response...'}
                value={inputValue} onChange={event => setInputValue(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submitText(event);
                }} />
              <button type="submit" aria-label="Send response" className="button button--primary"
                disabled={!inputValue.trim() || replyState !== 'idle' || clearing}>
                Send
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
}

export default App;
