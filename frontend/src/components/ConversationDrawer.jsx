import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, X } from 'lucide-react';
import { IconButton } from './CallStage';
import { TutorMessage } from './TutorMessage';
import { AdaptiveBrief, AdaptiveReview, AdaptiveSetup } from './AdaptiveRoleplay';

const titles = {
  transcript: 'Transcript',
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
  const improved = comparison.criteria.filter(item => item.improved);
  const unresolved = comparison.criteria.filter(item => item.unresolved);
  return (
    <DrawerDisclosure title="Compare attempts">
      <p>{comparison.previous_score}% → {comparison.current_score}% ({signed(comparison.score_change)} points)</p>
      <ul>{comparison.criteria.map(item => (
        <li key={item.id}>{item.label} · {item.previous.level} → {item.current.level} ({signed(item.delta)})</li>
      ))}</ul>
      <section>
        <h3>Evidence of improvement</h3>
        {improved.length ? <ul>{improved.map(item => (
          <li key={item.id}>
            <strong>{item.label}</strong>
            <p>Previous{item.previous.evidence ? ` “${item.previous.evidence}”` : ' · No evidence credited'}. {item.previous.reason}</p>
            <p>Current “{item.current.evidence}”. {item.current.reason}</p>
          </li>
        ))}</ul> : <p>No improvement could be confirmed from the two responses.</p>}
      </section>
      {!!unresolved.length && <section>
        <h3>Still needs work</h3>
        <ul>{unresolved.map(item => (
          <li key={item.id}>{item.label} · {item.current.reason}</li>
        ))}</ul>
      </section>}
      <section><h3>Next action</h3><p>{comparison.next_action}</p></section>
    </DrawerDisclosure>
  );
}

function AssessmentDetails({ message, previousAttempts = [] }) {
  const feedback = message.assessment;
  const { score, strength, primary_weakness: weakness, retry_instruction: instruction } = feedback;
  if (feedback.coaching_condition === 'ordinary') return (
    <div className="assessment">
      {score == null ? <p>Overall score unavailable for this attempt.</p> : <p className="assessment-score">{score}%</p>}
      {score != null && strength && <section><h3>What worked</h3><p>{strength}</p></section>}
      {message.transcript && <DrawerDisclosure title="Your response"><p>{message.transcript}</p></DrawerDisclosure>}
      {!!previousAttempts.length && <DrawerDisclosure title="Previous attempts">
        {previousAttempts.map(attempt => <AttemptDisclosure key={attempt.key} message={attempt} />)}
      </DrawerDisclosure>}
    </div>
  );
  return (
    <div className="assessment">
      {score == null ? <p>Overall score unavailable for this attempt.</p> : <p className="assessment-score">{score}%</p>}
      {feedback.insufficient_evidence && <p>There was insufficient evidence to assess this response.</p>}
      {strength && <section><h3>What worked</h3><p>{strength}</p></section>}
      {weakness && <section><h3>Focus · {feedback.labels[feedback.focus_skill]}</h3><p>{weakness}</p></section>}
      {feedback.coaching_text && <section><h3>Coaching</h3><p>{feedback.coaching_text}</p></section>}
      {instruction && !feedback.coaching_text && <section><h3>What to try next</h3><p>{instruction}</p></section>}
      {!!feedback.critical_errors?.length && <section className="assessment-errors">
        <h3>Critical errors</h3>
        <ul>{feedback.critical_errors.map((item, index) => (
          <li key={index}>“{item.evidence}” · {item.reason}</li>
        ))}</ul>
      </section>}
      <div className="drawer-disclosures">
        {feedback.comparison && <Comparison comparison={feedback.comparison} />}
        {feedback.assessment_verified !== false && !!feedback.criteria?.length && <DrawerDisclosure title="Competency breakdown">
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
        {!!feedback.rubric?.length && <DrawerDisclosure title="Scenario requirements">
          <ol>{feedback.rubric.map(point => <li key={point}>{point}</li>)}</ol>
        </DrawerDisclosure>}
        {!!feedback.sources?.length && <DrawerDisclosure title="Playbook guidance">
          {feedback.sources.map(source => <section key={source.id}><h3>{source.title}</h3><p>{source.excerpt}</p></section>)}
        </DrawerDisclosure>}
        {message.transcript && <DrawerDisclosure title="Your response"><p>{message.transcript}</p></DrawerDisclosure>}
        {!!previousAttempts.length && <DrawerDisclosure title="Previous attempts">
          {previousAttempts.map(attempt => <AttemptDisclosure key={attempt.key} message={attempt} />)}
        </DrawerDisclosure>}
      </div>
    </div>
  );
}

function AttemptDisclosure({ message }) {
  return (
    <DrawerDisclosure title={`Scenario ${message.assessmentNumber} · Attempt ${message.attemptNumber}`}
      score={message.assessment.score}>
      <AssessmentDetails message={message} />
    </DrawerDisclosure>
  );
}

export function ConversationDrawer({
  view: requestedView, onClose, messages, chatLog, onScroll, quiz, busy, onSkip, assessed, assessments, reviewed, onHistory, onTranscript, onConfirmClear,
  adaptiveSetup, adaptiveConversation, onAdaptiveEvidence, transcriptTurn, adaptiveTranscript = false, language = 'en',
}) {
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
  const zh = language === 'zh';
  const title = (zh ? mandarinTitles : titles)[view];

  return (
    <dialog className="conversation-drawer" data-view={view} data-closing={closing || undefined} ref={dialog} role={view === 'clear' ? 'alertdialog' : undefined} aria-labelledby="drawer-title"
      aria-describedby={view === 'clear' ? 'clear-chat-summary' : undefined}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="drawer-frame" inert={closing}>
        <header className="drawer-header">
          <h2 id="drawer-title">{title}</h2>
          <IconButton ref={closeButton} label={zh ? `关闭${title}` : `Close ${title.toLowerCase()}`} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </IconButton>
        </header>
        {view === 'transcript' ? (
          <>
            {!adaptiveTranscript && !!reviewed.length && <div className="transcript-tools">
              <button className="button" type="button" onClick={onHistory}>{zh ? '练习历史' : 'Practice history'}</button>
            </div>}
          <div role="log" aria-label="Chat messages" className="chat-log" ref={chatLog} tabIndex={0} onScroll={onScroll}>
            {messages.map(message => <TutorMessage key={message.key} message={message} />)}
            {!messages.some(message => message.content) && <p className="drawer-empty">
              {zh ? '对话开始后，记录会显示在这里。' : 'The transcript will appear here as you talk.'}
            </p>}
          </div>
          </>
        ) : (
          <div className="drawer-content">
            {view === 'adaptiveSetup' && adaptiveSetup && <AdaptiveSetup {...adaptiveSetup} />}
            {view === 'adaptiveBrief' && adaptiveConversation && <AdaptiveBrief scenario={adaptiveConversation.scenario} language={language} />}
            {view === 'adaptiveReview' && adaptiveConversation && <AdaptiveReview
              conversation={adaptiveConversation} onEvidence={onAdaptiveEvidence} language={language} />}
            {view === 'clear' && <>
              <p id="clear-chat-summary">This deletes this session’s transcript, saved practice attempts and role-plays. You’ll return to the ready screen.</p>
              <div className="drawer-actions">
                <button type="button" className="button" ref={cancelButton} onClick={onClose}>Cancel</button>
                <button type="button" className="button destructive-button" disabled={busy} onClick={onConfirmClear}>Delete history</button>
              </div>
            </>}
            {view === 'scenario' && quiz?.scenario && (
              <>
                <p className="drawer-meta">Scenario {quiz.number} of {quiz.total}</p>
                <p>{quiz.scenario}</p>
                {quiz.phase === 'question' && <button className="button" type="button" disabled={busy} onClick={onSkip}>Skip scenario</button>}
              </>
            )}
            {view === 'feedback' && assessed && <>
              <p className="drawer-meta">Scenario {assessed.assessmentNumber} · Attempt {assessed.attemptNumber}</p>
              <AssessmentDetails message={assessed} previousAttempts={assessments.slice(0, -1)
                .filter(attempt => attempt.assessmentNumber === assessed.assessmentNumber).reverse()} />
            </>}
            {view === 'history' && <>
              <button type="button" className="button button--quiet drawer-back" onClick={onTranscript}>
                <ArrowLeft size={16} aria-hidden="true" />Back to transcript
              </button>
              <ol className="summary-results">{reviewed.slice().reverse().map(message => (
                <li key={message.key}><AttemptDisclosure message={message} /></li>
              ))}</ol>
            </>}
            {view === 'summary' && (
              <>
                <p className="drawer-meta">{quiz?.phase === 'complete' ? 'Practice complete' : 'Practice ended'}</p>
                {quiz?.completed_count != null && <p>{quiz.completed_count} completed · {quiz.skipped_count} skipped ·{' '}
                  {quiz.total - quiz.completed_count - quiz.skipped_count} unfinished</p>}
                <p>{assessments.length ? `${assessments.length} ${assessments.length === 1 ? 'response' : 'responses'} assessed`
                  : 'No responses were assessed in this round.'}</p>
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
