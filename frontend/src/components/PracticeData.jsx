import { useEffect, useRef, useState } from 'react';
import { openRecoveredSession, practiceRequest } from '../hooks/usePracticeSession';

export function PracticeData({ sessionId, busy }) {
  const [input, setInput] = useState('');
  const [issued, setIssued] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(path, body, onSuccess) {
    if (request.current || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    try {
      const result = await practiceRequest(path, body, controller.signal);
      if (!controller.signal.aborted) onSuccess(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <>
      <p>Save a recovery code to reopen this practice session if you lose access. A new code replaces the previous one.</p>
      <button className="button" type="button" disabled={busy || pending}
        onClick={() => void submit('/api/practice/recovery-code', { session_id: sessionId }, result => setIssued(result.code))}>
        Generate recovery code
      </button>
      {issued && <section>
        <p>Keep this code private. It grants access to your practice history.</p>
        <input className="recovery-code" aria-label="Your new recovery code" value={issued} readOnly
          onFocus={event => event.target.select()} />
      </section>}
      <form className="recovery-form" onSubmit={event => {
        event.preventDefault();
        void submit('/api/practice/recover', { code: input.trim() }, result => openRecoveredSession(result.session_id));
      }}>
        <label htmlFor="practice-code">Enter an existing recovery code</label>
        <input className="recovery-code" id="practice-code" type="password" autoComplete="off"
          maxLength={43} value={input} onChange={event => setInput(event.target.value)} />
        <button className="button" type="submit" disabled={busy || pending || input.trim().length !== 43}>
          Recover practice
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
