const REST = [0, 0.65];
const SMALL = [0.27, 0.67];
const VISEMES = {
  IDLE: REST,
  MBPV: REST,
  AH: [0.89, 0.80],
  EE: [0.32, 1],
  O: [0.67, 0.30],
  OO: [0.54, 0.25],
  UW: [0.37, 0.10],
  FV: [0.17, 0.91],
  SZ: [0.20, 0.94],
  SH: [0.29, 0.47],
  TH: SMALL,
  L: SMALL,
  TSN: SMALL,
};

export const NATHAN_CONTROLS = { mouthOpen: REST[0], mouthWidth: REST[1], eyeOpen: 1 };

const CLOSE = 0.062;
const HOLD = 0.027;
const REOPEN = 0.096;
const clamp = (value, max = 1) => Math.max(0, Math.min(value, max));
const ease = value => value * value * (3 - 2 * value);
const mouthShape = viseme => Object.hasOwn(VISEMES, viseme) ? VISEMES[viseme] : REST;

export function createNathanMotion(random = Math.random) {
  const values = { ...NATHAN_CONTROLS };
  let untilBlink = 2.3 + random() * 2.7;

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

  function step(dt, { speaking, viseme, upcoming, anticipation = 0, reducedMotion = false }) {
    dt = clamp(dt, 0.05);
    const [open, width] = speaking ? mouthShape(viseme) : REST;
    const [nextOpen, nextWidth] = upcoming ? mouthShape(upcoming) : [open, width];
    const blend = speaking && open > 0 ? clamp(anticipation, 0.5) : 0;
    const targetOpen = open + (nextOpen - open) * blend;
    const targetWidth = width + (nextWidth - width) * blend;

    // Close promptly on lip consonants and silence, then release into the next vowel.
    const openingSpeed = targetOpen === 0 ? 110 : 49;
    values.mouthOpen += (targetOpen - values.mouthOpen) * (1 - Math.exp(-openingSpeed * dt));
    if (targetOpen === 0 && values.mouthOpen < 0.015) values.mouthOpen = 0;
    values.mouthWidth += (targetWidth - values.mouthWidth) * (1 - Math.exp(-52 * dt));
    values.eyeOpen = blink(dt, reducedMotion);
    return values;
  }

  return { step };
}
