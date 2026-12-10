import { useState } from 'react';
import { adaptiveTerminationLabel } from '../hooks/useAdaptiveRoleplay';

const difficultyLabels = {
  en: { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' },
  zh: { beginner: '初级', intermediate: '中级', advanced: '高级' },
};

export function AdaptiveBrief({ scenario, language = 'en' }) {
  return (
    <>
      <p className="drawer-meta">{scenario.role} · {scenario.organization}</p>
      <p>{scenario.briefing}</p>
      <p><strong>{language === 'zh' ? '你的目标' : 'Your objective:'}</strong> {scenario.objective}</p>
    </>
  );
}

export function AdaptiveSetup({ scenarios, conversation, onStart, onContinue, language = 'en' }) {
  const [scenarioId, setScenarioId] = useState(scenarios[0]?.id ?? '');
  const [difficulty, setDifficulty] = useState('intermediate');
  const selected = scenarios.find(scenario => scenario.id === scenarioId);
  const zh = language === 'zh';
  return (
    <form className="adaptive-setup" onSubmit={event => {
      event.preventDefault();
      if (selected) onStart(selected, difficulty);
    }}>
      <p>{zh ? '实验功能 · 和扮演客户的 Nathan 进行多轮对话，结束后查看指导反馈。'
        : 'Experimental · Practise a multi-turn conversation with Nathan as the buyer. Get coaching when it ends.'}</p>
      {conversation && <button type="button" className="button" onClick={onContinue}>
        {conversation.termination ? (zh ? '查看上次对话' : 'View saved role-play') : (zh ? '继续上次对话' : 'Continue saved role-play')}
      </button>}
      <label htmlFor="adaptive-scenario">{zh ? '场景' : 'Scenario'}</label>
      <select id="adaptive-scenario" value={scenarioId} onChange={event => setScenarioId(event.target.value)}>
        {scenarios.map(scenario => <option value={scenario.id} key={scenario.id}>{scenario.title}</option>)}
      </select>
      <label htmlFor="adaptive-difficulty">{zh ? '难度' : 'Difficulty'}</label>
      <select id="adaptive-difficulty" value={difficulty} onChange={event => setDifficulty(event.target.value)}>
        {Object.entries(difficultyLabels[language]).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
      {selected && <AdaptiveBrief scenario={selected} language={language} />}
      <button type="submit" className="button button--primary" disabled={!selected}>{zh ? '开始角色扮演' : 'Start role-play'}</button>
    </form>
  );
}

export function AdaptiveContext({ conversation, onBrief, onSetup, language = 'en' }) {
  const zh = language === 'zh';
  if (!conversation) return (
    <button type="button" className="button stage-chip" aria-haspopup="dialog" onClick={onSetup}>{zh ? '选择场景' : 'Choose scenario'}</button>
  );
  return (
    <div className="practice-progress adaptive-context">
      <p className="practice-progress__count">
        <strong>{conversation.scenario.title}</strong>{' '}<span>{difficultyLabels[language][conversation.difficulty]}</span>
      </p>
      <button type="button" className="button button--quiet" aria-haspopup="dialog" onClick={onBrief}>{zh ? '查看场景说明' : 'Read briefing'}</button>
    </div>
  );
}

export function AdaptiveActions({ conversation, busy, onAssess, onReview, onRetry, onSetup, language = 'en' }) {
  const zh = language === 'zh';
  if (!conversation?.termination) return null;
  return (
    <div className="practice-actions" role="group" aria-label="After the role-play">
      <button type="button" className="button button--primary" disabled={busy}
        onClick={conversation.assessment ? onReview : onAssess}>
        {conversation.assessment ? (zh ? '查看反馈' : 'Review coaching') : (zh ? '获取反馈' : 'Get coaching')}
      </button>
      <button type="button" className="button" disabled={busy} onClick={onRetry}>{zh ? '再试一次' : 'Retry scenario'}</button>
      <button type="button" className="button button--quiet" disabled={busy} onClick={onSetup}>{zh ? '选择场景' : 'Choose scenario'}</button>
    </div>
  );
}

function TurnLink({ evidence, onEvidence, language }) {
  return (
    <button type="button" className="button button--quiet" onClick={() => onEvidence(evidence.ordinal)}>
      {language === 'zh' ? `查看第 ${evidence.ordinal} 条对话` : `View turn ${evidence.ordinal}`}
    </button>
  );
}

export function AdaptiveReview({ conversation, onEvidence, language = 'en' }) {
  const feedback = conversation.assessment;
  if (!feedback) return null;
  const zh = language === 'zh';
  return (
    <>
      <p className="drawer-meta">{adaptiveTerminationLabel(conversation.termination, language)}{conversation.outcome && <> · {conversation.outcome}</>}</p>
      <p>{feedback.overall}</p>
      {feedback.score != null && <p><strong>{feedback.score}%</strong>{' '}
        {zh ? `已评估 ${feedback.observed_criteria} 项技能` : `across ${feedback.observed_criteria} observed competencies`}
      </p>}
      {feedback.score == null && <p>{zh ? '需要更多回答才能给出总分。' : 'More evidence is needed for an overall score.'}</p>}
      {feedback.strength && <section><h3>{zh ? '做得好的地方' : 'What worked'}</h3><p>{feedback.strength}</p></section>}
      {feedback.missed_opportunity && <section><h3>{zh ? '错过的机会' : 'Missed opportunity'}</h3><p>{feedback.missed_opportunity}</p></section>}
      <section><h3>{zh ? '下次怎么做' : 'What to try next'}</h3><p>{feedback.recommendation}</p><p>{feedback.next_objective}</p></section>
      {feedback.moments.length > 0 && <section><h3>{zh ? '关键时刻' : 'Key moments'}</h3>
        {feedback.moments.map((moment, index) => <div key={index}>
          <blockquote>{moment.quote}</blockquote><p>{moment.explanation}</p>
          <TurnLink evidence={moment} onEvidence={onEvidence} language={language} />
        </div>)}
      </section>}
      <details>
        <summary>{zh ? '技能评估详情' : 'Competency breakdown'}</summary>
        <ul>{feedback.criteria.map(criterion => <li key={criterion.name}>
          <strong>{criterion.name} · {criterion.level == null ? (zh ? '暂无证据' : 'Unobserved') : `${criterion.level}/4`}</strong>
          <p>{criterion.reason}</p>
          {criterion.evidence.map(evidence => <div key={`${evidence.ordinal}-${evidence.quote}`}>
            <blockquote>{evidence.quote}</blockquote>
            <TurnLink evidence={evidence} onEvidence={onEvidence} language={language} />
          </div>)}
        </li>)}</ul>
      </details>
      {feedback.sources.length > 0 && <section><h3>{zh ? '销售手册来源' : 'Playbook sources'}</h3><ul>{feedback.sources.map(source => (
        <li key={source.id}><strong>{source.title}</strong><p>{source.excerpt}</p></li>
      ))}</ul></section>}
    </>
  );
}
