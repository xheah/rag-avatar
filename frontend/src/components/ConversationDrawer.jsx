import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './CallStage';
import { TutorMessage } from './TutorMessage';

const titles = {
  transcript: 'Transcript',
  scenario: 'Current scenario',
  feedback: 'Assessment feedback',
  summary: 'Practice summary',
};

function AssessmentDetails({ message }) {
  const { score, strength, next_step: nextStep, rubric } = message.assessment;
  const criteria = message.explanation?.criteria;
  return (
    <div className="assessment">
      <p className="assessment-score">{score}%</p>
      {strength && <section><h3>What worked</h3><p>{strength}</p></section>}
      {nextStep && <section><h3>What to try next</h3><p>{nextStep}</p></section>}
      {!!criteria?.length && (
        <section><h3>Rubric criteria</h3>
          <ul>{criteria.map((criterion, index) =>
            <li key={index}>{criterion.met ? 'Met' : 'Missed'} · {criterion.text}</li>)}</ul>
        </section>
      )}
      {!criteria?.length && !!rubric?.length && (
        <details>
          <summary>Rubric criteria</summary>
          <ol>{rubric.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
        </details>
      )}
    </div>
  );
}

export function ConversationDrawer({
  view, onClose, messages, chatLog, onScroll, quiz, busy, onSkip, assessed, assessments,
}) {
  const dialog = useRef(null);
  const closeButton = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    if (!view || !node) return;
    const opener = document.activeElement;
    node.showModal();
    closeButton.current?.focus();
    return () => {
      if (node.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [view]);
  if (!view) return null;

  return (
    <dialog className="conversation-drawer" data-view={view} ref={dialog} aria-labelledby="drawer-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="drawer-frame">
        <header className="drawer-header">
          <h2 id="drawer-title">{titles[view]}</h2>
          <IconButton ref={closeButton} label={`Close ${titles[view].toLowerCase()}`} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </IconButton>
        </header>
        {view === 'transcript' ? (
          <div role="log" aria-label="Chat messages" className="chat-log" ref={chatLog} tabIndex={0} onScroll={onScroll}>
            {messages.map(message => <TutorMessage key={message.key} message={message} />)}
            {!messages.some(message => message.content) && <p className="drawer-empty">The transcript will appear here as you talk.</p>}
          </div>
        ) : (
          <div className="drawer-content">
            {view === 'scenario' && quiz?.scenario && (
              <>
                <p className="drawer-meta">Scenario {quiz.number} of {quiz.total}</p>
                <p>{quiz.scenario}</p>
                <button className="button" type="button" disabled={busy} onClick={onSkip}>Skip scenario</button>
              </>
            )}
            {view === 'feedback' && assessed && <AssessmentDetails message={assessed} />}
            {view === 'summary' && (
              <>
                <p className="drawer-meta">{quiz.phase === 'complete' ? 'Practice complete' : 'Practice ended'}</p>
                <p>{assessments.length ? `${assessments.length} ${assessments.length === 1 ? 'response' : 'responses'} assessed`
                  : 'No responses were assessed in this round.'}</p>
                {assessments.length > 0 && <ol className="summary-results">{assessments.map(message => (
                  <li key={message.key}>
                    <details>
                      <summary>Scenario {message.assessmentNumber} <strong>{message.assessment.score}%</strong></summary>
                      <AssessmentDetails message={message} />
                    </details>
                  </li>
                ))}</ol>}
              </>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
