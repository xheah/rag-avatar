import { useState } from 'react';
import { adaptiveTerminationLabel } from '../hooks/useAdaptiveRoleplay';
import { useUiLanguage } from '../uiLanguage.jsx';

const difficultyLabels = {
  en: { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' },
  zh: { beginner: '初级', intermediate: '中级', advanced: '高级' },
};

const competencyLabels = {
  Discovery: '需求探索',
  'Objection diagnosis': '异议分析',
  'Listening and adaptability': '倾听与应变',
  'Value articulation': '价值阐述',
  'Accuracy and trust': '准确性与信任',
  'Next-step commitment': '确定下一步行动',
};

export function AdaptiveBrief({ scenario, language = 'en' }) {
  const { t } = useUiLanguage();
  return (
    <>
      <p className="drawer-meta" lang={language}>{scenario.role} · {scenario.organization}</p>
      <p lang={language}>{scenario.briefing}</p>
      <p><strong>{t('Your objective:', '你的目标:')}</strong> <span lang={language}>{scenario.objective}</span></p>
    </>
  );
}

export function AdaptiveSetup({ scenarios, conversation, onStart, onContinue, language = 'en' }) {
  const { t, uiLanguage } = useUiLanguage();
  const [scenarioId, setScenarioId] = useState(scenarios[0]?.id ?? '');
  const [difficulty, setDifficulty] = useState('intermediate');
  const selected = scenarios.find(scenario => scenario.id === scenarioId);
  return (
    <form className="adaptive-setup" onSubmit={event => {
      event.preventDefault();
      if (selected) onStart(selected, difficulty);
    }}>
      <p>{t('Experimental · Practise a multi-turn conversation with Nathan as the buyer. Get coaching when it ends.',
        '实验功能 · 和扮演客户的 Nathan 进行多轮对话，结束后查看指导反馈。')}</p>
      {conversation && <button type="button" className="button" onClick={onContinue}>
        {conversation.termination ? t('View saved role-play', '查看上次对话') : t('Continue saved role-play', '继续上次对话')}
      </button>}
      <label htmlFor="adaptive-scenario">{t('Scenario', '场景')}</label>
      <select id="adaptive-scenario" value={scenarioId} onChange={event => setScenarioId(event.target.value)}>
        {scenarios.map(scenario => <option value={scenario.id} key={scenario.id} lang={language}>{scenario.title}</option>)}
      </select>
      <label htmlFor="adaptive-difficulty">{t('Difficulty', '难度')}</label>
      <select id="adaptive-difficulty" value={difficulty} onChange={event => setDifficulty(event.target.value)}>
        {Object.entries(difficultyLabels[uiLanguage]).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
      {selected && <AdaptiveBrief scenario={selected} language={language} />}
      <button type="submit" className="button button--primary" disabled={!selected}>{t('Start role-play', '开始角色扮演')}</button>
    </form>
  );
}

export function AdaptiveContext({ conversation, onBrief, onSetup, language = 'en' }) {
  const { t, uiLanguage } = useUiLanguage();
  if (!conversation) return (
    <button type="button" className="button stage-chip" aria-haspopup="dialog" onClick={onSetup}>{t('Choose scenario', '选择场景')}</button>
  );
  return (
    <div className="practice-progress adaptive-context">
      <p className="practice-progress__count">
        <strong lang={language}>{conversation.scenario.title}</strong>{' '}<span>{difficultyLabels[uiLanguage][conversation.difficulty]}</span>
      </p>
      <button type="button" className="button button--quiet" aria-haspopup="dialog" onClick={onBrief}>{t('Read briefing', '查看场景说明')}</button>
    </div>
  );
}

export function AdaptiveActions({ conversation, busy, onAssess, onReview, onRetry, onSetup }) {
  const { t } = useUiLanguage();
  if (!conversation?.termination) return null;
  return (
    <div className="practice-actions" role="group" aria-label={t('After the role-play', '角色扮演结束后')}>
      <button type="button" className="button button--primary" disabled={busy}
        onClick={conversation.assessment ? onReview : onAssess}>
        {conversation.assessment ? t('Review coaching', '查看反馈') : t('Get coaching', '获取反馈')}
      </button>
      <button type="button" className="button" disabled={busy} onClick={onRetry}>{t('Retry scenario', '再试一次')}</button>
      <button type="button" className="button button--quiet" disabled={busy} onClick={onSetup}>{t('Choose scenario', '选择场景')}</button>
    </div>
  );
}

function TurnLink({ evidence, onEvidence }) {
  const { t } = useUiLanguage();
  return (
    <button type="button" className="button button--quiet" onClick={() => onEvidence(evidence.ordinal)}>
      {t(`View turn ${evidence.ordinal}`, `查看第 ${evidence.ordinal} 条对话`)}
    </button>
  );
}

export function AdaptiveReview({ conversation, onEvidence, language = 'en' }) {
  const { t, uiLanguage } = useUiLanguage();
  const feedback = conversation.assessment;
  if (!feedback) return null;
  return (
    <>
      <p className="drawer-meta">{adaptiveTerminationLabel(conversation.termination, uiLanguage)}
        {conversation.outcome && <> · <span lang={language}>{conversation.outcome}</span></>}
      </p>
      <p>{feedback.overall}</p>
      {feedback.score != null && <p><strong>{feedback.score}%</strong>{' '}
        {t(`across ${feedback.observed_criteria} observed competencies`, `已评估 ${feedback.observed_criteria} 项技能`)}
      </p>}
      {feedback.score == null && <p>{t('More evidence is needed for an overall score.', '需要更多回答才能给出总分。')}</p>}
      {feedback.strength && <section><h3>{t('What worked', '做得好的地方')}</h3><p>{feedback.strength}</p></section>}
      {feedback.missed_opportunity && <section><h3>{t('Missed opportunity', '错过的机会')}</h3><p>{feedback.missed_opportunity}</p></section>}
      <section><h3>{t('What to try next', '下次怎么做')}</h3><p>{feedback.recommendation}</p><p>{feedback.next_objective}</p></section>
      {feedback.moments.length > 0 && <section><h3>{t('Key moments', '关键时刻')}</h3>
        {feedback.moments.map((moment, index) => <div key={index}>
          <blockquote>{moment.quote}</blockquote><p>{moment.explanation}</p>
          <TurnLink evidence={moment} onEvidence={onEvidence} />
        </div>)}
      </section>}
      <details>
        <summary>{t('Competency breakdown', '技能评估详情')}</summary>
        <ul>{feedback.criteria.map(criterion => <li key={criterion.name}>
          <strong>{t(criterion.name, competencyLabels[criterion.name] ?? criterion.name)}{' · '}
            {criterion.level == null ? t('Unobserved', '暂无证据') : `${criterion.level}/4`}
          </strong>
          <p>{criterion.reason}</p>
          {criterion.evidence.map(evidence => <div key={`${evidence.ordinal}-${evidence.quote}`}>
            <blockquote>{evidence.quote}</blockquote>
            <TurnLink evidence={evidence} onEvidence={onEvidence} />
          </div>)}
        </li>)}</ul>
      </details>
      {feedback.sources.length > 0 && <section><h3>{t('Playbook sources', '销售手册来源')}</h3><ul>{feedback.sources.map(source => (
        <li key={source.id}><strong>{source.title}</strong><p>{source.excerpt}</p></li>
      ))}</ul></section>}
    </>
  );
}
