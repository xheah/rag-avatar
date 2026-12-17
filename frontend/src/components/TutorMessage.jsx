import { lazy, Suspense } from 'react';
import { ChevronDown } from 'lucide-react';
import { transcriptSpeaker } from '../transcript.js';
import { useUiLanguage } from '../uiLanguage.jsx';

const Markdown = lazy(() => import('react-markdown'));

function ReplyDetails({ explanation }) {
  const { t } = useUiLanguage();
  if (!explanation?.summary) return null;
  return (
    <details className="thinking">
      <summary>
        <ChevronDown size={16} aria-hidden="true" />
        {explanation.sources?.length ? t('Playbook sources', '销售手册来源') : t('Reply details', '回复详情')}
      </summary>
      <div className="thinking-content">
        <p>{explanation.summary}</p>
        {!!explanation.criteria?.length && (
          <ul aria-label={t('Rubric criteria', '评分标准')}>
            {explanation.criteria.map((criterion, index) => (
              <li key={index}>
                <strong>{criterion.met ? t('Met', '已达成') : t('Missed', '未达成')}</strong> {criterion.text}
              </li>
            ))}
          </ul>
        )}
        {!!explanation.sources?.length && (
          <ul aria-label={t('Playbook sources', '销售手册来源')}>
            {explanation.sources.map(source => (
              <li key={source.id}>
                <strong>{source.title}</strong>
                <p>{source.excerpt}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

export function TutorMessage({ message, actions }) {
  const { t } = useUiLanguage();
  if (!message.content) return null;
  const isUser = message.role === 'user';
  const speaker = transcriptSpeaker(message, t);
  return (
    <article id={message.anchor} tabIndex={message.anchor ? -1 : undefined}
      aria-label={(message.speakerLabel || isUser) ? speaker : t('Tutor', '导师')} data-message-role={message.role}
      className={isUser ? 'message-row message-row--user' : 'message-row'}>
      <div className="message-body">
        <div className="transcript-message-header">
          <strong className="transcript-speaker">{speaker}</strong>{actions}
        </div>
        {isUser
          ? <p className="message-copy message-copy--plain" lang={message.language}>{message.content}</p>
          : <>
              <div className="message-copy" lang={message.language}>
                <Suspense fallback={<p>{message.content}</p>}>
                  <Markdown disallowedElements={['img']}>{message.content}</Markdown>
                </Suspense>
              </div>
              <ReplyDetails explanation={message.explanation} />
            </>}
      </div>
    </article>
  );
}
