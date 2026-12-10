import { lazy, Suspense } from 'react';
import { ChevronDown } from 'lucide-react';

const Markdown = lazy(() => import('react-markdown'));

function ReplyDetails({ explanation }) {
  if (!explanation?.summary) return null;
  return (
    <details className="thinking">
      <summary><ChevronDown size={16} aria-hidden="true" />{explanation.sources?.length ? 'Playbook sources' : 'Reply details'}</summary>
      <div className="thinking-content">
        <p>{explanation.summary}</p>
        {!!explanation.criteria?.length && (
          <ul aria-label="Rubric criteria">
            {explanation.criteria.map((criterion, index) => (
              <li key={index}>
                <strong>{criterion.met ? 'Met' : 'Missed'}</strong> {criterion.text}
              </li>
            ))}
          </ul>
        )}
        {!!explanation.sources?.length && (
          <ul aria-label="Playbook sources">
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

export function TutorMessage({ message }) {
  if (!message.content) return null;
  const isUser = message.role === 'user';
  return (
    <article id={message.anchor} tabIndex={message.anchor ? -1 : undefined}
      aria-label={message.speakerLabel || (isUser ? 'You' : 'Tutor')}
      className={isUser ? 'message-row message-row--user' : 'message-row'}>
      <div className="message-body">
        <strong className="transcript-speaker">{message.speakerLabel || (isUser ? 'You' : 'Nathan')}</strong>
        {isUser
          ? <p className="message-copy message-copy--plain">{message.content}</p>
          : <>
              <div className="message-copy">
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
