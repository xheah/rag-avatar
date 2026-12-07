const SIMLI_SAMPLE_RATE = 16000;
const SYNC_TIMEOUT_MS = 2500;

export function simliLeadIn(queued) {
  let elapsed = 0;
  for (const { samples, rate } of queued) {
    const limit = Math.min(samples.length, Math.round((0.35 - elapsed) * rate));
    for (let i = 0; i < limit; i++) {
      if (Math.abs(samples[i]) > 0.012) return Math.max(0, elapsed + i / rate - 0.012);
    }
    if (limit < samples.length) break;
    elapsed += samples.length / rate;
  }
  return 0;
}

// Average each output sample's input window and carry a partial window to the next chunk.
export function createSimliPcm(sampleRate) {
  let remaining = sampleRate;
  let sum = 0;
  return samples => {
    const output = new Uint8Array(2 * Math.floor((samples.length * SIMLI_SAMPLE_RATE + sampleRate - remaining) / sampleRate));
    const pcm = new DataView(output.buffer);
    let written = 0;
    for (const sample of samples) {
      if (remaining > SIMLI_SAMPLE_RATE) {
        sum += sample * SIMLI_SAMPLE_RATE;
        remaining -= SIMLI_SAMPLE_RATE;
        continue;
      }
      const value = Math.max(-1, Math.min(1, (sum + sample * remaining) / sampleRate));
      pcm.setInt16(written, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      written += 2;
      sum = sample * (SIMLI_SAMPLE_RATE - remaining);
      remaining += sampleRate - SIMLI_SAMPLE_RATE;
    }
    return output;
  };
}

// Observe decoded WebRTC audio on a silent graph so timing follows what the browser receives.
export function watchSimliOnset(context, audio, onSpeech, onFailure) {
  let source;
  let analyser;
  let silent;
  const samples = new Float32Array(512);
  const release = () => {
    clearTimeout(timeout);
    clearInterval(poll);
    source?.disconnect();
    analyser?.disconnect();
    silent?.disconnect();
  };
  const fail = () => {
    release();
    onFailure();
  };
  const poll = setInterval(() => {
    try {
      if (!source) {
        const stream = audio.srcObject;
        if (!stream?.getAudioTracks().length) return;
        source = context.createMediaStreamSource(stream);
        analyser = context.createAnalyser();
        analyser.fftSize = samples.length;
        silent = context.createGain();
        silent.gain.value = 0;
        source.connect(analyser);
        analyser.connect(silent);
        silent.connect(context.destination);
      }
      analyser.getFloatTimeDomainData(samples);
      if (!samples.some(sample => Math.abs(sample) > 0.02)) return;
    } catch {
      fail();
      return;
    }
    release();
    onSpeech();
  }, 10);
  const timeout = setTimeout(fail, SYNC_TIMEOUT_MS);
  return release;
}
