import { describe, expect, it } from 'vitest';
import { createNathanMotion, NATHAN_CONTROLS } from '../components/nathanMotion';

function sample(motion, options, frames = 45) {
  let pose;
  for (let frame = 0; frame < frames; frame++) pose = motion.step(1 / 60, options);
  return { ...pose };
}

describe('Nathan’s face controls', () => {
  it('keeps wide, rounded, and pursed speech shapes distinct', () => {
    const pose = viseme => sample(createNathanMotion(), { speaking: true, viseme });
    const wide = pose('AH');
    const round = pose('O');
    const pursed = pose('UW');
    expect(wide.mouthOpen).toBeGreaterThan(round.mouthOpen + 0.15);
    expect(wide.mouthWidth).toBeGreaterThan(round.mouthWidth + 0.4);
    expect(round.mouthWidth).toBeGreaterThan(pursed.mouthWidth + 0.15);
  });

  it('anticipates a vowel without opening a lip consonant early', () => {
    const motion = createNathanMotion();
    const speech = { speaking: true, upcoming: 'AH', anticipation: 0.45 };
    const narrow = sample(motion, { ...speech, viseme: 'UW' });
    expect(narrow.mouthOpen).toBeGreaterThan(0.45);
    const closed = sample(motion, { ...speech, viseme: 'MBPV' }, 4);
    expect(closed.mouthOpen).toBe(0);
  });

  it('blinks through speech while the mouth stays driven by the phoneme', () => {
    const motion = createNathanMotion(() => 0);
    const frames = Array.from({ length: 159 }, () => ({ ...motion.step(1 / 60, { speaking: true, viseme: 'EE' }) }));
    const shut = frames.find(pose => pose.eyeOpen === 0);
    expect(shut).toBeDefined();
    expect(shut.mouthOpen).toBeCloseTo(0.32);
    expect(frames.at(-1).eyeOpen).toBe(1);
  });

  it('suppresses blinking in reduced motion and closes the mouth when playback stops', () => {
    const motion = createNathanMotion(() => 0);
    const talking = sample(motion, { speaking: true, viseme: 'AH', reducedMotion: true }, 210);
    expect(talking.eyeOpen).toBe(1);
    expect(talking.mouthOpen).toBeGreaterThan(0.8);
    const stopped = sample(motion, { speaking: false, viseme: 'AH', reducedMotion: true });
    expect(stopped).toEqual(NATHAN_CONTROLS);
  });
});
