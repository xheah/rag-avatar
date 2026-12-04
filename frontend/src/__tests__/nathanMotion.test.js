import { describe, expect, it } from 'vitest';
import { createNathanMotion, NATHAN_CONTROLS } from '../components/nathanMotion';

function sample(motion, options, frames = 45) {
  let pose;
  for (let frame = 0; frame < frames; frame++) pose = motion.step(1 / 60, options);
  return { ...pose };
}

describe('Nathan’s face controls', () => {
  it('applies audio-timed poses on the first frame', () => {
    const motion = createNathanMotion();
    const open = sample(motion, { mouth: { mouthOpen: 0.8, mouthWidth: 0.72 } }, 1);
    expect(open.mouthOpen).toBe(0.8);
    const closed = sample(motion, { mouth: { mouthOpen: 0, mouthWidth: 0.59 } }, 1);
    expect(closed).toMatchObject({ mouthOpen: 0, mouthWidth: 0.59 });
  });

  it('blinks through speech while the mouth stays driven by the phoneme', () => {
    const motion = createNathanMotion(() => 0);
    const mouth = { mouthOpen: 0.27, mouthWidth: 0.95 };
    const frames = Array.from({ length: 159 }, () => ({ ...motion.step(1 / 60, { mouth }) }));
    const shut = frames.find(pose => pose.eyeOpen === 0);
    expect(shut).toBeDefined();
    expect(shut).toMatchObject(mouth);
    expect(frames.at(-1).eyeOpen).toBe(1);
  });

  it('suppresses blinking in reduced motion and closes the mouth when playback stops', () => {
    const motion = createNathanMotion(() => 0);
    const talking = sample(motion, { mouth: { mouthOpen: 0.86, mouthWidth: 0.78 }, reducedMotion: true }, 210);
    expect(talking.eyeOpen).toBe(1);
    expect(talking.mouthOpen).toBeGreaterThan(0.8);
    const stopped = sample(motion, { reducedMotion: true }, 12);
    expect(stopped).toEqual(NATHAN_CONTROLS);
  });
});
