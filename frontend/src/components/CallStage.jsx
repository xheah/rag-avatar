import { useEffect, useRef, useState } from 'react';
import {
  Captions, Check, Keyboard, Mic, MicOff, Moon, PhoneOff, Play, Send, Settings2, Square, Sun, Volume2, VolumeX, X,
} from 'lucide-react';

export function IconButton({ label, tooltip = label, children, className = '', ...props }) {
  return <button type="button" className={`button icon-button ${className}`} aria-label={label}
    data-tooltip={tooltip} {...props}>{children}</button>;
}

function SpeechCaptions({ active, readCaption, onSpokenCaption, transcript, line, onTranscript, adaptive, language }) {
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
    <div className="speech-caption" data-speaker={speaker} data-readable={readable}>
      <div className="caption-heading">
        <span className="caption-speaker">{speaker}</span>
        {longReply && <button className="caption-transcript" type="button" aria-haspopup="dialog"
          onClick={onTranscript}>Read in transcript</button>}
      </div>
      <p lang={line?.language ?? language} aria-label={transcript ? 'Live transcript' : speaker === 'You' ? 'Your speech captions' : 'Nathan’s speech captions'}
        className={readable ? 'caption-copy caption-copy--readable' : 'caption-copy'}
        tabIndex={readable && text.length > 100 ? 0 : undefined}>{text}</p>
    </div>
  );
}

function Composer({ composerInput, inputValue, onInput, onSubmit, onClose, asking, busy, language, maxLength = 4000 }) {
  useEffect(() => { composerInput.current?.focus({ preventScroll: true }); }, [composerInput]);
  return (
    <form id="stage-composer" className="stage-composer" onSubmit={onSubmit}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <div className="stage-composer__input" data-draft={inputValue}>
        <textarea rows={1} maxLength={maxLength} ref={composerInput} aria-label="Your response" lang={language}
          placeholder={language === 'zh' ? (asking ? '向 Nathan 提问…' : '输入你的回答…')
            : (asking ? 'Ask Nathan a question…' : 'Type a response…')} value={inputValue}
          onChange={event => onInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) onSubmit(event);
          }} />
      </div>
      <button type="submit" aria-label="Send response" title="Send response" className="button icon-button button--primary"
        disabled={!inputValue.trim() || busy}><Send size={16} aria-hidden="true" /></button>
      <IconButton label="Close keyboard input" onClick={onClose}><X size={18} aria-hidden="true" /></IconButton>
    </form>
  );
}

export function CallStage({
  avatar, mode, showVideoAvatar, videoStage, status, statusLabel, voiceActive, micReady, micAvailable, speechActive, voiceError, onMic,
  spokenReplies, onSound, captions, onCaptions, readCaption, onSpokenCaption, transcript, line, onAvatar, videoNotice,
  needsPlay, onPlay, busy, replyState, onStop, practicing, asking, onStart, onEnd, onResume, resumePhase,
  adaptive = false, canRespond = true,
  keyboardOpen, keyboardControl, onKeyboard, composer, context, practiceActions, themeLabel, onTheme, onClear,
  language, onLanguage, profiles, profileId, onProfile, onLoadProfiles, feedback, onRetry,
  onTranscript, announcement,
}) {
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
  const micLabel = !micAvailable ? 'Microphone unavailable' : voiceActive ? 'Turn mic off' : 'Turn mic on';
  const micState = !micAvailable ? 'Mic unavailable' : micReady ? 'Mic on' : voiceActive ? 'Connecting' : 'Mic off';
  const showStart = !adaptive && !practicing && !asking && replyState === 'idle';
  const showFallback = line?.speaker === 'Nathan' && line.textOnly;

  return (
    <section className="avatar-stage" aria-label="Conversation with Nathan"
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
            Retry reply
          </button>}
          {needsPlay && <button type="button" className="button" onClick={onPlay}>Play video</button>}
        </div>

        {(captions || showFallback) && <SpeechCaptions key={replyState === 'speaking' ? 'playing' : 'quiet'}
          active={captions && replyState === 'speaking'} readCaption={readCaption} onSpokenCaption={onSpokenCaption}
          transcript={captions ? transcript : ''} line={line} onTranscript={onTranscript} adaptive={adaptive} language={language} />}
        {keyboardOpen && canRespond && <Composer {...composer} asking={asking} busy={busy} language={language} onClose={closeKeyboard} />}

        {practiceActions}
        <div className="stage-controls">
          <div className="call-controls" role="group" aria-label="Conversation controls">
            <IconButton label={micLabel} className="mic-control" aria-pressed={voiceActive} disabled={!micAvailable}
              data-detecting={speechActive} onClick={onMic}>
              <MicIcon size={19} aria-hidden="true" />
              <span className="dock-label" aria-hidden="true">{micState}</span>
            </IconButton>
            <IconButton label="Spoken replies" aria-pressed={spokenReplies}
              tooltip={spokenReplies ? 'Mute Nathan' : 'Unmute Nathan'} onClick={onSound}>
              <SoundIcon size={19} aria-hidden="true" />
            </IconButton>
            <IconButton label="Captions" aria-pressed={captions} onClick={onCaptions}>
              <Captions size={19} aria-hidden="true" />
            </IconButton>
            <IconButton ref={keyboardControl} label="Type a response" className="typing-control"
              disabled={!canRespond}
              aria-expanded={keyboardOpen} aria-controls={keyboardOpen ? 'stage-composer' : undefined}
              onClick={() => onKeyboard(!keyboardOpen)}>
              <Keyboard size={19} aria-hidden="true" />
              <span className="dock-label" aria-hidden="true">Type</span>
            </IconButton>
            <details ref={settings} className="call-settings" onKeyDown={event => {
              if (event.key === 'Escape' && settings.current.open) {
                event.stopPropagation();
                closeSettings();
              }
            }}>
              <summary className="button icon-button" aria-label="Call settings" data-tooltip="Call settings"
                onClick={() => { if (!settings.current.open) void onLoadProfiles(); }}>
                <Settings2 size={19} aria-hidden="true" />
              </summary>
              <div className="settings-menu">
                <label className="settings-field">
                  <span lang={language}>{language === 'zh' ? '对话语言' : 'Conversation language'}</span>
                  <select value={language} disabled={busy} onChange={event => onLanguage(event.target.value)}>
                    <option value="en" lang="en">English</option>
                    <option value="zh" lang="zh-Hans">普通话（简体中文）</option>
                  </select>
                </label>
                <hr />
                <p className="settings-title">Avatar</p>
                <button className="settings-option" type="button" aria-pressed={mode === 'rive'}
                  disabled={busy || mode === 'rive'} onClick={() => { closeSettings(); onAvatar(); }}>
                  Animated {mode === 'rive' && <Check size={16} aria-hidden="true" />}
                </button>
                <button className="settings-option" type="button" aria-pressed={mode === 'video'}
                  disabled={busy || mode === 'video'} onClick={() => { closeSettings(); onAvatar(); }}>
                  {mode === 'connecting' ? 'Cancel video' : 'Photorealistic'}
                  {mode === 'video' && <Check size={16} aria-hidden="true" />}
                </button>
                {profiles.length > 0 && <label className="settings-field">
                  <span lang={language}>{language === 'zh' ? '视频形象' : 'Video avatar'}</span>
                  <select value={profileId} disabled={busy} onChange={event => onProfile(event.target.value)}>
                    {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                  </select>
                </label>}
                <hr />
                <button className="settings-option" type="button" onClick={() => { closeSettings(); onTheme(); }}>
                  {themeLabel}<ThemeIcon size={16} aria-hidden="true" />
                </button>
                <button className="settings-option" type="button" onClick={() => { closeSettings(); onClear(); }}>
                  Clear chat
                </button>
              </div>
            </details>
            <div className="call-actions">
              {replyState !== 'idle' ? (
                <IconButton label={replyState === 'speaking' ? 'Stop reply' : 'Cancel reply'} onClick={onStop}>
                  <Square size={16} aria-hidden="true" />
                </IconButton>
              ) : practicing ? <IconButton label={adaptive ? 'End conversation' : 'End practice'} className="end-control" disabled={busy} onClick={onEnd}>
                  <PhoneOff size={19} aria-hidden="true" />
                </IconButton>
                : null}
            </div>
          </div>
          {showStart && <button className="button start-control" type="button" disabled={busy} onClick={onStart}>
            <Play size={16} aria-hidden="true" />{language === 'zh' ? '开始练习' : 'Start practice'}
          </button>}
          {showStart && onResume && <button className="button" type="button" disabled={busy} onClick={onResume}>
            {['complete', 'ended'].includes(resumePhase) ? 'View last round' : 'Resume practice'}
          </button>}
        </div>
      </div>
    </section>
  );
}
