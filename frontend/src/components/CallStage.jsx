import { useEffect, useRef, useState } from 'react';
import {
  Captions, Check, Keyboard, Mic, MicOff, Moon, PhoneOff, Play, Send, Settings2, Square, Sun, Volume2, VolumeX, X,
} from 'lucide-react';
import { useUiLanguage } from '../uiLanguage.jsx';

export function IconButton({ label, tooltip = label, children, className = '', ...props }) {
  return <button type="button" className={`button icon-button ${className}`} aria-label={label}
    data-tooltip={tooltip} {...props}>{children}</button>;
}

function SpeechCaptions({ active, readCaption, onSpokenCaption, transcript, line, onTranscript, adaptive, language, preferences }) {
  const { t } = useUiLanguage();
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (!active) return;
    let started = false;
    const sample = () => {
      const text = readCaption();
      setSpoken(text);
      if (text && !started) {
        started = true;
        onSpokenCaption();
      }
    };
    const timer = setInterval(sample, 80);
    return () => clearInterval(timer);
  }, [active, onSpokenCaption, readCaption]);

  // Live transcription takes precedence if the user speaks over Nathan.
  const speaker = transcript ? 'You' : spoken ? 'Nathan' : line?.speaker;
  const text = transcript || spoken || line?.text;
  if (!text) return null;
  const readable = !spoken && !transcript && line?.speaker === 'Nathan';
  const longReply = readable && text.length > (adaptive ? 115 : 180);
  return (
    <div className="speech-caption" data-speaker={speaker} data-readable={readable}
      data-caption-size={preferences.size} data-caption-contrast={preferences.contrast}>
      <div className="caption-heading">
        <span className="caption-speaker">{speaker === 'You' ? t('You', '你') : speaker}</span>
        {longReply && <button className="caption-transcript" type="button" aria-haspopup="dialog"
          onClick={onTranscript}>{t('Read in transcript', '在对话记录中查看')}</button>}
      </div>
      <p lang={transcript ? language : line?.language ?? language} aria-label={transcript ? t('Live transcript', '实时转写')
        : speaker === 'You' ? t('Your speech captions', '你的语音字幕') : t('Nathan’s speech captions', 'Nathan 的语音字幕')}
        className={readable ? 'caption-copy caption-copy--readable' : 'caption-copy'}
        tabIndex={readable && text.length > 100 ? 0 : undefined}>{text}</p>
    </div>
  );
}

function Composer({ composerInput, inputValue, onInput, onSubmit, onClose, asking, busy, language, maxLength = 4000 }) {
  const { t } = useUiLanguage();
  useEffect(() => { composerInput.current?.focus({ preventScroll: true }); }, [composerInput]);
  return (
    <form id="stage-composer" className="stage-composer" onSubmit={onSubmit}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <div className="stage-composer__input" data-draft={inputValue}>
        <textarea rows={1} maxLength={maxLength} ref={composerInput} aria-label={t('Your response', '你的回答')} lang={language}
          placeholder={asking ? t('Ask Nathan a question…', '向 Nathan 提问…') : t('Type a response…', '输入你的回答…')}
          value={inputValue}
          onChange={event => onInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) onSubmit(event);
          }} />
      </div>
      <button type="submit" aria-label={t('Send response', '发送回答')} title={t('Send response', '发送回答')} className="button icon-button button--primary"
        disabled={!inputValue.trim() || busy}><Send size={16} aria-hidden="true" /></button>
      <IconButton label={t('Close keyboard input', '关闭键盘输入')} onClick={onClose}><X size={18} aria-hidden="true" /></IconButton>
    </form>
  );
}

function PushToTalkButton({ enabled, held, onStart, onRelease }) {
  const { t } = useUiLanguage();
  const source = useRef(null);
  const end = (input, submit) => {
    if (source.current !== input) return;
    source.current = null;
    onRelease(submit);
  };
  return <button type="button" className="button push-to-talk" aria-disabled={!enabled} aria-pressed={held}
    aria-label={t('Hold to talk', '按住说话')}
    aria-keyshortcuts="Space Enter" title={t('Hold the button, Space, or Enter. Release to send.', '按住按钮、空格键或回车键说话，松开发送。')}
    onContextMenu={event => event.preventDefault()}
    onPointerDown={event => {
      if (!enabled || event.button !== 0 || source.current !== null) return;
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      source.current = event.pointerId;
      onStart();
    }}
    onPointerUp={event => end(event.pointerId, true)}
    onPointerCancel={event => end(event.pointerId, false)}
    onLostPointerCapture={event => end(event.pointerId, false)}
    onKeyDown={event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (!enabled || event.repeat || source.current !== null) return;
      source.current = event.key;
      onStart();
    }}
    onKeyUp={event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      end(event.key, true);
    }}
    onBlur={() => { if (source.current !== null) end(source.current, false); }}>
    {held ? t('Release to send', '松开发送') : t('Hold to talk', '按住说话')}
  </button>;
}

export function CallStage({
  avatar, mode, showVideoAvatar, videoStage, status, statusLabel, voiceActive, micReady, micAvailable, speechActive, voiceError, onMic,
  spokenReplies, onSound, captions, onCaptions, readCaption, onSpokenCaption, transcript, line, onAvatar, videoNotice,
  needsPlay, onPlay, busy, replyState, onStop, practicing, asking, onStart, onEnd, onResume, resumePhase,
  adaptive = false, canRespond = true,
  keyboardOpen, keyboardControl, onKeyboard, composer, context, practiceActions, themeLabel, onTheme, onClear,
  language, onLanguage, profiles, profileId, onProfile, onLoadProfiles, feedback, onRetry,
  onTranscript, onCallSetup, onCallPresets, announcement, micMode, onMicMode, pushReady, onPushStart, onPushRelease,
  captionPreferences, onCaptionPreferences,
}) {
  const { t, uiLanguage, setUiLanguage } = useUiLanguage();
  const settings = useRef(null);
  useEffect(() => {
    const close = event => {
      const menu = settings.current;
      if (menu?.open && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  const closeSettings = () => {
    settings.current.open = false;
    settings.current.querySelector('summary')?.focus();
  };
  const closeKeyboard = () => {
    onKeyboard(false);
    keyboardControl.current?.focus({ preventScroll: true });
  };
  const MicIcon = voiceActive ? Mic : MicOff;
  const SoundIcon = spokenReplies ? Volume2 : VolumeX;
  const ThemeIcon = themeLabel === 'Dark mode' ? Moon : Sun;
  const push = micMode === 'push';
  const micLabel = !micAvailable ? t('Microphone unavailable', '麦克风不可用')
    : push ? (voiceActive ? t('Disable push-to-talk', '关闭按住说话') : t('Enable push-to-talk', '启用按住说话'))
    : voiceActive ? t('Turn mic off', '关闭麦克风') : t('Turn mic on', '打开麦克风');
  const micState = !micAvailable ? t('Mic unavailable', '麦克风不可用') : micReady ? (push ? t('Push-to-talk', '按住说话') : t('Mic on', '麦克风已打开'))
    : voiceActive ? t('Connecting', '正在连接') : t('Mic off', '麦克风已关闭');
  const showStart = !adaptive && !practicing && !asking && replyState === 'idle';
  const showFallback = line?.speaker === 'Nathan' && line.textOnly;

  return (
    <section className="avatar-stage" aria-label={t('Conversation with Nathan', '与 Nathan 对话')}
      data-mode={mode === 'video' && !showVideoAvatar ? 'rive' : mode} style={showVideoAvatar ? videoStage : undefined}>
      {avatar}
      <span className="visually-hidden" aria-live="polite" aria-atomic="true">{announcement}</span>
      <div className="stage-top">
        <div className="participant">
          <strong>Nathan</strong>
          <span className="stage-status" role="status" data-state={status}><i aria-hidden="true" />{statusLabel}</span>
        </div>
        {context}
      </div>

      <div className="stage-bottom" data-keyboard-open={keyboardOpen}>
        <div className="stage-notice">
          {voiceError && <p role="alert">{voiceError}</p>}
          {videoNotice && <p aria-live="polite">{videoNotice}</p>}
          {feedback && <p role={feedback.error ? 'alert' : undefined} aria-live={feedback.error ? undefined : 'polite'}>{feedback.message}</p>}
          {feedback?.retry && <button type="button" className="button" disabled={busy} onClick={onRetry}>
            {t('Retry reply', '重试回复')}
          </button>}
          {needsPlay && <button type="button" className="button" onClick={onPlay}>{t('Play video', '播放视频')}</button>}
        </div>

        {(captions || showFallback) && <SpeechCaptions key={replyState === 'speaking' ? 'playing' : 'quiet'}
          active={captions && replyState === 'speaking'} readCaption={readCaption} onSpokenCaption={onSpokenCaption}
          transcript={captions ? transcript : ''} line={line} onTranscript={onTranscript} adaptive={adaptive} language={language}
          preferences={captionPreferences} />}
        {keyboardOpen && canRespond && <Composer {...composer} asking={asking} busy={busy} language={language} onClose={closeKeyboard} />}

        {practiceActions}
        {push && voiceActive && <PushToTalkButton enabled={pushReady && canRespond} held={speechActive}
          onStart={onPushStart} onRelease={onPushRelease} />}
        <div className="stage-controls">
          <div className="call-controls" role="group" aria-label={t('Conversation controls', '对话控制')}>
            <IconButton label={micLabel} className="mic-control" aria-pressed={voiceActive} disabled={!micAvailable}
              data-detecting={speechActive} onClick={onMic}>
              <MicIcon size={19} aria-hidden="true" />
              <span className="dock-label" aria-hidden="true">{micState}</span>
            </IconButton>
            <IconButton label={t('Spoken replies', '语音回复')} aria-pressed={spokenReplies}
              tooltip={spokenReplies ? t('Mute Nathan', '将 Nathan 静音') : t('Unmute Nathan', '取消 Nathan 静音')} onClick={onSound}>
              <SoundIcon size={19} aria-hidden="true" />
            </IconButton>
            <IconButton label={t('Captions', '字幕')} aria-pressed={captions} onClick={onCaptions}>
              <Captions size={19} aria-hidden="true" />
            </IconButton>
            <IconButton ref={keyboardControl} label={t('Type a response', '输入回答')} className="typing-control"
              disabled={!canRespond}
              aria-expanded={keyboardOpen} aria-controls={keyboardOpen ? 'stage-composer' : undefined}
              onClick={() => onKeyboard(!keyboardOpen)}>
              <Keyboard size={19} aria-hidden="true" />
              <span className="dock-label" aria-hidden="true">{t('Type', '输入')}</span>
            </IconButton>
            <details ref={settings} className="call-settings" onKeyDown={event => {
              if (event.key === 'Escape' && settings.current.open) {
                event.stopPropagation();
                closeSettings();
              }
            }}>
              <summary className="button icon-button" aria-label={t('Call settings', '通话设置')} data-tooltip={t('Call settings', '通话设置')}
                onClick={() => { if (!settings.current.open) void onLoadProfiles(); }}>
                <Settings2 size={19} aria-hidden="true" />
              </summary>
              <div className="settings-menu">
                {onCallSetup && <button className="settings-option" type="button" aria-haspopup="dialog" disabled={busy}
                  onClick={() => { closeSettings(); onCallSetup(); }}>
                  {t('Call setup', '通话测试')}
                </button>}
                <button className="settings-option" type="button" aria-haspopup="dialog" disabled={busy}
                  onClick={() => { closeSettings(); onCallPresets(); }}>
                  {t('Call presets', '通话预设')}
                </button>
                <button className="settings-option" type="button" aria-haspopup="dialog"
                  onClick={() => { closeSettings(); onCaptionPreferences(); }}>
                  {t('Caption preferences', '字幕偏好')}
                </button>
                <label className="settings-field">
                  <span>{t('Microphone mode', '麦克风模式')}</span>
                  <select value={micMode} onChange={event => onMicMode(event.target.value)}>
                    <option value="hands-free">{t('Hands-free', '免按键')}</option>
                    <option value="push">{t('Push-to-talk', '按住说话')}</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>{t('Interface language', '界面语言')}</span>
                  <select value={uiLanguage} onChange={event => setUiLanguage(event.target.value)}>
                    <option value="en" lang="en">English</option>
                    <option value="zh" lang="zh-Hans">简体中文</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>{t('Conversation language', '对话语言')}</span>
                  <select value={language} disabled={busy} onChange={event => onLanguage(event.target.value)}>
                    <option value="en" lang="en">English</option>
                    <option value="zh" lang="zh-Hans">普通话（简体中文）</option>
                  </select>
                </label>
                <hr />
                <p className="settings-title">{t('Avatar', '虚拟形象')}</p>
                <button className="settings-option" type="button" aria-pressed={mode === 'rive'}
                  disabled={busy || mode === 'rive'} onClick={() => { closeSettings(); onAvatar(); }}>
                  {t('Animated', '卡通形象')} {mode === 'rive' && <Check size={16} aria-hidden="true" />}
                </button>
                <button className="settings-option" type="button" aria-pressed={mode === 'video'}
                  disabled={busy || mode === 'video'} onClick={() => { closeSettings(); onAvatar(); }}>
                  {mode === 'connecting' ? t('Cancel video', '取消视频连接') : t('Photorealistic', '真人形象')}
                  {mode === 'video' && <Check size={16} aria-hidden="true" />}
                </button>
                {profiles.length > 0 && <label className="settings-field">
                  <span>{t('Video avatar', '视频形象')}</span>
                  <select value={profileId} disabled={busy} onChange={event => onProfile(event.target.value)}>
                    {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                  </select>
                </label>}
                <hr />
                <button className="settings-option" type="button" onClick={() => { closeSettings(); onTheme(); }}>
                  {themeLabel === 'Dark mode' ? t('Dark mode', '深色模式') : t('Light mode', '浅色模式')}
                  <ThemeIcon size={16} aria-hidden="true" />
                </button>
                <button className="settings-option" type="button" onClick={() => { closeSettings(); onClear(); }}>
                  {t('Clear chat', '清除对话')}
                </button>
              </div>
            </details>
            <div className="call-actions">
              {replyState !== 'idle' ? (
                <IconButton label={replyState === 'speaking' ? t('Stop reply', '停止播放回复') : t('Cancel reply', '取消回复')} onClick={onStop}>
                  <Square size={16} aria-hidden="true" />
                </IconButton>
              ) : practicing ? <IconButton label={adaptive ? t('End conversation', '结束对话') : t('End practice', '结束练习')}
                className="end-control" disabled={busy} onClick={onEnd}>
                  <PhoneOff size={19} aria-hidden="true" />
                </IconButton>
                : null}
            </div>
          </div>
          {showStart && <button className="button start-control" type="button" disabled={busy} onClick={onStart}>
            <Play size={16} aria-hidden="true" />{t('Start practice', '开始练习')}
          </button>}
          {showStart && onResume && <button className="button" type="button" disabled={busy} onClick={onResume}>
            {['complete', 'ended'].includes(resumePhase) ? t('View last round', '查看上一轮练习') : t('Resume practice', '继续练习')}
          </button>}
        </div>
      </div>
    </section>
  );
}
