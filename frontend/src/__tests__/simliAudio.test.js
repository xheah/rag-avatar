import { describe, expect, it } from 'vitest';
import { createSimliPcm, simliLeadIn } from '../components/simliAudio';

describe('Simli sync audio', () => {
  it('resamples a split 44.1 kHz stream without dropping or duplicating samples', () => {
    const samples = Float32Array.from({ length: 441 }, (_, i) => Math.sin(i / 13));
    const whole = createSimliPcm(44100)(samples);
    const streaming = createSimliPcm(44100);
    const first = streaming(samples.subarray(0, 143));
    const second = streaming(samples.subarray(143));
    expect(whole.byteLength).toBe(320);
    expect([...first, ...second]).toEqual([...whole]);
  });

  it('keeps a little preroll when the remote voice has already crossed the leading silence', () => {
    const queued = [
      { rate: 16000, samples: new Float32Array(1600) },
      { rate: 16000, samples: Float32Array.of(0, 0.1, 0.2) },
    ];
    expect(simliLeadIn(queued)).toBeCloseTo(0.0880625);
  });
});
