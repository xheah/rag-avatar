import { describe, expect, it, vi } from 'vitest';
import { appendPhonemeCues, audioTimeAt, createSpeechChunk, mouthAtTime } from '../components/nathanSpeech';

const chunk = (start, mediaStart, length, amplitude = 0) =>
  createSpeechChunk(start, mediaStart, new Float32Array(length).fill(amplitude), 1000);

function cuesFor(phonemes, start, end) {
  const cues = [];
  appendPhonemeCues(cues, { phonemes, start, end });
  return cues;
}

describe('Audio-timed mouth poses', () => {
  it('uses the audible sample clock and predicts the next display frame', () => {
    const context = { currentTime: 2, getOutputTimestamp: () => ({ contextTime: 1.93, performanceTime: 1000 }) };
    expect(audioTimeAt(context, 1016)).toBeCloseTo(1.946, 4);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      expect(audioTimeAt({ currentTime: 2, baseLatency: 0.01, outputLatency: 0.06 }, 1016)).toBeCloseTo(1.946, 4);
    } finally {
      clock.mockRestore();
    }
  });

  it('prepares a vowel and closes the lips by a bilabial onset', () => {
    const audio = [chunk(0, 0, 800)];
    const cues = cuesFor(['ɑ', 'm', 'i'], [0.2, 0.42, 0.49], [0.42, 0.49, 0.67]);
    expect(mouthAtTime(audio, cues, 0.17).mouthOpen).toBeGreaterThan(0.2);
    expect(mouthAtTime(audio, cues, 0.2).mouthOpen).toBeCloseTo(0.86);
    expect(mouthAtTime(audio, cues, 0.416).mouthOpen).toBeLessThan(0.02);
    expect(mouthAtTime(audio, cues, 0.47)).toEqual({ mouthOpen: 0, mouthWidth: 0.59 });
    expect(mouthAtTime(audio, cues, 0.49).mouthOpen).toBeCloseTo(0.27);
  });

  it('shapes a diphthong across its own duration', () => {
    const audio = [chunk(0, 0, 600)];
    const cues = cuesFor(['aʊ'], [0.1], [0.48]);
    const initial = mouthAtTime(audio, cues, 0.13);
    const middle = mouthAtTime(audio, cues, 0.29);
    const final = mouthAtTime(audio, cues, 0.46);
    expect(initial.mouthWidth).toBeGreaterThan(middle.mouthWidth);
    expect(middle.mouthWidth).toBeGreaterThan(final.mouthWidth);
    expect(initial.mouthOpen).toBeGreaterThan(final.mouthOpen + 0.4);
  });

  it('anticipates a cue across contiguous chunks and respects a real playback gap', () => {
    const cues = cuesFor(['ɑ', 'u'], [0.05, 0.25], [0.25, 0.48]);
    const first = chunk(2, 0, 250);
    const seamless = [first, chunk(2.25, 0.25, 250)];
    const delayed = [first, chunk(2.7, 0.25, 250)];
    expect(mouthAtTime(seamless, cues, 2.23).mouthWidth).toBeLessThan(0.5);
    expect(mouthAtTime(delayed, cues, 2.23).mouthWidth).toBeCloseTo(0.78);
    expect(mouthAtTime(delayed, cues, 2.5)).toBeNull();
    expect(mouthAtTime(delayed, cues, 2.75)).toEqual({ mouthOpen: 0.37, mouthWidth: 0.12 });
  });

  it('uses a continuous envelope in portions without cues', () => {
    const samples = new Float32Array(700);
    samples.fill(0.04, 200, 370);
    samples.fill(0.15, 370, 520);
    const audio = [createSpeechChunk(0, 0, samples, 1000)];
    expect(mouthAtTime(audio, [], 0.14).mouthOpen).toBe(0);
    expect(mouthAtTime(audio, [], 0.19).mouthOpen).toBeGreaterThan(0.12);
    expect(mouthAtTime(audio, [], 0.28).mouthOpen).toBeLessThan(mouthAtTime(audio, [], 0.43).mouthOpen);
    expect(mouthAtTime(audio, [], 0.60).mouthOpen).toBe(0);
  });

  it('ignores zero-length cues that would overwrite a valid phoneme', () => {
    const cues = cuesFor(['ɑ', 'j'], [0.12, 0.12], [0.2, 0.12]);
    expect(cues).toEqual([{ start: 0.12, end: 0.2, shape: 'AH', receivedAt: -Infinity }]);
  });

  it('eases into a late cue from the audio envelope', () => {
    const audio = [chunk(2, 0, 600, 0.12)];
    const cues = [];
    appendPhonemeCues(cues, { phonemes: ['m'], start: [0.12], end: [0.38] }, 2.22);
    const fallback = mouthAtTime(audio, [], 2.22);
    expect(mouthAtTime(audio, cues, 2.22)).toEqual(fallback);
    expect(mouthAtTime(audio, cues, 2.235).mouthOpen).toBeCloseTo(fallback.mouthOpen / 2);
    expect(mouthAtTime(audio, cues, 2.25).mouthOpen).toBeCloseTo(0);
  });
});
