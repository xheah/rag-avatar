import { audioTimeAt } from './components/nathanSpeech';

export function sendTelemetry(sessionId, event) {
  navigator.sendBeacon?.('/api/telemetry', new Blob(
    [JSON.stringify({ session_id: sessionId, ...event })], { type: 'application/json' },
  ));
}

// Report an onset only after the output clock crosses the first non-silent sample.
export function watchOutput(context, target, callback, timeout = 1000) {
  const deadline = performance.now() + timeout;
  const timer = setInterval(() => {
    const now = performance.now();
    if (context.state === 'running' && audioTimeAt(context, now) >= target) {
      clearInterval(timer);
      callback(now);
    } else if (now >= deadline) {
      clearInterval(timer);
      callback(undefined);
    }
  }, 12);
  return () => clearInterval(timer);
}
