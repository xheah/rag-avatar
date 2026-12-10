import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, List, ScrollText } from 'lucide-react';
import officeBackdrop from './assets/sales-office.webp';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { CallStage } from './components/CallStage';
import { ConversationDrawer } from './components/ConversationDrawer';
import { AdaptiveActions, AdaptiveContext } from './components/AdaptiveRoleplay';
import { appendPhonemeCues, audioTimeAt, captionAt, createSpeechChunk, joinSpeechParts, mouthAtTime, SPEECH_PREROLL_SECONDS } from './components/nathanSpeech';
import { createSimliPcm, simliLeadIn, watchSimliOnset } from './components/simliAudio';
import { readSimliStage } from './components/simliStage';
import { useVideoAvatar } from './hooks/useVideoAvatar';
import { newId, usePracticeSession } from './hooks/usePracticeSession';
import { adaptiveTerminationLabel, useAdaptiveRoleplay } from './hooks/useAdaptiveRoleplay';
import { sendTelemetry, watchOutput } from './telemetry';
import { readTutorEvents } from './tutorEvents';
import { applyTheme, otherTheme, readTheme, themeAction } from '../../src/static/theme';

const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;
const SOUND_KEY = 'sales-tutor-spoken-replies';
const CAPTIONS_KEY = 'sales-tutor-captions';
const LANGUAGE_KEY = 'sales-tutor-language';

function reportTurn(turn) {
  const end = performance.now() - turn.startedAt;
  const offsets = turn.voiceTiming ?? {};
  const beforeRequest = at => at === undefined ? undefined : Math.max(0, turn.startedAt - at);
  sendTelemetry(turn.sessionId, {
    event: 'browser_turn', trace_id: turn.traceId, client_turn_id: turn.clientId, input: turn.input,
    avatar: turn.avatar, end_ms: end, first_text_ms: turn.firstTextMs, first_audio_ms: turn.firstAudioMs,
    speech_final_ms: offsets.speechEnd == null ? undefined : Math.max(0, offsets.transcriptFinal - offsets.speechEnd),
    speech_onset_before_request_ms: beforeRequest(offsets.speechOnset),
    speech_end_before_request_ms: beforeRequest(offsets.speechEnd),
    transcript_final_before_request_ms: beforeRequest(offsets.transcriptFinal),
    end_of_turn_before_request_ms: beforeRequest(offsets.endOfTurn),
    interrupted_ms: turn.interruptedMs, output_ceased_ms: turn.outputCeasedMs,
    buffer_underruns: turn.underruns,
  });
}

const BACKCHANNEL = /^(?:m+h+m+|m+hmm|uh[- ]huh|mm[- ]hmm|yeah|yes|right|okay|ok|sure|got it|嗯+|哦|对|好的|明白了)[.!?。！？]*$/i;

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
  feedback: 'Feedback ready',
  complete: 'Practice complete',
  ended: 'Practice ended',
  error: 'Connection issue',
  video: 'Connecting video',
};
const MANDARIN_STATUS = {
  idle: '已就绪',
  connecting: '正在连接麦克风',
  listening: '正在聆听',
  transcribing: '正在转写',
  preparing: '正在准备回答',
  speaking: 'Nathan 正在说话',
  evaluating: '正在评估回答',
  detected: '你正在说话',
  feedback: '反馈已就绪',
  complete: '练习已完成',
  ended: '练习已结束',
  error: '连接异常',
  video: '正在连接视频',
};

function closeVoiceConnection(connection) {
  if (!connection) return;
  clearTimeout(connection.timeout);
  clearTimeout(connection.finalTimer);
  connection.controller.abort();
  connection.pc?.close();
  connection.stream?.getTracks().forEach(track => track.stop());
  void connection.vad?.destroy().catch(() => {});
}

function stopReplyAudio(turn) {
  clearTimeout(turn.playbackTimer);
  turn.stopVideoClock?.();
  turn.stopOnsetClock?.();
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
  const [adaptiveMode, setAdaptiveMode] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [transcriptTurn, setTranscriptTurn] = useState(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [line, setLine] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [captions, setCaptions] = useState(() => localStorage.getItem(CAPTIONS_KEY) !== 'off');
  const [spokenReplies, setSpokenReplies] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const [language, setLanguage] = useState(() => localStorage.getItem(LANGUAGE_KEY) === 'zh' ? 'zh' : 'en');
  const [videoStage, setVideoStage] = useState(null);
  const activeReply = useRef(null);
  const clearPending = useRef(false);
  const { sessionId, storedAttempts, savedQuiz, restoreVersion, practiceState, restorePractice, rememberSession, forgetSession } =
    usePracticeSession({ activeReply, clearPending, setQuiz, setLine, language });
  const { scenarios: adaptiveScenarios, conversation, current: adaptiveCurrent, applyConversation, restoreAdaptive,
    invalidateAdaptiveRestore } = useAdaptiveRoleplay({ sessionId, activeReply, clearPending, language });
  const reportEvent = useCallback((event, provider, details) => {
    sendTelemetry(sessionId, { event, provider, ...details });
  }, [sessionId]);
  const { current: videoAvatar, video, audio, mode, notice, toggle: toggleAvatar, needsPlay, playVideo,
    profiles, profileId, selectProfile, loadProfiles } = useVideoAvatar(reportEvent);

  const audioContextRef = useRef(null);
  const voiceRef = useRef(null);
  const nextTurnId = useRef(0);
  const chatLog = useRef(null);
  const keyboardControl = useRef(null);
  const retryObjectionControl = useRef(null);
  const captionHandoff = useRef(null);
  const composerInput = useRef(null);
  const followChat = useRef(false);
  const openAtLatestReply = useRef(false);
  const askRef = useRef(false);
  const adaptiveModeRef = useRef(false);
  const assessedRevision = useRef(null);
  const spokenRef = useRef(spokenReplies);

  const voiceActive = voiceState !== 'idle';
  const practicing = ['question', 'feedback'].includes(quiz?.phase);
  const finishedPractice = quiz?.phase === 'complete' || quiz?.phase === 'ended';
  const reviewed = [...new Map([
    ...storedAttempts.map(attempt => [attempt.key, attempt]),
    ...messages.filter(message => message.assessment).map(message => [message.attemptId ?? message.key, message]),
  ]).values()];
  const assessments = reviewed.filter(message => message.roundId === quiz?.round_id);
  const assessed = assessments.at(-1);
  const idleStatus = !asking && (quiz?.phase === 'complete' || quiz?.phase === 'ended') ? quiz.phase
    : quiz?.feedback && !asking ? 'feedback' : 'idle';
  const status = replyState !== 'idle' ? replyState : mode === 'connecting' ? 'video'
    : speechActive ? 'detected'
    : voiceActive ? voiceState : voiceError || chatFeedback?.error ? 'error' : idleStatus;
  const zh = language === 'zh';
  let statusLabel = (zh ? MANDARIN_STATUS : STATUS)[status];
  if (adaptiveMode) {
    if (replyState === 'speaking') {
      statusLabel = activeReply.current?.adaptive?.operation === 'assess'
        ? (zh ? 'Nathan 正在指导' : 'Nathan is coaching') : (zh ? '客户正在说话' : 'Prospect speaking');
    } else if (replyState === 'evaluating') statusLabel = zh ? '正在回顾对话' : 'Reviewing conversation';
    else if (replyState === 'idle' && conversation?.termination) {
      statusLabel = conversation.assessment ? (zh ? '指导反馈已就绪' : 'Coaching ready')
        : adaptiveTerminationLabel(conversation.termination, language);
    } else if (status === 'idle') statusLabel = conversation ? (zh ? '轮到你了' : 'Your turn') : (zh ? '选择场景' : 'Choose a scenario');
  } else if (!asking && practicing) {
    if (status === 'speaking') statusLabel = quiz.phase === 'feedback'
      ? (zh ? 'Nathan 正在指导' : 'Nathan is coaching') : (zh ? '客户正在说话' : 'Prospect speaking');
    if (status === 'idle' && quiz.phase === 'question') statusLabel = zh ? '轮到你了' : 'Your turn';
  }

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    if (!line || line.speaker !== 'You') return;
    const timer = setTimeout(() => setLine(current => current === line ? null : current), 4500);
    return () => clearTimeout(timer);
  }, [line]);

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
    turn.stopOnsetClock?.();
    cancelAnimationFrame(turn.textFrame);
    if (turn.video) turn.video.onLost = null;
    activeReply.current = null;
    setReplyState('idle');
    if (turn.streamFinished && !turn.canceled && turn.text && (!turn.mediaDuration || !turn.captionWords.length)) {
      const fallback = { speaker: 'Nathan', text: turn.text, textOnly: !turn.mediaDuration, language: turn.language };
      if (fallback.textOnly) setAnnouncement(turn.text);
      // Leave a brief reading window for a submitted response when Nathan has no timed captions.
      const delay = turn.input === 'control' ? 0 : 700 - (performance.now() - turn.startedAt);
      if (delay > 0) captionHandoff.current = setTimeout(() => setLine(fallback), delay);
      else setLine(fallback);
    }
    if (!turn.waitForCessation) reportTurn(turn);
  }, []);

  const finishPlayback = useCallback(turn => {
    if (activeReply.current !== turn || turn.pendingAudio.length || turn.sources.size) return;
    clearTimeout(turn.playbackTimer);
    const settle = () => {
      if (activeReply.current !== turn || turn.sources.size) return;
      if (turn.streamFinished) finishReply(turn);
      else {
        turn.outputActive = false;
        setReplyState('preparing');
      }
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
    return captionAt(turn.audioChunks, turn.captionWords, audioTimeAt(turn.audio, performance.now()), turn.language);
  }, []);

  const cancelReply = useCallback(({ quiet = false } = {}) => {
    const turn = activeReply.current;
    if (!turn) return;
    turn.canceled = true;
    const interrupted = performance.now();
    turn.interruptedMs = interrupted - turn.startedAt;
    const cutoff = turn.audio?.currentTime;
    const hadAudibleOutput = turn.firstAudioMs !== undefined && turn.sources.size > 0
      && audioTimeAt(turn.audio, interrupted) < turn.audioEnd;
    turn.controller.abort();
    stopReplyAudio(turn);
    clearTimeout(captionHandoff.current);
    setLine(null);
    if (hadAudibleOutput) {
      turn.waitForCessation = true;
      watchOutput(turn.audio, Math.min(cutoff, turn.audioEnd), when => {
        if (when !== undefined) turn.outputCeasedMs = when - turn.startedAt;
        reportTurn(turn);
      }, 500);
    }
    finishReply(turn);
    if (turn.adaptive && !turn.adaptiveRevision) void restoreAdaptive({ conversationId: turn.adaptive.conversation_id });
    if (turn.practice && !turn.quizReceived) void restorePractice();
    if (!quiet && !turn.streamFinished) setChatFeedback({ message: 'Reply canceled.' });
  }, [finishReply, restoreAdaptive, restorePractice]);

  const sendReply = useCallback(async (text, options = {}) => {
    if (activeReply.current || clearPending.current) return;
    let adaptive = options.adaptive;
    if (!adaptive && adaptiveModeRef.current && !options.action) {
      const current = adaptiveCurrent.current;
      if (!current || current.termination) return;
      adaptive = { operation: 'reply', conversation_id: current.id, expected_revision: current.revision };
    }
    if (!adaptive && !text.trim()) return;
    if (adaptive?.operation === 'reply' && text.length > 1500) {
      setChatFeedback({ error: true, message: 'Keep each role-play reply within 1,500 characters.' });
      return;
    }
    const action = options.action ?? (askRef.current ? 'ask' : 'auto');
    const speak = spokenRef.current;
    const audio = speak ? prepareAudio() : null;
    const videoSession = audio && videoAvatar.current?.ready ? videoAvatar.current : null;
    const turnLanguage = options.language ?? language;
    const id = options.id ?? ++nextTurnId.current;
    const clientId = options.clientId ?? newId();
    const expectedPractice = options.id ? options.expectedPractice
      : action === 'start' || action === 'ask' ? undefined : practiceState.current;
    restoreVersion.current++;
    invalidateAdaptiveRestore();
    if (action === 'start' || adaptive?.operation === 'start') rememberSession();
    const turn = {
      id, sessionId, clientId, avatar: videoSession ? 'simli' : 'rive',
      language: turnLanguage,
      controller: new AbortController(),
      audio,
      video: videoSession,
      pendingAudio: [],
      input: options.input ?? 'text',
      startedAt: performance.now(),
      voiceTiming: options.voiceTiming,
      adaptive,
      practice: !adaptive && (Boolean(expectedPractice) || !['ask', 'auto'].includes(action)),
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
      if (!turn.outputActive && !turn.stopOnsetClock) {
        const firstVoice = chunk.levels.findIndex(level => level > 0.014);
        if (firstVoice >= 0) {
          turn.stopOnsetClock = watchOutput(turn.audio, start + firstVoice * chunk.step, at => {
            turn.stopOnsetClock = null;
            if (at !== undefined && activeReply.current === turn) {
              turn.firstAudioMs ??= at - turn.startedAt;
              turn.outputActive = true;
              setReplyState('speaking');
            }
          });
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
    clearTimeout(captionHandoff.current);
    setAnnouncement('');
    setLine(turn.input === 'control' ? null : { speaker: 'You', text, language: turnLanguage });
    setChatFeedback(null);
    setReplyState('preparing');
    if (!adaptive) {
      if (options.id) updateReply(turn, { content: '', explanation: null, assessment: null });
      else setMessages(previous => [...previous,
        { role: 'user', key: `user-${id}`, content: text },
        { role: 'avatar', key: `tutor-${id}`, turnId: id, content: '' },
      ]);
    }

    let idleTimeout;
    const resetIdleTimeout = () => {
      clearTimeout(idleTimeout);
      idleTimeout = setTimeout(() => turn.controller.abort(), CHAT_IDLE_TIMEOUT_MS);
    };
    resetIdleTimeout();
    try {
      const presentation = { language: turnLanguage, avatar_id: videoSession?.profileId };
      const response = await fetch(adaptive ? '/api/adaptive/turn' : '/api/chat_stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(adaptive ? { message: text, session_id: sessionId, turn_id: clientId, speak, adaptive, ...presentation }
          : { message: text, session_id: sessionId, turn_id: clientId, action, speak, ...presentation,
          expected_practice: expectedPractice,
          ignore_saved_practice: action === 'auto' && !expectedPractice,
          }),
        signal: turn.controller.signal,
      });
      if (!response.ok || !response.body) throw new Error('The tutor is unavailable. Please try again.');
      if (activeReply.current !== turn) return;

      let raw = '';
      let content = '';
      let published = '';
      const publishText = () => {
        turn.textFrame = undefined;
        if (activeReply.current === turn && content !== published) {
          published = content;
          if (!adaptive) updateReply(turn, { content });
        }
      };
      for await (const payload of readTutorEvents(response.body, resetIdleTimeout)) {
        if (activeReply.current !== turn) return;
        if (adaptive && payload.client_turn_id && (payload.client_turn_id !== clientId
          || payload.conversation_id !== adaptive.conversation_id)) continue;
        if (adaptive && !turn.adaptiveRevision && ['chunk', 'audio_chunk', 'phoneme_timestamps', 'word_timestamps'].includes(payload.type)) continue;
        if (adaptive && turn.adaptiveRevision && payload.revision !== turn.adaptiveRevision) continue;
        if (payload.trace_id) turn.traceId = payload.trace_id;
        if (payload.type === 'error') {
          const error = new Error(payload.message || 'The tutor couldn’t reply. Please try again.');
          error.tutorCode = payload.code;
          throw error;
        }
        if (payload.type === 'evaluating') {
          if (!adaptive) turn.practice = true;
          setReplyState('evaluating');
        } else if (payload.type === 'adaptive' && adaptive && payload.content?.id === adaptive.conversation_id) {
          turn.adaptiveRevision = payload.content.revision;
          applyConversation(payload.content);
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
          turn.quizReceived = true;
          practiceState.current = nextQuiz.state_key ?? null;
          if (nextQuiz.round_id) rememberSession();
          setQuiz(nextQuiz);
          if (nextQuiz.feedback && nextQuiz.phase === 'feedback') {
            updateReply(turn, {
              assessment: nextQuiz.feedback, assessmentNumber: nextQuiz.number,
              attemptNumber: nextQuiz.attempt_number, roundId: nextQuiz.round_id, transcript: text,
              attemptId: nextQuiz.attempt_id,
            });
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
            reportEvent('transport_failure', 'browser', { fallback: 'text' });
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

      if (!turn.streamFinished) throw new Error('The reply was interrupted. Please try again.');
      if (!content && !turn.adaptiveRevision) throw new Error('The tutor returned an empty reply. Please try again.');
      cancelAnimationFrame(turn.textFrame);
      publishText();
      turn.text = content;
      if (turn.pendingAudio.length && !turn.sentVideoAudio) startVideoAudio();
      const hasAudio = turn.mediaDuration || turn.pendingAudio.length;
      if (content && spokenRef.current && speak && (turn.audioUnavailable || !hasAudio)) {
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
        code: error.tutorCode,
        message: turn.controller.signal.aborted
          ? 'The tutor took too long to reply. Please try again.'
          : error instanceof TypeError ? 'Couldn’t connect to Nathan. You can retry the same reply.' : error.message,
        retry: ['practice_conflict', 'adaptive_conflict'].includes(error.tutorCode) ? null
          : { text, action, adaptive, id, clientId, expectedPractice, input: options.input, language: turnLanguage },
      });
      if (!error.tutorCode) reportEvent('transport_failure', 'browser', { fallback: 'text' });
      turn.controller.abort();
      stopReplyAudio(turn);
      finishReply(turn);
      if (adaptive && (!turn.adaptiveRevision || error.tutorCode === 'adaptive_conflict')) {
        void restoreAdaptive({ conversationId: adaptive.conversation_id });
      }
      if (turn.practice && !turn.quizReceived) void restorePractice();
    } finally {
      clearTimeout(idleTimeout);
    }
  }, [adaptiveCurrent, applyConversation, cancelReply, finishPlayback, finishReply, invalidateAdaptiveRestore, practiceState, prepareAudio,
    language, rememberSession, reportEvent, restoreAdaptive, restorePractice, restoreVersion, sessionId, updateReply, videoAvatar]);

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

  const toggleVoiceMode = async (locale = language) => {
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
      if (isCurrent()) {
        reportEvent('voice_failure', 'deepgram', { fallback: 'text' });
        stopVoiceMode('Voice connection unavailable. Try turning the microphone on again.');
      }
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
      const submitWhenQuiet = () => {
        clearTimeout(connection.finalTimer);
        if (connection.transcriptFinal === undefined || connection.speaking) return;
        connection.finalTimer = setTimeout(() => {
          if (!isCurrent() || clearPending.current) return;
          const finalText = connection.transcript;
          const voiceTiming = {
            speechOnset: connection.onsetAt, speechEnd: connection.endAt,
            transcriptFinal: connection.transcriptFinal, endOfTurn: performance.now(),
          };
          const backchannel = connection.overlapped && BACKCHANNEL.test(finalText);
          Object.assign(connection, {
            transcript: '', transcriptFinal: undefined, onsetAt: undefined, endAt: undefined,
            overlapped: false, interim: '',
          });
          setSpeechActive(false);
          setTranscript('');
          setVoiceState('listening');
          if (backchannel) reportEvent('backchannel', 'deepgram');
          else if (finalText) {
            cancelReply({ quiet: true });
            void sendReply(finalText, { input: 'voice', voiceTiming, language: locale });
          }
        }, 240);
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
          clearTimeout(connection.finalTimer);
          connection.transcriptFinal = undefined;
          connection.interim = text;
          connection.overlapped ||= Boolean(activeReply.current);
          const preview = joinSpeechParts([connection.transcript, text], locale);
          if (result.is_final || result.speech_final) connection.transcript = preview;
          setVoiceState('transcribing');
          setTranscript(preview);
        }
        if (result.speech_final) {
          connection.transcriptFinal = performance.now();
          submitWhenQuiet();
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
          body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type, session_id: sessionId, language: locale }),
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
          minSpeechMs: 256,
          onSpeechStart: () => {
            if (!isCurrent() || channel.readyState !== 'open') return;
            clearTimeout(connection.finalTimer);
            connection.speaking = true;
            connection.onsetAt ??= performance.now();
            connection.overlapped ||= Boolean(activeReply.current);
            connection.endAt = undefined;
            setSpeechActive(true);
            setVoiceState('transcribing');
          },
          onSpeechRealStart: () => {
            if (!isCurrent() || channel.readyState !== 'open') return;
            if (!connection.interim || !BACKCHANNEL.test(connection.interim)) cancelReply({ quiet: true });
          },
          onSpeechEnd: () => {
            if (!isCurrent()) return;
            connection.speaking = false;
            connection.endAt = performance.now();
            setSpeechActive(false);
            submitWhenQuiet();
          },
          onVADMisfire: () => {
            if (!isCurrent()) return;
            connection.speaking = false;
            setSpeechActive(false);
            if (!connection.transcript) {
              connection.onsetAt = undefined;
              connection.overlapped = false;
              setVoiceState('listening');
              setTranscript('');
            }
            reportEvent('vad_misfire', 'vad');
            submitWhenQuiet();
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
        if (isCurrent()) {
          reportEvent('voice_failure', 'vad', { fallback: 'manual_stop' });
          setVoiceError('Automatic interruption is unavailable. Use Stop reply while Nathan speaks.');
        }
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
    if (!log || drawer !== 'transcript') return;
    if (openAtLatestReply.current) {
      openAtLatestReply.current = false;
      const replies = log.querySelectorAll(adaptiveMode ? 'article[aria-label^="Nathan ·"]' : 'article[aria-label="Tutor"]');
      const reply = replies[replies.length - 1];
      if (reply) log.scrollTop += reply.getBoundingClientRect().top - log.getBoundingClientRect().top;
    } else if (followChat.current) log.scrollTop = log.scrollHeight;
  }, [messages, conversation, drawer, adaptiveMode]);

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
    restoreVersion.current++;
    invalidateAdaptiveRestore();
    setClearing(true);
    cancelReply();
    setChatFeedback(null);
    clearTimeout(captionHandoff.current);
    setLine(null);
    setDrawer(null);
    if (voiceRef.current) {
      clearTimeout(voiceRef.current.finalTimer);
      Object.assign(voiceRef.current, { transcript: '', transcriptFinal: undefined, interim: '' });
    }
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
      forgetSession();
      applyConversation(null);
      setInputValue('');
      setAnnouncement('');
      setAsking(false);
      askRef.current = false;
      setAdaptiveMode(false);
      adaptiveModeRef.current = false;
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
  const openTranscript = (latest = false) => {
    openAtLatestReply.current = latest;
    followChat.current = false;
    setTranscriptTurn(null);
    setDrawer('transcript');
  };
  const openAdaptiveEvidence = ordinal => {
    followChat.current = false;
    setTranscriptTurn(ordinal);
    setDrawer('transcript');
  };
  const selectMode = next => {
    if (activeReply.current || clearPending.current) return;
    const selectingAdaptive = next === 'adaptive';
    if (selectingAdaptive !== adaptiveModeRef.current) {
      stopVoiceMode();
      setChatFeedback(null);
      setKeyboardOpen(false);
    }
    adaptiveModeRef.current = selectingAdaptive;
    setAdaptiveMode(selectingAdaptive);
    askRef.current = next === 'ask';
    setAsking(next === 'ask');
    clearTimeout(captionHandoff.current);
    const savedLine = selectingAdaptive ? adaptiveCurrent.current?.events.at(-1)?.content : null;
    setLine(savedLine ? { speaker: 'Nathan', text: savedLine, textOnly: true } : null);
    if (selectingAdaptive && !adaptiveCurrent.current) {
      setDrawer('adaptiveSetup');
      void restoreAdaptive();
    }
  };
  const runAdaptiveAction = (operation, selection = {}) => {
    const current = adaptiveCurrent.current;
    setDrawer(null);
    void sendReply('', { input: 'control', adaptive: {
      operation, conversation_id: operation === 'start' ? newId() : current.id,
      expected_revision: operation === 'start' ? 0 : current.revision, ...selection,
    } });
  };
  const toggleCaptions = () => {
    const next = !captions;
    setCaptions(next);
    localStorage.setItem(CAPTIONS_KEY, next ? 'on' : 'off');
  };
  const changeLanguage = next => {
    if (next === language) return;
    const reopenMic = Boolean(voiceRef.current);
    if (reopenMic) stopVoiceMode();
    setLanguage(next);
    localStorage.setItem(LANGUAGE_KEY, next);
    if (quiz?.phase === 'question') void restorePractice({ locale: next, updateCaption: !adaptiveMode && !asking });
    if (reopenMic) void toggleVoiceMode(next);
  };
  const isBusy = clearing || replyState !== 'idle';
  const adaptiveActive = Boolean(conversation && !conversation.termination);
  const reviewingAttempt = !adaptiveMode && !asking && quiz?.phase === 'feedback';
  const pendingReview = adaptiveMode && conversation?.termination && !conversation.assessment && !isBusy
    ? `${conversation.id}:${conversation.revision}` : null;

  useEffect(() => {
    if (!pendingReview || assessedRevision.current === pendingReview) return;
    const timer = setTimeout(() => {
      const current = adaptiveCurrent.current;
      if (!adaptiveModeRef.current || !current || activeReply.current || clearPending.current) return;
      assessedRevision.current = pendingReview;
      void sendReply('', { input: 'control', adaptive: {
        operation: 'assess', conversation_id: current.id, expected_revision: current.revision,
      } });
    }, 250);
    return () => clearTimeout(timer);
  }, [pendingReview, adaptiveCurrent, sendReply]);

  useEffect(() => {
    if (reviewingAttempt && !isBusy && document.activeElement === keyboardControl.current) {
      retryObjectionControl.current?.focus({ preventScroll: true });
    }
  }, [reviewingAttempt, isBusy]);

  // Keep a reply that started on Rive there if Simli connects while it is playing.
  const showVideoAvatar = mode === 'video' && (replyState === 'idle' || Boolean(activeReply.current?.video));
  const avatar = (
    <div className="stage-media" aria-hidden="true">
      <img className="avatar-stage__backdrop" src={officeBackdrop} alt="" fetchPriority="high" hidden={showVideoAvatar} />
      <div className="portrait">
        <video ref={video} className="avatar-frame__video" hidden={!showVideoAvatar && mode !== 'connecting'} autoPlay playsInline muted
          onLoadedMetadata={() => void playVideo()}
          onLoadedData={({ currentTarget }) => setVideoStage(readSimliStage(currentTarget))} />
        {!showVideoAvatar && <PhotorealisticAvatar sampleSpeech={sampleSpeech}
          onRenderFailure={() => reportEvent('avatar_failure', 'rive', { fallback: 'static_avatar' })} />}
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
          <AudioLines size={17} aria-hidden="true" />
          <h1>Sales Tutor</h1>
        </div>
        <div className="mode-switch" role="group" aria-label="Training mode" data-adaptive={Boolean(adaptiveScenarios)}>
          <button className="mode-option" type="button" title="Guided Practice · practise a single objection"
            aria-pressed={!asking && !adaptiveMode} disabled={isBusy} onClick={() => selectMode('practice')}>{zh ? '练习' : 'Practice'}</button>
          {adaptiveScenarios && <button className="mode-option" type="button" aria-label="Adaptive Role-play (experimental)"
            title="Experimental · practise a multi-turn sales conversation"
            aria-pressed={adaptiveMode} disabled={isBusy} onClick={() => selectMode('adaptive')}>{zh ? '角色扮演' : 'Role-play'}</button>}
          <button className="mode-option" type="button" title="Ask Nathan · get sales coaching from the playbook"
            aria-pressed={asking} disabled={isBusy} onClick={() => selectMode('ask')}>{zh ? '向 Nathan 提问' : 'Ask Nathan'}</button>
        </div>
        <button className="button transcript-control" type="button" aria-label="Open transcript"
          aria-haspopup="dialog" title="Open transcript" onClick={() => openTranscript()}>
          <List size={18} aria-hidden="true" /><span>{zh ? '对话记录' : 'Transcript'}</span>
        </button>
      </header>

      <main className="session-body">
        <CallStage avatar={avatar} mode={mode} showVideoAvatar={showVideoAvatar} videoStage={videoStage}
          status={status} statusLabel={statusLabel}
          voiceActive={voiceActive} micReady={voiceActive && voiceState !== 'connecting'}
          micAvailable={typeof navigator.mediaDevices?.getUserMedia === 'function'}
          speechActive={speechActive} voiceError={voiceError} onMic={() => void toggleVoiceMode()}
          spokenReplies={spokenReplies} onSound={toggleSpokenReplies} captions={captions} onCaptions={toggleCaptions}
          readCaption={readCaption} onSpokenCaption={clearUserCaption} transcript={transcript} line={line} onAvatar={() => void toggleAvatar()}
          videoNotice={mode === 'connecting' ? notice || 'Connecting the video avatar…' : notice}
          needsPlay={needsPlay} onPlay={() => void playVideo()} busy={isBusy} replyState={replyState}
          onStop={() => cancelReply()} practicing={adaptiveMode ? adaptiveActive : practicing && !asking} asking={asking}
          adaptive={adaptiveMode} canRespond={!adaptiveMode || adaptiveActive}
          onStart={() => runPracticeAction('start', 'Start quiz')}
          onEnd={() => adaptiveMode ? runAdaptiveAction('end') : runPracticeAction('end', 'End practice')}
          onResume={!adaptiveMode && !quiz && savedQuiz ? () => void restorePractice() : undefined} resumePhase={savedQuiz?.phase}
          keyboardOpen={keyboardOpen} keyboardControl={keyboardControl} onKeyboard={setKeyboardOpen}
          composer={{ composerInput, inputValue, onInput: setInputValue, onSubmit: submitText, maxLength: adaptiveMode ? 1500 : 4000 }}
          themeLabel={themeAction(theme)} onTheme={toggleTheme} onClear={() => setDrawer('clear')}
          language={language} onLanguage={changeLanguage} profiles={profiles} profileId={profileId}
          onProfile={selectProfile} onLoadProfiles={loadProfiles}
          onTranscript={() => openTranscript(true)} announcement={announcement}
          feedback={chatFeedback} onRetry={() => void sendReply(chatFeedback.retry.text, chatFeedback.retry)}
          practiceActions={adaptiveMode ? (
            <AdaptiveActions conversation={conversation} busy={isBusy} language={language} onAssess={() => runAdaptiveAction('assess')}
              onReview={() => setDrawer('adaptiveReview')} onRetry={() => runAdaptiveAction('start', { retry_of: conversation.id })}
              onSetup={() => setDrawer('adaptiveSetup')} />
          ) : reviewingAttempt && (
            <div className="practice-actions" role="group" aria-label="After your attempt">
              <button type="button" ref={retryObjectionControl} className="button button--primary" disabled={isBusy}
                onClick={() => runPracticeAction('retry', 'Retry scenario')}>{zh ? '再试一次' : 'Retry objection'}</button>
              <button type="button" className="button" disabled={isBusy}
                onClick={() => runPracticeAction('next', 'Continue')}>
                {quiz.number === quiz.total ? (zh ? '完成练习' : 'Finish practice') : (zh ? '下一题' : 'Next scenario')}
              </button>
              {assessed && (
                <button type="button" className="button button--quiet" aria-haspopup="dialog"
                  onClick={() => setDrawer('feedback')}>{zh ? '查看反馈' : 'Review feedback'}</button>
              )}
            </div>
          )}
          context={adaptiveMode ? (
            <AdaptiveContext conversation={conversation} language={language} onBrief={() => setDrawer('adaptiveBrief')}
              onSetup={() => setDrawer('adaptiveSetup')} />
          ) : !asking && <>
            {practicing && (
              <div className="practice-progress" role="group" aria-label="Practice progress">
                <p className="practice-progress__count" aria-live="polite" aria-atomic="true">
                  <strong>{zh ? `第 ${quiz.number} / ${quiz.total} 题` : `Scenario ${quiz.number} of ${quiz.total}`}</strong>{' '}
                  <span>{zh ? `第 ${quiz.attempt_number} 次尝试` : `Attempt ${quiz.attempt_number}`}</span>
                </p>
                <button className="button button--quiet" type="button" aria-haspopup="dialog"
                  onClick={() => setDrawer('scenario')}>{zh ? '查看客户异议' : 'Read objection'}</button>
              </div>
            )}
            {finishedPractice && <button className="button stage-chip" type="button" aria-haspopup="dialog"
              onClick={() => setDrawer('summary')}>
              <ScrollText size={15} aria-hidden="true" />{zh ? '练习总结' : 'Practice summary'}
            </button>}
          </>} />

        <ConversationDrawer view={drawer} onClose={() => setDrawer(null)} language={language}
          messages={adaptiveMode ? (conversation?.events ?? []).map(event => ({
            key: event.ordinal, anchor: `adaptive-event-${event.ordinal}`, content: event.content,
            role: event.kind === 'learner' ? 'user' : 'avatar',
            speakerLabel: event.kind === 'learner' ? 'You' : event.kind === 'coaching' ? 'Nathan · Coach' : 'Nathan · Prospect',
          })) : messages} chatLog={chatLog}
          onScroll={({ currentTarget }) => {
            const { scrollTop, scrollHeight, clientHeight } = currentTarget;
            followChat.current = scrollHeight - scrollTop - clientHeight < 64;
          }} quiz={quiz} busy={isBusy} onSkip={() => runPracticeAction('next', 'Skip scenario')}
          assessed={assessed} assessments={assessments} reviewed={reviewed} onHistory={() => setDrawer('history')}
          onTranscript={() => openTranscript()} onConfirmClear={handleClear}
          adaptiveTranscript={adaptiveMode} transcriptTurn={transcriptTurn} onAdaptiveEvidence={openAdaptiveEvidence}
          adaptiveConversation={conversation} adaptiveSetup={adaptiveScenarios && {
            scenarios: adaptiveScenarios, conversation, language,
            onStart: (scenario, difficulty) => runAdaptiveAction('start', {
              scenario_id: scenario.id, scenario_version: scenario.version, difficulty,
            }),
            onContinue: () => setDrawer(null),
          }} />
      </main>
    </div>
  );
}

export default App;
