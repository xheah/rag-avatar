import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Mic, MicOff, Send, Trash2 } from 'lucide-react';
import Markdown from 'react-markdown';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { ipaToViseme } from './avatarUtils';
import { useBlinkMachine } from './useBlinkMachine';
import './App.css';

const SESSION_ID = 'react_user';
const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;

const STATUS = {
  idle: ['Ready', 'bg-slate-500'],
  connecting: ['Connecting microphone', 'bg-indigo-400 motion-safe:animate-pulse'],
  listening: ['Listening', 'bg-indigo-400'],
  transcribing: ['Transcribing', 'bg-indigo-400 motion-safe:animate-pulse'],
  preparing: ['Preparing reply', 'bg-amber-400 motion-safe:animate-pulse'],
  speaking: ['Speaking', 'bg-emerald-400'],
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
  if (turn.audioStart === null) {
    turn.pendingPhonemes.push(timestamps);
    return;
  }
  timestamps.phonemes.forEach((phoneme, index) => {
    turn.visemes.push({
      viseme: ipaToViseme(phoneme),
      time: turn.audioStart + timestamps.start[index],
    });
  });
  turn.visemes.sort((a, b) => a.time - b.time);
}

function Scenario({ question, current = false }) {
  return (
    <section aria-label={current ? 'Current scenario' : 'Scenario'}
      className="rounded-xl border border-indigo-400/25 bg-indigo-950/70 px-4 py-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
        {current ? 'Current scenario' : 'Scenario'}
      </h3>
      <p className="mt-1 break-words text-sm leading-relaxed text-indigo-50">{question}</p>
    </section>
  );
}

function QuizFeedback({ feedback }) {
  return (
    <section aria-label="Quiz feedback" className="rounded-xl border border-white/10 bg-slate-800/80 p-4">
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-sm font-semibold text-slate-100">Quiz feedback</h3>
        <span className="rounded-lg bg-indigo-400/15 px-2.5 py-1 font-semibold tabular-nums text-indigo-200">
          {feedback.score}%
        </span>
      </div>
      <dl className="mt-3 space-y-3 text-sm leading-relaxed">
        <div>
          <dt className="font-semibold text-slate-100">What went well</dt>
          <dd className="text-slate-300">{feedback.strength}</dd>
        </div>
        <div>
          <dt className="font-semibold text-slate-100">Try next time</dt>
          <dd className="text-slate-300">{feedback.next_step}</dd>
        </div>
      </dl>
    </section>
  );
}

function App() {
  const [messages, setMessages] = useState([
    { role: 'avatar', content: 'Welcome back. I am your Sales Tutor. Ready for your next scenario?' },
  ]);
  const [inputValue, setInputValue] = useState('');
  const [voiceState, setVoiceState] = useState('idle');
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [replyState, setReplyState] = useState('idle');
  const [activeViseme, setActiveViseme] = useState('IDLE');
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState('');
  const eyeState = useBlinkMachine();

  const audioContextRef = useRef(null);
  const voiceRef = useRef(null);
  const activeReply = useRef(null);
  const nextTurnId = useRef(0);
  const clearPending = useRef(false);
  const chatLog = useRef(null);
  const followChat = useRef(true);

  const status = replyState === 'idle' ? voiceState : replyState;
  const [statusLabel, statusColor] = STATUS[status];
  const orbState = status === 'preparing' ? 'thinking' : status;
  const currentScenario = messages.findLast(message => message.quiz?.scenario);
  const voiceActive = voiceState !== 'idle';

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
    updateReply(turn, {
      pending: false,
      notice: turn.streamFinished ? '' : 'Reply canceled.',
    });
  }, [finishReply, updateReply]);

  const sendReply = useCallback(async text => {
    if (!text.trim() || activeReply.current || clearPending.current) return;
    const turn = {
      id: ++nextTurnId.current,
      controller: new AbortController(),
      audio: prepareAudio(),
      audioStart: null,
      audioEnd: 0,
      sources: new Set(),
      visemes: [],
      pendingPhonemes: [],
      streamFinished: false,
    };
    activeReply.current = turn;
    followChat.current = true;
    setReplyState('preparing');
    setMessages(previous => [...previous,
      { role: 'user', content: text },
      { role: 'avatar', turnId: turn.id, content: '', pending: true },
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
        body: JSON.stringify({ message: text, session_id: SESSION_ID }),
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
          } else if (payload.type === 'quiz') {
            updateReply(turn, { quiz: payload.content });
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
              if (turn.audioStart === null) {
                turn.audioStart = start;
                for (const timestamps of turn.pendingPhonemes) schedulePhonemes(turn, timestamps);
                turn.pendingPhonemes = [];
              }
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
      updateReply(turn, {
        pending: false,
        notice: turn.audioStart === null ? 'Audio unavailable for this reply.' : '',
      });
      if (!turn.sources.size) finishReply(turn);
      else if (turn.audio.state !== 'running') {
        stopReplyAudio(turn);
        updateReply(turn, { notice: 'Audio unavailable for this reply.' });
        finishReply(turn);
      }
    } catch (error) {
      if (activeReply.current !== turn) return;
      updateReply(turn, {
        pending: false,
        error: turn.controller.signal.aborted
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
  }, [finishReply, prepareAudio, updateReply]);

  const submitText = event => {
    event.preventDefault();
    const text = inputValue.trim();
    if (!text || activeReply.current || clearPending.current) return;
    setInputValue('');
    void sendReply(text);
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
    const animate = () => {
      const turn = activeReply.current;
      if (!turn) return;
      while (turn.visemes[0]?.time <= turn.audio.currentTime) {
        setActiveViseme(turn.visemes.shift().viseme);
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
    setClearError('');
    cancelReply();
    if (voiceRef.current) voiceRef.current.transcript = '';
    setTranscript('');
    setVoiceState(state => state === 'transcribing' ? 'listening' : state);
    try {
      const response = await fetch('/api/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '', session_id: SESSION_ID }),
      });
      if (!response.ok) throw new Error('Clear failed');
      setMessages([{ role: 'avatar', content: 'Chat history cleared.' }]);
    } catch {
      setClearError('Chat couldn’t be cleared. Please try again.');
    } finally {
      clearPending.current = false;
      setClearing(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0a0f1c] p-3 font-sans text-slate-100 sm:p-8">
      <div className="flex h-[calc(100dvh-1.5rem)] min-h-[32rem] w-full max-w-7xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-slate-900/60 shadow-[0_0_80px_rgba(79,70,229,0.15)] sm:h-[85vh] lg:flex-row">
        <section aria-label="Avatar and microphone" className="flex shrink-0 items-center gap-4 border-b border-white/10 bg-indigo-950/25 p-4 sm:gap-6 lg:w-[38%] lg:flex-col lg:justify-center lg:border-r lg:border-b-0 lg:p-8">
          <div className="aspect-square w-20 shrink-0 sm:w-28 lg:w-full lg:max-w-[280px]">
            <PhotorealisticAvatar viseme={activeViseme} eyeState={eyeState} orbState={orbState} />
          </div>
          <div className="min-w-0 flex-1 space-y-2 lg:w-full lg:flex-none lg:text-center">
            <div role="status" className="flex items-center gap-2 text-sm font-semibold text-slate-100 lg:justify-center">
              <span aria-hidden="true" className={'size-2.5 shrink-0 rounded-full ' + statusColor} />
              {statusLabel}
            </div>
            {transcript && (
              <p aria-label="Live transcript" className="max-h-24 overflow-y-auto break-words rounded-lg bg-white/5 px-3 py-2 text-sm text-slate-200">
                {transcript}
              </p>
            )}
            {voiceError && <p role="alert" className="text-sm text-rose-300">{voiceError}</p>}
            <div className="flex flex-wrap gap-2 lg:justify-center">
              <button type="button" onClick={toggleVoiceMode} aria-pressed={voiceActive}
                className="inline-flex items-center gap-2 rounded-lg border border-indigo-400/25 bg-indigo-400/10 px-3 py-2 text-sm font-semibold text-indigo-100 hover:bg-indigo-400/20">
                {voiceActive ? <Mic size={16} aria-hidden="true" /> : <MicOff size={16} aria-hidden="true" />}
                {voiceActive ? 'Turn mic off' : 'Enable Voice Mode'}
              </button>
              {replyState !== 'idle' && (
                <button type="button" onClick={cancelReply}
                  className="rounded-lg border border-white/15 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-white/10">
                  {replyState === 'speaking' ? 'Stop reply' : 'Cancel reply'}
                </button>
              )}
            </div>
          </div>
        </section>

        <section aria-label="Sales Tutor chat" className="flex min-h-0 min-w-0 flex-1 flex-col bg-black/15">
          <header className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3 sm:px-6 sm:py-4">
            <h1 className="flex items-center gap-2 text-lg font-semibold"><Bot size={19} aria-hidden="true" /> Sales Tutor</h1>
            <button type="button" onClick={handleClear} disabled={clearing}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-rose-300 hover:bg-rose-500/10 disabled:opacity-50">
              <Trash2 size={16} aria-hidden="true" /> Clear
            </button>
          </header>
          {currentScenario && (
            <div className="shrink-0 px-4 pt-3 sm:px-6">
              <Scenario question={currentScenario.quiz.scenario} current />
            </div>
          )}

          <div role="log" aria-label="Chat messages" ref={chatLog}
            onScroll={({ currentTarget }) => {
              const { scrollTop, scrollHeight, clientHeight } = currentTarget;
              followChat.current = scrollHeight - scrollTop - clientHeight < 64;
            }}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 sm:px-6">
            {messages.map((message, index) => (
              <div key={index} className={'flex max-w-[95%] flex-col gap-2 sm:max-w-[88%] ' + (message.role === 'user' ? 'self-end' : 'self-start')}>
                {message.quiz?.feedback && <QuizFeedback feedback={message.quiz.feedback} />}
                {message.quiz?.scenario && message !== currentScenario && <Scenario question={message.quiz.scenario} />}
                {!message.quiz && (message.content || message.pending) && (
                  <div className={'break-words rounded-2xl px-4 py-3 text-sm leading-relaxed ' + (message.role === 'user'
                    ? 'rounded-br-sm bg-indigo-600 text-white'
                    : 'rounded-bl-sm border border-white/10 bg-white/5 text-slate-100')}>
                    {message.content ? <div className="prose prose-invert max-w-none"><Markdown>{message.content}</Markdown></div>
                      : <span aria-hidden="true" className="tracking-widest text-indigo-300 motion-safe:animate-pulse">•••</span>}
                  </div>
                )}
                {message.notice && <p className="px-1 text-xs text-slate-400">{message.notice}</p>}
                {message.error && <p role="alert" className="px-1 text-sm text-rose-300">{message.error}</p>}
              </div>
            ))}
          </div>

          <form onSubmit={submitText} className="shrink-0 border-t border-white/10 p-3 sm:px-6 sm:py-4">
            {clearError && <p role="alert" className="mb-2 text-sm text-rose-300">{clearError}</p>}
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 p-1.5 focus-within:border-indigo-400/60">
              <input type="text" aria-label="Your response" placeholder="Type your response..."
                className="min-w-0 flex-1 px-3 py-2 text-sm outline-none placeholder:text-slate-400"
                value={inputValue} onChange={event => setInputValue(event.target.value)} />
              <button type="submit" aria-label="Send response" disabled={!inputValue.trim() || replyState !== 'idle' || clearing}
                className="rounded-lg bg-indigo-600 p-2.5 text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50">
                <Send size={18} aria-hidden="true" />
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
}

export default App;
