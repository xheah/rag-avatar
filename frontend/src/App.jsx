import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, List, ScrollText } from 'lucide-react';
import officeBackdrop from './assets/sales-office.webp';
import { PhotorealisticAvatar } from './components/CartoonAvatar';
import { CallStage } from './components/CallStage';
import CallSetup from './components/CallSetup';
import { ConversationDrawer } from './components/ConversationDrawer';
import { CAPTION_PREFERENCES_KEY, readCaptionPreferences } from './components/captionSettings';
import { AdaptiveActions, AdaptiveContext } from './components/AdaptiveRoleplay';
import { appendPhonemeCues, audioTimeAt, captionAt, createSpeechChunk, joinSpeechParts, mouthAtTime, SPEECH_PREROLL_SECONDS } from './components/nathanSpeech';
import { createSimliPcm, simliLeadIn, watchSimliOnset } from './components/simliAudio';
import { readSimliStage } from './components/simliStage';
import { useVideoAvatar } from './hooks/useVideoAvatar';
import { useCallSetupPlayback } from './hooks/useCallSetupPlayback';
import { useTranscriptBookmarks } from './hooks/useTranscriptBookmarks';
import { newId, usePracticeSession } from './hooks/usePracticeSession';
import { adaptiveTerminationLabel, useAdaptiveRoleplay } from './hooks/useAdaptiveRoleplay';
import { sendTelemetry, watchOutput } from './telemetry';
import { readTutorEvents } from './tutorEvents';
import { UiLanguageProvider, useUiLanguage } from './uiLanguage.jsx';
import { connectVoicePeer, loadVoiceConfiguration } from './voiceConnection';
import { applyTheme, otherTheme, readTheme, themeAction } from '../../src/static/theme';

const CHAT_IDLE_TIMEOUT_MS = 25000;
const AUDIO_SAMPLE_RATE = 44100;
const SOUND_KEY = 'sales-tutor-spoken-replies';
const CAPTIONS_KEY = 'sales-tutor-captions';
const LANGUAGE_KEY = 'sales-tutor-language';
const MIC_MODE_KEY = 'sales-tutor-mic-mode';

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

const STATUS = {
  idle: 'Ready',
  connecting: 'Connecting microphone',
  listening: 'Listening',
  armed: 'Hold to talk',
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
  armed: '按住说话',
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

const MANDARIN_NOTICE = {
  'Reply canceled.': '已取消回复。',
  'Keep each role-play reply within 1,500 characters.': '每条角色扮演回复最多可输入 1,500 个字符。',
  'Your session has expired. Refresh Sales Tutor to start a secure session.': '会话已过期。请刷新 Sales Tutor 以开启新会话。',
  'The tutor is unavailable. Please try again.': '导师暂时无法使用，请重试。',
  'The tutor couldn’t reply. Please try again.': '导师未能回复，请重试。',
  'The reply was interrupted. Please try again.': '回复已中断，请重试。',
  'The tutor returned an empty reply. Please try again.': '导师返回的回复为空，请重试。',
  'Speech stopped. The full reply is in the chat.': '语音播放已停止，可在对话记录中查看完整回复。',
  'Audio unavailable for this reply.': '这条回复暂时无法播放语音。',
  'The tutor took too long to reply. Please try again.': '导师回复超时，请重试。',
  'Couldn’t connect to Nathan. You can retry the same reply.': '无法连接 Nathan，你可以重试发送这条回复。',
  'Voice connection unavailable. Try turning the microphone on again.': '语音连接暂时不可用，请重新开启麦克风。',
  'Automatic interruption is unavailable. Use Stop reply while Nathan speaks.': '自动打断暂时不可用。Nathan 说话时，可选择“停止回复”。',
  'Microphone access was denied. You can still type a reply.': '麦克风权限已被拒绝，你仍可以输入文字回复。',
  'Microphone capture is unavailable. You can still type a reply.': '无法通过麦克风录音，你仍可以输入文字回复。',
  'No speech was transcribed. Hold to talk and try again.': '未转写出语音，请按住说话后重试。',
  'Chat history cleared.': '已清除对话记录。',
  'Chat couldn’t be cleared. Please try again.': '无法清除对话记录，请重试。',
  'Practice storage is busy. Try the same action again shortly.': '练习存储服务正忙，请稍后重试此操作。',
  'The tutor is busy. Try again in a moment.': '导师正忙，请稍后重试。',
  'The tutor took too long. Try sending your reply again.': '导师回复超时，请重试发送。',
  'That reply no longer matches this turn. Send it as a new reply.': '这条回复与当前轮次不符，请重新发送一条回复。',
  'This role-play has moved on. Review the current turn before replying.': '角色扮演已进入下一轮，请查看当前轮次再回复。',
  'Nathan couldn’t complete the coaching review. Your conversation is saved. Try Get coaching again.': 'Nathan 未能完成回顾。对话已保存，请再次选择“获取指导”。',
  'The tutor service is temporarily unavailable. Try again shortly.': '导师服务暂时不可用，请稍后重试。',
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
  const { t, uiLanguage } = useUiLanguage();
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
  const [callSetupOpen, setCallSetupOpen] = useState(false);
  const [transcriptTurn, setTranscriptTurn] = useState(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [line, setLine] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [captions, setCaptions] = useState(() => localStorage.getItem(CAPTIONS_KEY) !== 'off');
  const [captionPreferences, setCaptionPreferences] = useState(readCaptionPreferences);
  const [micMode, setMicMode] = useState(() => localStorage.getItem(MIC_MODE_KEY) === 'push' ? 'push' : 'hands-free');
  const [spokenReplies, setSpokenReplies] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const [language, setLanguage] = useState(() => localStorage.getItem(LANGUAGE_KEY) === 'zh' ? 'zh' : 'en');
  const [videoStage, setVideoStage] = useState(null);
  const activeReply = useRef(null);
  const clearPending = useRef(false);
  const { sessionId, storedAttempts, savedQuiz, restoreVersion, practiceState, restorePractice, rememberSession, forgetSession } =
    usePracticeSession({ activeReply, clearPending, setQuiz, setLine, language });
  const { bookmarks, toggleBookmark, clearBookmarks } = useTranscriptBookmarks(sessionId);
  const { scenarios: adaptiveScenarios, conversation, current: adaptiveCurrent, applyConversation, restoreAdaptive,
    invalidateAdaptiveRestore } = useAdaptiveRoleplay({ sessionId, activeReply, clearPending, language });
  const reportEvent = useCallback((event, provider, details) => {
    sendTelemetry(sessionId, { event, provider, ...details });
  }, [sessionId]);
  const { current: videoAvatar, video, audio, mode, notice, toggle: toggleAvatar, needsPlay, playVideo,
    profiles, profileId, selectProfile, loadProfiles, setAvatar } = useVideoAvatar(reportEvent);
  const callSetupPlayback = useCallSetupPlayback({ language, sessionId, videoAvatar });
  const sampleSetupSpeech = callSetupPlayback.sampleSpeech;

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
  const zh = uiLanguage === 'zh';
  let statusLabel = (zh ? MANDARIN_STATUS : STATUS)[status];
  if (adaptiveMode) {
    if (replyState === 'speaking') {
      statusLabel = activeReply.current?.adaptive?.operation === 'assess'
        ? (zh ? 'Nathan 正在指导' : 'Nathan is coaching') : (zh ? '客户正在说话' : 'Prospect speaking');
    } else if (replyState === 'evaluating') statusLabel = zh ? '正在回顾对话' : 'Reviewing conversation';
    else if (replyState === 'idle' && conversation?.termination) {
      statusLabel = conversation.assessment ? (zh ? '指导反馈已就绪' : 'Coaching ready')
        : adaptiveTerminationLabel(conversation.termination, uiLanguage);
    } else if (status === 'idle') statusLabel = conversation ? (zh ? '轮到你了' : 'Your turn') : (zh ? '选择场景' : 'Choose a scenario');
  } else if (!asking && practicing) {
    if (status === 'speaking') statusLabel = quiz.phase === 'feedback'
      ? (zh ? 'Nathan 正在指导' : 'Nathan is coaching') : (zh ? '客户正在说话' : 'Prospect speaking');
    if (status === 'idle' && quiz.phase === 'question') statusLabel = zh ? '轮到你了' : 'Your turn';
  }

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    if (!line || (!line.held && line.speaker !== 'You')) return;
    const duration = line.held ? captionPreferences.hold : 4500;
    const timer = setTimeout(() => setLine(current => current === line ? null : current), duration);
    return () => clearTimeout(timer);
  }, [line, captionPreferences.hold]);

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
    } else if (turn.streamFinished && !turn.canceled && turn.lastCaption) {
      setLine({ speaker: 'Nathan', text: turn.lastCaption, language: turn.language, held: true });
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
    const setupSpeech = sampleSetupSpeech(displayTime);
    if (setupSpeech) return setupSpeech;
    const turn = activeReply.current;
    if (turn?.audio?.state !== 'running') return null;
    return mouthAtTime(turn.audioChunks, turn.visemes, audioTimeAt(turn.audio, displayTime));
  }, [sampleSetupSpeech]);

  const clearUserCaption = useCallback(() => setLine(current => current?.speaker === 'You' ? null : current), []);

  const readCaption = useCallback(() => {
    const turn = activeReply.current;
    if (turn?.audio?.state !== 'running') return '';
    const text = captionAt(turn.audioChunks, turn.captionWords, audioTimeAt(turn.audio, performance.now()), turn.language);
    if (text) turn.lastCaption = text;
    return text;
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
        { role: 'user', key: `user-${id}`, transcriptId: `${clientId}:user`, language: turnLanguage, content: text },
        { role: 'avatar', key: `tutor-${id}`, transcriptId: `${clientId}:avatar`, language: turnLanguage, turnId: id, content: '' },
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
      if (response.status === 401) {
        const error = new Error('Your session has expired. Refresh Sales Tutor to start a secure session.');
        error.tutorCode = 'session_expired';
        throw error;
      }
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
        retry: ['practice_conflict', 'adaptive_conflict', 'session_expired'].includes(error.tutorCode) ? null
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

  useEffect(() => {
    if (micMode !== 'push') return;
    const disarm = () => { if (voiceRef.current) stopVoiceMode(); };
    const onVisibility = () => { if (document.hidden) disarm(); };
    const onBlur = () => { if (voiceRef.current?.pushReady) disarm(); };
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', disarm);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', disarm);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [micMode, stopVoiceMode]);

  const beginPushToTalk = () => {
    const connection = voiceRef.current;
    if (!connection?.pushReady || connection.pushTurn || clearPending.current || (adaptiveMode && (!conversation || conversation.termination))) return;
    connection.pushTurn = { onsetAt: performance.now(), final: '', preview: '' };
    if (spokenRef.current) prepareAudio();
    cancelReply({ quiet: true });
    setVoiceError('');
    connection.tracks.forEach(track => { track.enabled = true; });
    setSpeechActive(true);
    setVoiceState('transcribing');
  };

  const releasePushToTalk = (submit = true) => {
    const connection = voiceRef.current;
    const turn = connection?.pushTurn;
    if (!turn || turn.releasedAt !== undefined) return;
    turn.releasedAt = performance.now();
    connection.tracks.forEach(track => { track.enabled = false; });
    setSpeechActive(false);
    if (!submit) setTranscript('');
    // The muted track gives the recognizer a silence boundary while its last results arrive.
    connection.finalTimer = setTimeout(() => {
      if (voiceRef.current !== connection) return;
      connection.pushTurn = null;
      setTranscript('');
      setVoiceState('armed');
      if (!submit || clearPending.current) return;
      if (turn.preview) {
        void sendReply(turn.preview, { input: 'voice', language: connection.locale, voiceTiming: {
          speechOnset: turn.onsetAt, speechEnd: turn.releasedAt, transcriptFinal: Math.max(turn.releasedAt, turn.updatedAt),
          endOfTurn: performance.now(),
        } });
      } else setVoiceError('No speech was transcribed. Hold to talk and try again.');
    }, connection.pushDrainMs);
    turn.discard = !submit;
  };

  const toggleVoiceMode = async (locale = language) => {
    if (voiceRef.current) {
      stopVoiceMode();
      return;
    }

    if (spokenRef.current) prepareAudio();
    setVoiceError('');
    setVoiceState('connecting');
    const push = micMode === 'push';
    const connection = { controller: new AbortController(), transcript: '', push, locale };
    voiceRef.current = connection;
    const isCurrent = () => voiceRef.current === connection;
    const connectionError = () => {
      if (isCurrent()) {
        reportEvent('voice_failure', 'deepgram', { fallback: 'text' });
        stopVoiceMode('Voice connection unavailable. Try turning the microphone on again.');
      }
    };

    try {
      const config = await loadVoiceConfiguration(connection.controller.signal);
      if (!isCurrent()) return;
      connection.pushDrainMs = Math.min(6500, Math.max(0, config.endpointingMs ?? 500) + 900);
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
        connection.pushReady = push;
        setVoiceState(push ? 'armed' : 'listening');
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
        if (push) {
          const turn = connection.pushTurn;
          if (turn && !turn.discard && text) {
            turn.preview = joinSpeechParts([turn.final, text], locale);
            turn.updatedAt = performance.now();
            if (result.is_final || result.speech_final) turn.final = turn.preview;
            setTranscript(turn.preview);
          }
          return;
        }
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
      connection.tracks = stream.getTracks();
      connection.tracks.forEach(track => {
        if (push) track.enabled = false;
        pc.addTrack(track, stream);
      });
      connection.timeout = setTimeout(connectionError, 15000);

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
      const transport = connectVoicePeer(pc, { sessionId, language: locale, signal: connection.controller.signal });
      if (push) {
        await transport;
        return;
      }
      await Promise.all([transport, startInterruptionDetector().catch(() => {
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
      const replies = log.querySelectorAll('article[data-message-role="avatar"]');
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
    if (voiceRef.current?.push) stopVoiceMode();
    else if (voiceRef.current) {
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
      clearBookmarks();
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

  const changeSpokenReplies = next => {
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
    const currentMode = adaptiveModeRef.current ? 'adaptive' : askRef.current ? 'ask' : 'practice';
    if (next === currentMode) return;
    const selectingAdaptive = next === 'adaptive';
    stopVoiceMode();
    setChatFeedback(null);
    setAnnouncement('');
    setKeyboardOpen(false);
    setInputValue('');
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
  const changeCaptions = next => {
    setCaptions(next);
    localStorage.setItem(CAPTIONS_KEY, next ? 'on' : 'off');
  };
  const changeMicMode = next => {
    if (next === micMode) return;
    stopVoiceMode();
    setMicMode(next);
    localStorage.setItem(MIC_MODE_KEY, next);
  };
  const changeCaptionPreferences = next => {
    setCaptionPreferences(next);
    localStorage.setItem(CAPTION_PREFERENCES_KEY, JSON.stringify(next));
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
  const applyPreset = preset => {
    if (activeReply.current || clearPending.current) return;
    changeSpokenReplies(preset.spokenReplies);
    changeCaptions(preset.captions);
    changeLanguage(preset.language);
    setAvatar(preset.avatar, preset.profileId);
    setDrawer(null);
  };
  const adaptiveActive = Boolean(conversation && !conversation.termination);
  const reviewingAttempt = !adaptiveMode && !asking && quiz?.phase === 'feedback';
  const pendingReview = adaptiveMode && conversation?.termination && !conversation.assessment && !isBusy && !callSetupOpen
    ? `${conversation.id}:${conversation.revision}` : null;

  const openCallSetup = () => {
    if (activeReply.current || clearPending.current) return;
    stopVoiceMode();
    setCallSetupOpen(true);
  };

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
        <div className="mode-switch" role="group" aria-label={t('Training mode', '训练模式')} data-adaptive={Boolean(adaptiveScenarios)}>
          <button className="mode-option" type="button" title={t('Guided Practice · practise a single objection', '引导练习 · 练习回应一条客户异议')}
            aria-pressed={!asking && !adaptiveMode} disabled={isBusy} onClick={() => selectMode('practice')}>{zh ? '练习' : 'Practice'}</button>
          {adaptiveScenarios && <button className="mode-option" type="button" aria-label={t('Adaptive Role-play (experimental)', '自适应角色扮演（实验功能）')}
            title={t('Experimental · practise a multi-turn sales conversation', '实验功能 · 练习多轮销售对话')}
            aria-pressed={adaptiveMode} disabled={isBusy} onClick={() => selectMode('adaptive')}>{zh ? '角色扮演' : 'Role-play'}</button>}
          <button className="mode-option" type="button" title={t('Ask Nathan · get sales coaching from the playbook', '向 Nathan 提问 · 根据销售手册获取指导')}
            aria-pressed={asking} disabled={isBusy} onClick={() => selectMode('ask')}>{zh ? '向 Nathan 提问' : 'Ask Nathan'}</button>
        </div>
        <button className="button transcript-control" type="button" aria-label={t('Open transcript', '打开对话记录')}
          aria-haspopup="dialog" title={t('Open transcript', '打开对话记录')} onClick={() => openTranscript()}>
          <List size={18} aria-hidden="true" /><span>{zh ? '对话记录' : 'Transcript'}</span>
        </button>
      </header>

      <main className="session-body">
        <CallStage avatar={avatar} mode={mode} showVideoAvatar={showVideoAvatar} videoStage={videoStage}
          status={status} statusLabel={statusLabel}
          voiceActive={voiceActive} micReady={voiceActive && voiceState !== 'connecting'}
          micAvailable={typeof navigator.mediaDevices?.getUserMedia === 'function'}
          speechActive={speechActive} voiceError={t(voiceError, MANDARIN_NOTICE[voiceError])} onMic={() => void toggleVoiceMode()}
          micMode={micMode} onMicMode={changeMicMode} pushReady={voiceState === 'armed' || speechActive}
          onPushStart={beginPushToTalk} onPushRelease={releasePushToTalk}
          spokenReplies={spokenReplies} onSound={() => changeSpokenReplies(!spokenRef.current)}
          captions={captions} onCaptions={() => changeCaptions(!captions)}
          readCaption={readCaption} onSpokenCaption={clearUserCaption} transcript={transcript}
          line={line?.held && !captionPreferences.hold ? null : line} onAvatar={() => void toggleAvatar()}
          captionPreferences={captionPreferences} onCaptionPreferences={() => setDrawer('captionPreferences')}
          videoNotice={mode === 'connecting' ? notice || t('Connecting the video avatar…', '正在连接视频形象…') : notice}
          needsPlay={needsPlay} onPlay={() => void playVideo()} busy={isBusy} replyState={replyState}
          onStop={() => cancelReply()} practicing={adaptiveMode ? adaptiveActive : practicing && !asking} asking={asking}
          adaptive={adaptiveMode} canRespond={!adaptiveMode || adaptiveActive}
          onStart={() => runPracticeAction('start', 'Start quiz')}
          onEnd={() => adaptiveMode ? runAdaptiveAction('end') : runPracticeAction('end', 'End practice')}
          onResume={!adaptiveMode && !quiz && savedQuiz ? () => void restorePractice() : undefined} resumePhase={savedQuiz?.phase}
          keyboardOpen={keyboardOpen} keyboardControl={keyboardControl} onKeyboard={setKeyboardOpen}
          composer={{ composerInput, inputValue, onInput: setInputValue, onSubmit: submitText, maxLength: adaptiveMode ? 1500 : 4000 }}
          themeLabel={themeAction(theme)} onTheme={toggleTheme} onClear={() => setDrawer('clear')} onCallSetup={openCallSetup}
          onCallPresets={() => setDrawer('callPresets')}
          language={language} onLanguage={changeLanguage} profiles={profiles} profileId={profileId}
          onProfile={selectProfile} onLoadProfiles={loadProfiles}
          onTranscript={() => openTranscript(true)} announcement={announcement}
          feedback={chatFeedback && { ...chatFeedback, message: t(chatFeedback.message,
            MANDARIN_NOTICE[chatFeedback.message] ?? '导师未能回复，请重试。') }}
          onRetry={() => void sendReply(chatFeedback.retry.text, chatFeedback.retry)}
          practiceActions={adaptiveMode ? (
            <AdaptiveActions conversation={conversation} busy={isBusy} onAssess={() => runAdaptiveAction('assess')}
              onReview={() => setDrawer('adaptiveReview')} onRetry={() => runAdaptiveAction('start', { retry_of: conversation.id })}
              onSetup={() => setDrawer('adaptiveSetup')} />
          ) : reviewingAttempt && (
            <div className="practice-actions" role="group" aria-label={t('After your attempt', '答题后的操作')}>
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
              <div className="practice-progress" role="group" aria-label={t('Practice progress', '练习进度')}>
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
          captionPreferences={{ value: captionPreferences, onChange: changeCaptionPreferences }}
          callPresets={{ settings: { avatar: mode === 'rive' ? 'rive' : 'video', profileId, language, captions, spokenReplies },
            profiles, onApply: applyPreset }}
          messages={adaptiveMode ? (conversation?.events ?? []).map(event => ({
            key: event.ordinal, anchor: `adaptive-event-${event.ordinal}`, content: event.content,
            transcriptId: `${conversation.id}:${event.ordinal}`,
            role: event.kind === 'learner' ? 'user' : 'avatar',
            speakerLabel: event.kind === 'learner' ? 'You' : event.kind === 'coaching' ? 'Nathan · Coach' : 'Nathan · Prospect',
          })) : messages} chatLog={chatLog}
          bookmarks={bookmarks} onToggleBookmark={message => { rememberSession(); toggleBookmark(message); }}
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
        {callSetupOpen && <CallSetup language={language} sessionId={sessionId} playback={callSetupPlayback}
          onClose={() => setCallSetupOpen(false)} />}
      </main>
    </div>
  );
}

export default function LocalizedApp() {
  return <UiLanguageProvider><App /></UiLanguageProvider>;
}
