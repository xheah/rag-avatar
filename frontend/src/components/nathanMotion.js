import { RESTING_MOUTH } from './nathanSpeech';

export const NATHAN_CONTROLS = { ...RESTING_MOUTH, eyeOpen: 1, breath: 0 };

const CLOSE = 0.062;
const HOLD = 0.027;
const REOPEN = 0.096;
const BREATH_SECONDS = 6.4;
const ease = value => value * value * (3 - 2 * value);

function settle(value, rest, decay) {
  const difference = (value - rest) * decay;
  return Math.abs(difference) < 0.004 ? rest : rest + difference;
}

export function createNathanMotion(random = Math.random) {
  const values = { ...NATHAN_CONTROLS };
  let untilBlink = 2.3 + random() * 2.7;
  let breathTime = 0;

  function blink(dt, reducedMotion) {
    if (reducedMotion) {
      untilBlink = Math.max(untilBlink, 1);
      return 1;
    }
    untilBlink -= dt;
    if (untilBlink > 0) return 1;

    const elapsed = -untilBlink;
    if (elapsed < CLOSE) return 1 - ease(elapsed / CLOSE);
    if (elapsed < CLOSE + HOLD) return 0;
    if (elapsed < CLOSE + HOLD + REOPEN) return ease((elapsed - CLOSE - HOLD) / REOPEN);

    untilBlink = 2.8 + random() * 3.9;
    return 1;
  }

  function step(dt, { mouth, reducedMotion = false }) {
    dt = Math.max(0, Math.min(dt, 0.05));
    // Speech is already eased on the audio timeline. Only an interruption or
    // the end of playback needs a separate return to the resting pose.
    const decay = mouth ? 0 : Math.exp(-85 * dt);
    values.mouthOpen = mouth?.mouthOpen ?? settle(values.mouthOpen, RESTING_MOUTH.mouthOpen, decay);
    values.mouthWidth = mouth?.mouthWidth ?? settle(values.mouthWidth, RESTING_MOUTH.mouthWidth, decay);
    values.eyeOpen = blink(dt, reducedMotion);
    breathTime = reducedMotion ? 0 : (breathTime + dt) % BREATH_SECONDS;
    values.breath = (1 - Math.cos(2 * Math.PI * breathTime / BREATH_SECONDS)) / 2;
    return values;
  }

  return { step };
}
