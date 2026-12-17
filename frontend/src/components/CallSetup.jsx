import { useEffect, useRef } from 'react';
import { Mic, Volume2, X } from 'lucide-react';
import { useUiLanguage } from '../uiLanguage.jsx';
import { useCallSetupMic } from '../hooks/useCallSetupMic';
import { IconButton } from './CallStage';
import './callSetup.css';

export default function CallSetup({ language, sessionId, playback, onClose }) {
  const { t } = useUiLanguage();
  const dialog = useRef(null);
  const closeButton = useRef(null);
  const mic = useCallSetupMic({ sessionId, language });
  const stopPlayback = playback.stop;
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node.showModal();
    closeButton.current?.focus();
    return () => {
      stopPlayback();
      if (node.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [stopPlayback]);

  const micIsActive = ['requesting', 'listening'].includes(mic.phase);
  const transcribing = ['connecting', 'listening'].includes(mic.speech.phase);
  const micStatus = {
    requesting: t('Waiting for microphone permission…', '正在等待麦克风权限…'),
    denied: t('Microphone permission was denied. Allow it in your browser and try again.', '麦克风权限被拒绝。请在浏览器中允许访问后重试。'),
    unavailable: t('The microphone is unavailable. Check that it is connected and try again.', '麦克风不可用。请检查连接后重试。'),
    expired: t('The microphone check ended automatically.', '麦克风测试已自动结束。'),
  }[mic.phase];
  const transcriptionStatus = {
    connecting: t('Connecting to transcription…', '正在连接语音转写…'),
    listening: t('Say the test phrase now.', '请说出测试句。'),
    done: t('Transcription received.', '已收到转写结果。'),
    partial: t('The check ended before transcription finalized.', '测试结束时，转写尚未完成。'),
    empty: t('No speech was transcribed. Try again and speak after the prompt.', '未转写出语音。请重试，并在看到提示后开口。'),
    unavailable: t('Couldn’t connect to transcription. Try again.', '无法连接语音转写服务。请重试。'),
  }[mic.speech.phase];
  const outputStatus = {
    loading: t('Preparing the voice sample…', '正在准备语音示例…'),
    playing: playback.videoFallback
      ? t('Video lip sync is unavailable. Playing with the animated avatar.', '视频口型同步不可用，正在使用动画形象播放。')
      : t('Playing the voice sample. Watch the avatar’s mouth.', '正在播放语音示例。请观察形象的口型。'),
    done: playback.videoFallback
      ? t('Voice sample finished with the animated avatar.', '语音示例已使用动画形象播放完毕。')
      : t('Voice sample finished.', '语音示例播放完毕。'),
    tone: t('Voice sample unavailable. Playing a speaker test tone.', '语音示例不可用。正在播放扬声器测试音。'),
    toneDone: t('Speaker test tone finished. The voice sample is unavailable.', '扬声器测试音已播放完毕。语音示例不可用。'),
    unavailable: t('Audio playback is unavailable. Check your browser’s audio settings.', '无法播放音频。请检查浏览器的音频设置。'),
  }[playback.phase];

  return (
    <dialog ref={dialog} className="call-setup-dialog" aria-labelledby="call-setup-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="drawer-frame">
        <header className="drawer-header">
          <h2 id="call-setup-title">{t('Call setup', '通话测试')}</h2>
          <IconButton ref={closeButton} label={t('Close call setup', '关闭通话测试')} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </IconButton>
        </header>
        <div className="drawer-content call-setup-content">
          <section className="call-setup-group" aria-labelledby="call-setup-mic-title">
            <h3 id="call-setup-mic-title"><Mic size={17} aria-hidden="true" />{t('Microphone', '麦克风')}</h3>
            {mic.phase === 'listening' && (mic.meterAvailable ? (
              <meter className="call-setup-meter" min={0} max={1} value={mic.level}
                aria-label={t('Microphone input level', '麦克风输入音量')} />
            ) : <p className="drawer-meta">{t('The input meter is unavailable in this browser.', '此浏览器无法显示输入音量。')}</p>)}
            <div className="drawer-actions">
              <button className="button" type="button" onClick={micIsActive ? () => mic.stop() : mic.start}>
                {micIsActive ? t('Stop microphone check', '停止麦克风测试') : t('Test microphone', '测试麦克风')}
              </button>
              {mic.phase === 'listening' && <button className="button" type="button"
                disabled={transcribing || playback.active} onClick={mic.checkTranscription}>
                {t('Test transcription', '测试语音转写')}
              </button>}
            </div>
            {micStatus && <p className="drawer-meta" role="status">{micStatus}</p>}
            {mic.speech.phase !== 'idle' && (
              <div className="call-setup-result">
                <p className="drawer-meta" role="status">{transcriptionStatus}</p>
                {transcribing && <blockquote lang={language}>{language === 'zh' ? '你好，我正在测试麦克风。' : 'Hello, I’m testing my microphone.'}</blockquote>}
                {mic.speech.text && <p className="call-setup-result__heard" lang={language}>{mic.speech.text}</p>}
              </div>
            )}
          </section>
          <section className="call-setup-group" aria-labelledby="call-setup-speaker-title">
            <h3 id="call-setup-speaker-title"><Volume2 size={17} aria-hidden="true" />{t('Speaker and avatar', '扬声器和形象')}</h3>
            <div className="drawer-actions">
              <button className="button" type="button" disabled={transcribing}
                onClick={playback.active ? stopPlayback : playback.play}>
                {playback.active ? t('Stop sample', '停止播放') : t('Play sample reply', '播放示例回复')}
              </button>
            </div>
            {outputStatus && <p className="drawer-meta" role="status">{outputStatus}</p>}
            {playback.text && <blockquote className="call-setup-result" lang={language}>{playback.text}</blockquote>}
          </section>
        </div>
      </div>
    </dialog>
  );
}
