import { useState } from 'react';
import { adaptiveTerminationLabel } from '../hooks/useAdaptiveRoleplay';

const difficultyLabels = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' };

export function AdaptiveBrief({ scenario }) {
  return (
    <>
      <p className="drawer-meta">{scenario.role} · {scenario.organization}</p>
      <p>{scenario.briefing}</p>
      <p><strong>Your objective</strong> {scenario.objective}</p>
    </>
  );
}

export function AdaptiveSetup({ scenarios, conversation, onStart, onContinue }) {
  const [scenarioId, setScenarioId] = useState(scenarios[0]?.id ?? '');
  const [difficulty, setDifficulty] = useState('intermediate');
  const selected = scenarios.find(scenario => scenario.id === scenarioId);
  return (
    <form className="adaptive-setup" onSubmit={event => {
      event.preventDefault();
      if (selected) onStart(selected, difficulty);
    }}>
      <p>Experimental · Practise a multi-turn conversation with Nathan as the buyer. Get coaching when it ends.</p>
      {conversation && <button type="button" className="button" onClick={onContinue}>
        {conversation.termination ? 'View saved role-play' : 'Continue saved role-play'}
      </button>}
      <label htmlFor="adaptive-scenario">Scenario</label>
      <select id="adaptive-scenario" value={scenarioId} onChange={event => setScenarioId(event.target.value)}>
        {scenarios.map(scenario => <option value={scenario.id} key={scenario.id}>{scenario.title}</option>)}
      </select>
      <label htmlFor="adaptive-difficulty">Difficulty</label>
      <select id="adaptive-difficulty" value={difficulty} onChange={event => setDifficulty(event.target.value)}>
        {Object.entries(difficultyLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
      {selected && <AdaptiveBrief scenario={selected} />}
      <button type="submit" className="button button--primary" disabled={!selected}>Start role-play</button>
    </form>
  );
}

export function AdaptiveContext({ conversation, onBrief, onSetup }) {
  if (!conversation) return (
    <button type="button" className="button stage-chip" aria-haspopup="dialog" onClick={onSetup}>Choose scenario</button>
  );
  return (
    <div className="practice-progress adaptive-context">
      <p className="practice-progress__count">
        <strong>{conversation.scenario.title}</strong>{' '}<span>{difficultyLabels[conversation.difficulty]}</span>
      </p>
      <button type="button" className="button button--quiet" aria-haspopup="dialog" onClick={onBrief}>Read briefing</button>
    </div>
  );
}

export function AdaptiveActions({ conversation, busy, onAssess, onReview, onRetry, onSetup }) {
  if (!conversation?.termination) return null;
  return (
    <div className="practice-actions" role="group" aria-label="After the role-play">
      <button type="button" className="button button--primary" disabled={busy}
        onClick={conversation.assessment ? onReview : onAssess}>
        {conversation.assessment ? 'Review coaching' : 'Get coaching'}
      </button>
      <button type="button" className="button" disabled={busy} onClick={onRetry}>Retry scenario</button>
      <button type="button" className="button button--quiet" disabled={busy} onClick={onSetup}>Choose scenario</button>
    </div>
  );
}

function TurnLink({ evidence, onEvidence }) {
  return (
    <button type="button" className="button button--quiet" onClick={() => onEvidence(evidence.ordinal)}>
      View turn {evidence.ordinal}
    </button>
  );
}

export function AdaptiveReview({ conversation, onEvidence }) {
  const feedback = conversation.assessment;
  if (!feedback) return null;
  return (
    <>
      <p className="drawer-meta">{adaptiveTerminationLabel(conversation.termination)}{conversation.outcome && <> · {conversation.outcome}</>}</p>
      <p>{feedback.overall}</p>
      {feedback.score != null && <p><strong>{feedback.score}%</strong>{' '}across {feedback.observed_criteria} observed competencies</p>}
      {feedback.score == null && <p>More evidence is needed for an overall score.</p>}
      {feedback.strength && <section><h3>What worked</h3><p>{feedback.strength}</p></section>}
      {feedback.missed_opportunity && <section><h3>Missed opportunity</h3><p>{feedback.missed_opportunity}</p></section>}
      <section><h3>What to try next</h3><p>{feedback.recommendation}</p><p>{feedback.next_objective}</p></section>
      {feedback.moments.length > 0 && <section><h3>Key moments</h3>
        {feedback.moments.map((moment, index) => <div key={index}>
          <blockquote>{moment.quote}</blockquote><p>{moment.explanation}</p>
          <TurnLink evidence={moment} onEvidence={onEvidence} />
        </div>)}
      </section>}
      <details>
        <summary>Competency breakdown</summary>
        <ul>{feedback.criteria.map(criterion => <li key={criterion.name}>
          <strong>{criterion.name} · {criterion.level == null ? 'Unobserved' : `${criterion.level}/4`}</strong>
          <p>{criterion.reason}</p>
          {criterion.evidence.map(evidence => <div key={`${evidence.ordinal}-${evidence.quote}`}>
            <blockquote>{evidence.quote}</blockquote>
            <TurnLink evidence={evidence} onEvidence={onEvidence} />
          </div>)}
        </li>)}</ul>
      </details>
      {feedback.sources.length > 0 && <section><h3>Playbook sources</h3><ul>{feedback.sources.map(source => (
        <li key={source.id}><strong>{source.title}</strong><p>{source.excerpt}</p></li>
      ))}</ul></section>}
    </>
  );
}
