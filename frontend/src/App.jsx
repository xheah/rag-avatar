import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import Markdown from 'react-markdown';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { audioToViseme, ipaToArticulation, ipaToViseme } from './avatarUtils';
import { applyTheme, otherTheme, readTheme, themeAction } from '../../src/static/theme';

const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;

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
  for (const source of turn.sources) {
    source.onended = null;
    source.stop();
    source.disconnect();
  }
  turn.sources.clear();
}

function schedulePhonemes(turn, timestamps) {
  if (!Array.isArray(timestamps?.phonemes) || !Array.isArray(timestamps.start)) return;

  timestamps.phonemes.forEach((phoneme, index) => {
    const start = timestamps.start[index];
    if (typeof phoneme !== 'string' || !Number.isFinite(start) || start < 0) return;
    const end = timestamps.end?.[index] ?? timestamps.start[index + 1];
    const viseme = ipaToViseme(phoneme, null);
    turn.visemes.push({
      viseme, shape: ipaToArticulation(phoneme, viseme),
      start,
      end: Number.isFinite(end) && end > start ? end : start + 0.12,
    });
  });
  turn.visemes.sort((a, b) => a.start - b.start);
}

function currentViseme(turn, articulation) {
  articulation.shape = null;
  articulation.upcoming = null;
  articulation.anticipation = 0;
  const now = turn.audio.currentTime;
  while (turn.audioChunks[0]?.end <= now) turn.audioChunks.shift();
  const chunk = turn.audioChunks[0];
  if (!chunk || now < chunk.start) return 'IDLE';

  // Phoneme timestamps follow the audio stream, while playback may pause waiting for a chunk.
  const offset = now - chunk.start;
  const speechTime = chunk.mediaStart + offset;
  while (turn.visemes[0]?.end <= speechTime || turn.visemes[1]?.start <= speechTime) {
    turn.visemes.shift();
  }
  const pose = turn.visemes[0];
  const current = pose?.start <= speechTime ? pose : null;
  const next = current ? turn.visemes[1] : pose;
  const untilNext = next ? next.start - speechTime : Infinity;
  if (next?.shape && untilNext >= 0 && untilNext < 0.067) {
    articulation.upcoming = next.shape;
    articulation.anticipation = (1 - untilNext / 0.067) * 0.48;
  }
  articulation.shape = current?.shape ?? null;
  return current?.viseme ?? current?.shape ?? audioToViseme(chunk.samples, offset, AUDIO_SAMPLE_RATE);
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
  const [activeViseme, setActiveViseme] = useState('IDLE');
  const [clearing, setClearing] = useState(false);
  const [chatFeedback, setChatFeedback] = useState(null);
  const articulation = useRef({ shape: null, upcoming: null, anticipation: 0 });

  const audioContextRef = useRef(null);
  const voiceRef = useRef(null);
  const activeReply = useRef(null);
  const nextTurnId = useRef(0);
  const clearPending = useRef(false);
  const chatLog = useRef(null);
  const composerInput = useRef(null);
  const followChat = useRef(true);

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
    activeReply.current = null;
    setReplyState('idle');
    setActiveViseme('IDLE');
  }, []);

  const cancelReply = useCallback(() => {
    const turn = activeReply.current;
    if (!turn) return;
    finishReply(turn);
    turn.controller.abort();
    stopReplyAudio(turn);
    if (!turn.streamFinished) setChatFeedback({ message: 'Reply canceled.' });
  }, [finishReply]);

  const sendReply = useCallback(async text => {
    if (!text.trim() || activeReply.current || clearPending.current) return;
    const turn = {
      id: ++nextTurnId.current,
      controller: new AbortController(),
      audio: prepareAudio(),
      audioEnd: 0,
      mediaDuration: 0,
      sources: new Set(),
      audioChunks: [],
      visemes: [],
      streamFinished: false,
    };
    activeReply.current = turn;
    articulation.current = { shape: null, upcoming: null, anticipation: 0 };
    followChat.current = true;
    setChatFeedback(null);
    setReplyState('preparing');
    setMessages(previous => [...previous,
      { role: 'user', content: text },
      { role: 'avatar', turnId: turn.id, content: '' },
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
        body: JSON.stringify({ message: text, session_id: sessionId }),
        signal: turn.controller.signal,
      });
      if (!response.ok || !response.body) throw new Error('The tutor is unavailable. Please try again.');
      if (activeReply.current !== turn) return;

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let raw = '';
      let content = '';
      let buffer = '';
      while (!turn.streamFinished) {
        const { value, done } = await reader.read();
        if (activeReply.current !== turn) return;
        if (done) break;
        resetIdleTimeout();
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop();

        for (const event of events) {
          if (!event.startsWith('data: ')) continue;
          const payloadText = event.slice(6).trim();
          if (payloadText === '[DONE]') continue;
          let payload;
          try {
            payload = JSON.parse(payloadText);
          } catch {
            continue;
          }
          if (payload.type === 'error') {
            throw new Error(payload.message || 'The tutor couldn’t reply. Please try again.');
          }
          if (payload.type === 'chunk') {
            raw += payload.content;
            const taggedSpeech = raw.match(/<speech>([\s\S]*?)(?:<\/speech>|$)/i);
            const plainText = raw.trimStart().startsWith('<') ? '' : raw;
            content = (taggedSpeech ? taggedSpeech[1].replace(/<(?:\/[a-z]*)?$/i, '') : plainText).trim();
            updateReply(turn, { content });
          } else if (payload.type === 'audio_chunk' && turn.audio?.state === 'running') {
            try {
              const bytes = Uint8Array.from(atob(payload.content), character => character.charCodeAt(0));
              const samples = new Float32Array(bytes.buffer);
              const audioBuffer = turn.audio.createBuffer(1, samples.length, AUDIO_SAMPLE_RATE);
              audioBuffer.getChannelData(0).set(samples);
              const source = turn.audio.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(turn.audio.destination);

              const start = Math.max(turn.audioEnd, turn.audio.currentTime);
              source.onended = () => {
                turn.sources.delete(source);
                source.disconnect();
                if (activeReply.current !== turn || turn.sources.size) return;
                setActiveViseme('IDLE');
                if (turn.streamFinished) finishReply(turn);
                else setReplyState('preparing');
              };
              source.start(start);
              turn.sources.add(source);
              turn.audioEnd = start + audioBuffer.duration;
              turn.audioChunks.push({ start, end: turn.audioEnd, mediaStart: turn.mediaDuration, samples });
              turn.mediaDuration += audioBuffer.duration;
              setReplyState('speaking');
            } catch (error) {
              console.error('Audio playback error', error);
            }
          } else if (payload.type === 'phoneme_timestamps') {
            schedulePhonemes(turn, payload.content);
          } else if (payload.type === 'done') {
            turn.streamFinished = true;
            break;
          }
        }
      }

      if (!turn.streamFinished) throw new Error('The reply was interrupted. Please try again.');
      if (!content) throw new Error('The tutor returned an empty reply. Please try again.');
      if (!turn.mediaDuration) setChatFeedback({ message: 'Audio unavailable for this reply.' });
      if (!turn.sources.size) finishReply(turn);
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
      });
      turn.controller.abort();
      stopReplyAudio(turn);
      finishReply(turn);
    } finally {
      clearTimeout(idleTimeout);
      // Release the response after the terminal SSE event or a canceled turn.
      await reader?.cancel?.().catch(() => {});
    }
  }, [finishReply, prepareAudio, sessionId, updateReply]);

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

    prepareAudio();
    setVoiceError('');
    setVoiceState('connecting');
    const connection = { controller: new AbortController(), transcript: '' };
    voiceRef.current = connection;
    const isCurrent = () => voiceRef.current === connection;
    const connectionError = () => {
      if (isCurrent()) stopVoiceMode('Voice connection unavailable. Try turning the microphone on again.');
    };

    try {
      const pc = new RTCPeerConnection();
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
        const result = JSON.parse(event.data);
        if (result.type !== 'Results') return;
        const text = result.channel?.alternatives?.[0]?.transcript?.trim();
        if (text) {
          const preview = [connection.transcript, text].filter(Boolean).join(' ');
          if (result.is_final) connection.transcript = preview;
          setVoiceState('transcribing');
          setTranscript(preview);
        }
        if (result.speech_final) {
          const finalText = connection.transcript;
          connection.transcript = '';
          setTranscript('');
          setVoiceState('listening');
          if (finalText) void sendReply(finalText);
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
          cancelReply();
          setVoiceState('transcribing');
        },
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
      if (!isCurrent()) return;
      await pc.setLocalDescription(await pc.createOffer());
      const response = await fetch('/api/offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type }),
        signal: connection.controller.signal,
      });
      if (!response.ok) throw new Error('Voice connection failed');
      const answer = await response.json();
      if (isCurrent()) await pc.setRemoteDescription(new RTCSessionDescription(answer));
    } catch (error) {
      if (!isCurrent()) return;
      if (error.name === 'NotAllowedError') {
        stopVoiceMode('Microphone access was denied. You can still type a reply.');
      } else {
        connectionError();
      }
    }
  };

  useEffect(() => {
    if (replyState !== 'speaking') return;
    let animationFrame;
    let lastViseme = 'IDLE';
    const animate = () => {
      const turn = activeReply.current;
      if (!turn) return;
      const viseme = currentViseme(turn, articulation.current);
      if (lastViseme !== viseme) {
        setActiveViseme(viseme);
        lastViseme = viseme;
      }
      animationFrame = requestAnimationFrame(animate);
    };
    animationFrame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animationFrame);
  }, [replyState]);

  useEffect(() => {
    const log = chatLog.current;
    if (log && followChat.current) log.scrollTop = log.scrollHeight;
  }, [messages]);

  useEffect(() => () => {
    const turn = activeReply.current;
    activeReply.current = null;
    turn?.controller.abort();
    if (turn) stopReplyAudio(turn);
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
      setChatFeedback({ message: 'Chat history cleared.' });
      composerInput.current?.focus({ preventScroll: true });
    } catch {
      setChatFeedback({ message: 'Chat couldn’t be cleared. Please try again.', error: true });
    } finally {
      clearPending.current = false;
      setClearing(false);
    }
  };

  return (
    <div className="session">
      <header className="session-header">
        <h1>Sales Tutor</h1>
        <div className="session-actions">
          {!messages.length && (
            <button type="button" className="button button--quiet" disabled={clearing || replyState !== 'idle'}
              onClick={() => {
                void sendReply('Start quiz');
                composerInput.current?.focus({ preventScroll: true });
              }}>
              Start quiz
            </button>
          )}
          <button type="button" onClick={toggleTheme} className="button button--quiet">{themeAction(theme)}</button>
          <button type="button" onClick={handleClear} disabled={clearing} className="button button--quiet">
            {clearing ? 'Clearing…' : 'Clear chat'}
          </button>
        </div>
      </header>

      <main className="session-body">
        <section aria-label="Voice controls" className="voice-panel">
          <div className="portrait" aria-hidden="true">
            <PhotorealisticAvatar viseme={activeViseme} speaking={replyState === 'speaking'} articulation={articulation} />
          </div>
          <div className="voice-info">
            <p role="status" className="status" data-state={status}>{STATUS[status]}</p>
            <div className="voice-actions">
              <button type="button" onClick={toggleVoiceMode} className="button">
                {voiceActive ? <Mic size={16} strokeWidth={1.75} aria-hidden="true" /> : <MicOff size={16} strokeWidth={1.75} aria-hidden="true" />}
                {voiceActive ? 'Turn mic off' : 'Turn mic on'}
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
        </section>

        <section aria-label="Sales Tutor chat" className="chat">
          <div role="log" aria-label="Chat messages" className="chat-log" ref={chatLog} tabIndex={0}
            onScroll={({ currentTarget }) => {
              const { scrollTop, scrollHeight, clientHeight } = currentTarget;
              followChat.current = scrollHeight - scrollTop - clientHeight < 64;
            }}>
            {messages.map((message, index) => {
              if (!message.content) return null;
              const isUser = message.role === 'user';
              return (
                <article key={index} aria-label={isUser ? 'You' : 'Tutor'}
                  className={isUser ? 'message-row message-row--user' : 'message-row'}>
                  <div className="message-body">
                    {isUser
                      ? <p className="message-copy message-copy--plain">{message.content}</p>
                      : <div className="message-copy"><Markdown>{message.content}</Markdown></div>}
                  </div>
                </article>
              );
            })}
          </div>

          <form onSubmit={submitText} className="composer">
            {chatFeedback && (
              <p role={chatFeedback.error ? 'alert' : undefined} aria-live={chatFeedback.error ? undefined : 'polite'}
                className={chatFeedback.error ? 'error' : 'notice'}>{chatFeedback.message}</p>
            )}
            <div className="composer-controls">
              <textarea rows={1} ref={composerInput} aria-label="Your response" placeholder="Type your response..."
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
