import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, X } from 'lucide-react';
import { IconButton } from './CallStage';
import { TranscriptPane } from './TranscriptPane';
import { CallPresets } from './CallPresets';
import { CaptionPreferences } from './CaptionPreferences';
import { AdaptiveBrief, AdaptiveReview, AdaptiveSetup } from './AdaptiveRoleplay';
import { useUiLanguage } from '../uiLanguage.jsx';

const titles = {
  transcript: 'Transcript',
  callPresets: 'Call presets',
  captionPreferences: 'Caption preferences',
  clear: 'Clear chat history',
  history: 'Practice history',
  scenario: 'Current scenario',
  feedback: 'Assessment feedback',
  summary: 'Practice summary',
  adaptiveSetup: 'Adaptive Role-play',
  adaptiveBrief: 'Scenario briefing',
  adaptiveReview: 'Role-play coaching',
};
const mandarinTitles = {
  transcript: '对话记录', clear: '清除聊天记录', history: '练习历史', scenario: '当前场景',
  callPresets: '通话预设',
  captionPreferences: '字幕偏好',
  feedback: '评估反馈', summary: '练习总结', adaptiveSetup: '角色扮演', adaptiveBrief: '场景说明', adaptiveReview: '角色扮演反馈',
};

const signed = value => value > 0 ? `+${value}` : String(value);

function DrawerDisclosure({ title, score, children }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();

  return (
    <div className="drawer-disclosure">
      <button type="button" className="drawer-disclosure__toggle" id={`${id}-heading`}
        aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(open => !open)}>
        <span>{title}</span>
        {score != null && <strong className="drawer-disclosure__score">{score}%</strong>}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <div className="drawer-disclosure__panel" id={id} role="region" aria-labelledby={`${id}-heading`} inert={!expanded}>
        <div className="drawer-disclosure__clip">
          <div className="drawer-disclosure__body">{children}</div>
        </div>
      </div>
    </div>
  );
}

function Comparison({ comparison }) {
  const { t } = useUiLanguage();
  const improved = comparison.criteria.filter(item => item.improved);
  const unresolved = comparison.criteria.filter(item => item.unresolved);
  return (
    <DrawerDisclosure title={t('Compare attempts', '比较尝试')}>
      <p>{comparison.previous_score}% → {comparison.current_score}% ({signed(comparison.score_change)} {t('points', '分')})</p>
      <ul>{comparison.criteria.map(item => (
        <li key={item.id}>{item.label} · {item.previous.level} → {item.current.level} ({signed(item.delta)})</li>
      ))}</ul>
      <section>
        <h3>{t('Evidence of improvement', '进步的依据')}</h3>
        {improved.length ? <ul>{improved.map(item => (
          <li key={item.id}>
            <strong>{item.label}</strong>
            <p>{t('Previous', '上一次')}{item.previous.evidence ? ` “${item.previous.evidence}”` : t(' · No evidence credited', ' · 无可采纳的依据')}. {item.previous.reason}</p>
            <p>{t('Current', '本次')} “{item.current.evidence}”. {item.current.reason}</p>
          </li>
        ))}</ul> : <p>{t('No improvement could be confirmed from the two responses.', '从两次回答中未能确认有进步。')}</p>}
      </section>
      {!!unresolved.length && <section>
        <h3>{t('Still needs work', '仍需改进')}</h3>
        <ul>{unresolved.map(item => (
          <li key={item.id}>{item.label} · {item.current.reason}</li>
        ))}</ul>
      </section>}
      <section><h3>{t('Next action', '下一步行动')}</h3><p>{comparison.next_action}</p></section>
    </DrawerDisclosure>
  );
}

function AssessmentDetails({ message, previousAttempts = [] }) {
  const { t } = useUiLanguage();
  const feedback = message.assessment;
  const { score, strength, primary_weakness: weakness, retry_instruction: instruction } = feedback;
  if (feedback.coaching_condition === 'ordinary') return (
    <div className="assessment">
      {score == null ? <p>{t('Overall score unavailable for this attempt.', '本次尝试暂无总分。')}</p> : <p className="assessment-score">{score}%</p>}
      {score != null && strength && <section><h3>{t('What worked', '做得好的地方')}</h3><p>{strength}</p></section>}
      {message.transcript && <DrawerDisclosure title={t('Your response', '你的回答')}><p>{message.transcript}</p></DrawerDisclosure>}
      {!!previousAttempts.length && <DrawerDisclosure title={t('Previous attempts', '以往尝试')}>
        {previousAttempts.map(attempt => <AttemptDisclosure key={attempt.key} message={attempt} />)}
      </DrawerDisclosure>}
    </div>
  );
  return (
    <div className="assessment">
      {score == null ? <p>{t('Overall score unavailable for this attempt.', '本次尝试暂无总分。')}</p> : <p className="assessment-score">{score}%</p>}
      {feedback.insufficient_evidence && <p>{t('There was insufficient evidence to assess this response.', '此回答没有足够的依据供评估。')}</p>}
      {strength && <section><h3>{t('What worked', '做得好的地方')}</h3><p>{strength}</p></section>}
      {weakness && <section><h3>{t('Focus', '改进重点')} · {feedback.labels[feedback.focus_skill]}</h3><p>{weakness}</p></section>}
      {feedback.coaching_text && <section><h3>{t('Coaching', '指导反馈')}</h3><p>{feedback.coaching_text}</p></section>}
      {instruction && !feedback.coaching_text && <section><h3>{t('What to try next', '下次可以尝试')}</h3><p>{instruction}</p></section>}
      {!!feedback.critical_errors?.length && <section className="assessment-errors">
        <h3>{t('Critical errors', '严重错误')}</h3>
        <ul>{feedback.critical_errors.map((item, index) => (
          <li key={index}>“{item.evidence}” · {item.reason}</li>
        ))}</ul>
      </section>}
      <div className="drawer-disclosures">
        {feedback.comparison && <Comparison comparison={feedback.comparison} />}
        {feedback.assessment_verified !== false && !!feedback.criteria?.length && <DrawerDisclosure title={t('Competency breakdown', '能力评分明细')}>
          <ul className="assessment-criteria">
            {feedback.criteria.map(item => <li key={item.id}>
              <div className="assessment-criteria__heading">
                <strong>{feedback.labels[item.id]}</strong>
                <span>{item.level}/{item.max_level}</span>
              </div>
              {item.evidence && <blockquote>{item.evidence}</blockquote>}
              <p>{item.reason}</p>
            </li>)}
          </ul>
        </DrawerDisclosure>}
        {!!feedback.rubric?.length && <DrawerDisclosure title={t('Scenario requirements', '场景要求')}>
          <ol>{feedback.rubric.map(point => <li key={point}>{point}</li>)}</ol>
        </DrawerDisclosure>}
        {!!feedback.sources?.length && <DrawerDisclosure title={t('Playbook guidance', '销售手册指南')}>
          {feedback.sources.map(source => <section key={source.id}><h3>{source.title}</h3><p>{source.excerpt}</p></section>)}
        </DrawerDisclosure>}
        {message.transcript && <DrawerDisclosure title={t('Your response', '你的回答')}><p>{message.transcript}</p></DrawerDisclosure>}
        {!!previousAttempts.length && <DrawerDisclosure title={t('Previous attempts', '以往尝试')}>
          {previousAttempts.map(attempt => <AttemptDisclosure key={attempt.key} message={attempt} />)}
        </DrawerDisclosure>}
      </div>
    </div>
  );
}

function AttemptDisclosure({ message }) {
  const { t } = useUiLanguage();
  return (
    <DrawerDisclosure title={t(`Scenario ${message.assessmentNumber} · Attempt ${message.attemptNumber}`,
      `场景 ${message.assessmentNumber} · 第 ${message.attemptNumber} 次尝试`)}
      score={message.assessment.score}>
      <AssessmentDetails message={message} />
    </DrawerDisclosure>
  );
}

export function ConversationDrawer({
  view: requestedView, onClose, messages, bookmarks, onToggleBookmark, chatLog, onScroll, quiz, busy, onSkip, assessed, assessments, reviewed, onHistory, onTranscript, onConfirmClear,
  adaptiveSetup, adaptiveConversation, onAdaptiveEvidence, transcriptTurn, adaptiveTranscript = false, language = 'en', callPresets,
  captionPreferences,
}) {
  const { t } = useUiLanguage();
  const dialog = useRef(null);
  const closeButton = useRef(null);
  const cancelButton = useRef(null);
  const [view, setView] = useState(requestedView);
  if (requestedView && requestedView !== view) setView(requestedView);

  const visible = Boolean(view);
  const closing = visible && !requestedView;
  useEffect(() => {
    const node = dialog.current;
    if (!visible || !node) return;
    const opener = document.activeElement;
    node.showModal();
    return () => {
      if (node.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [visible]);

  useEffect(() => {
    if (requestedView) (requestedView === 'clear' ? cancelButton : closeButton).current?.focus();
  }, [requestedView]);

  useEffect(() => {
    if (requestedView !== 'transcript' || transcriptTurn == null) return;
    const target = document.getElementById(`adaptive-event-${transcriptTurn}`);
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [requestedView, transcriptTurn]);

  useEffect(() => {
    if (!closing) return;
    const animations = dialog.current?.getAnimations?.() ?? [];
    let current = true;
    // Keep the dialog modal until its exit transition finishes.
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setView(null);
    });
    return () => { current = false; };
  }, [closing]);

  if (!view) return null;
  const title = t(titles[view], mandarinTitles[view]);

  return (
    <dialog className="conversation-drawer" data-view={view} data-closing={closing || undefined} ref={dialog} role={view === 'clear' ? 'alertdialog' : undefined} aria-labelledby="drawer-title"
      aria-describedby={view === 'clear' ? 'clear-chat-summary' : undefined}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="drawer-frame" inert={closing}>
        <header className="drawer-header">
          <h2 id="drawer-title">{title}</h2>
          <IconButton ref={closeButton} label={t(`Close ${titles[view].toLowerCase()}`, `关闭${title}`)} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </IconButton>
        </header>
        {view === 'transcript' ? (
          <TranscriptPane key={transcriptTurn ?? 'transcript'} messages={messages} bookmarks={bookmarks} onToggleBookmark={onToggleBookmark}
            chatLog={chatLog} onScroll={onScroll} onHistory={!adaptiveTranscript && reviewed.length > 0 ? onHistory : null} />
        ) : (
          <div className="drawer-content">
            {view === 'callPresets' && <CallPresets {...callPresets} busy={busy} />}
            {view === 'captionPreferences' && <CaptionPreferences {...captionPreferences} />}
            {view === 'adaptiveSetup' && adaptiveSetup && <AdaptiveSetup {...adaptiveSetup} />}
            {view === 'adaptiveBrief' && adaptiveConversation && <AdaptiveBrief scenario={adaptiveConversation.scenario} language={language} />}
            {view === 'adaptiveReview' && adaptiveConversation && <AdaptiveReview
              conversation={adaptiveConversation} onEvidence={onAdaptiveEvidence} language={language} />}
            {view === 'clear' && <>
              <p id="clear-chat-summary">{t('This deletes this session’s transcript, bookmarks, saved practice attempts and role-plays. You’ll return to the ready screen.',
                '这将删除本次会话的对话记录、书签、已保存的练习和角色扮演记录。你将返回开始界面。')}</p>
              <div className="drawer-actions">
                <button type="button" className="button" ref={cancelButton} onClick={onClose}>{t('Cancel', '取消')}</button>
                <button type="button" className="button destructive-button" disabled={busy} onClick={onConfirmClear}>{t('Delete history', '删除记录')}</button>
              </div>
            </>}
            {view === 'scenario' && quiz?.scenario && (
              <>
                <p className="drawer-meta">{t(`Scenario ${quiz.number} of ${quiz.total}`, `第 ${quiz.number} 个场景，共 ${quiz.total} 个`)}</p>
                <p>{quiz.scenario}</p>
                {quiz.phase === 'question' && <button className="button" type="button" disabled={busy} onClick={onSkip}>{t('Skip scenario', '跳过场景')}</button>}
              </>
            )}
            {view === 'feedback' && assessed && <>
              <p className="drawer-meta">{t(`Scenario ${assessed.assessmentNumber} · Attempt ${assessed.attemptNumber}`,
                `场景 ${assessed.assessmentNumber} · 第 ${assessed.attemptNumber} 次尝试`)}</p>
              <AssessmentDetails message={assessed} previousAttempts={assessments.slice(0, -1)
                .filter(attempt => attempt.assessmentNumber === assessed.assessmentNumber).reverse()} />
            </>}
            {view === 'history' && <>
              <button type="button" className="button button--quiet drawer-back" onClick={onTranscript}>
                <ArrowLeft size={16} aria-hidden="true" />{t('Back to transcript', '返回对话记录')}
              </button>
              <ol className="summary-results">{reviewed.slice().reverse().map(message => (
                <li key={message.key}><AttemptDisclosure message={message} /></li>
              ))}</ol>
            </>}
            {view === 'summary' && (
              <>
                <p className="drawer-meta">{quiz?.phase === 'complete' ? t('Practice complete', '练习已完成') : t('Practice ended', '练习已结束')}</p>
                {quiz?.completed_count != null && <p>{t(`${quiz.completed_count} completed · ${quiz.skipped_count} skipped · ${quiz.total - quiz.completed_count - quiz.skipped_count} unfinished`,
                  `已完成 ${quiz.completed_count} 个 · 已跳过 ${quiz.skipped_count} 个 · 未完成 ${quiz.total - quiz.completed_count - quiz.skipped_count} 个`)}</p>}
                <p>{assessments.length ? t(`${assessments.length} ${assessments.length === 1 ? 'response' : 'responses'} assessed`, `已评估 ${assessments.length} 条回答`)
                  : t('No responses were assessed in this round.', '本轮没有评估任何回答。')}</p>
                {assessments.length > 0 && <ol className="summary-results">{assessments.map(message => (
                  <li key={message.key}><AttemptDisclosure message={message} /></li>
                ))}</ol>}
              </>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
