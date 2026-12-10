import { useCallback, useEffect, useRef, useState } from 'react';

const SESSION_KEY = 'sales-tutor-practice-session';
export const newId = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');

const restoredMessage = attempt => ({
  key: attempt.id, assessment: attempt.feedback, assessmentNumber: attempt.scenario_number,
  attemptNumber: attempt.attempt_number, roundId: attempt.round_id, transcript: attempt.transcript,
});

export async function practiceRequest(path, body, signal) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (response.ok) return response.json();
  const error = await response.json().catch(() => null);
  throw new Error(typeof error?.detail === 'string' ? error.detail : 'Couldn’t load the conversation. Try again.');
}

export function usePracticeSession({ activeReply, clearPending, setQuiz, setLine, language }) {
  const [previousSession] = useState(() => localStorage.getItem(SESSION_KEY));
  const [sessionId] = useState(() => previousSession || newId());
  const [storedAttempts, setStoredAttempts] = useState([]);
  const [savedQuiz, setSavedQuiz] = useState(null);
  const restoreVersion = useRef(0);
  const practiceState = useRef(null);

  const restorePractice = useCallback(async ({ signal, historyOnly = false, updateCaption = true, locale = language } = {}) => {
    const version = restoreVersion.current;
    try {
      const response = await fetch(`/api/practice/${sessionId}${locale === 'zh' ? '?language=zh' : ''}`, { signal });
      if (!response.ok) return;
      const saved = await response.json();
      if (signal?.aborted || version !== restoreVersion.current || activeReply.current || clearPending.current) return;
      setStoredAttempts(saved.attempts.map(restoredMessage));
      if (historyOnly) {
        setSavedQuiz(saved.quiz);
        return;
      }
      setSavedQuiz(null);
      practiceState.current = saved.quiz?.state_key ?? null;
      setQuiz(saved.quiz);
      const restoredLine = saved.quiz?.phase === 'question' ? saved.quiz.scenario
        : saved.attempts.find(attempt => attempt.id === saved.quiz?.attempt_id)?.coaching;
      if (restoredLine && updateCaption) setLine({ speaker: 'Nathan', text: restoredLine, language: locale });
    } catch {
      // Keep the loaded conversation if restoration is unavailable.
    }
  }, [sessionId, activeReply, clearPending, setQuiz, setLine, language]);

  useEffect(() => {
    if (!previousSession) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void restorePractice({ signal: controller.signal, historyOnly: true });
    });
    return () => controller.abort();
  }, [previousSession, restorePractice]);

  const rememberSession = useCallback(() => localStorage.setItem(SESSION_KEY, sessionId), [sessionId]);
  const forgetSession = () => {
    localStorage.removeItem(SESSION_KEY);
    practiceState.current = null;
    setStoredAttempts([]);
    setSavedQuiz(null);
    setQuiz(null);
  };

  return { sessionId, storedAttempts, savedQuiz, restoreVersion, practiceState, restorePractice, rememberSession, forgetSession };
}
