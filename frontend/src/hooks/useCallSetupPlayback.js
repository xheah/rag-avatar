import { useCallback, useEffect, useRef, useState } from 'react';
import { appendPhonemeCues, audioTimeAt, createSpeechChunk, mouthAtTime, SPEECH_PREROLL_SECONDS } from '../components/nathanSpeech';
import { createSimliPcm, simliLeadIn, watchSimliOnset } from '../components/simliAudio';

const IDLE = { phase: 'idle' };

function readSample(events) {
  const chunks = [];
  const cues = [];
  for (const event of events) {
    if (event.type === 'phoneme_timestamps') appendPhonemeCues(cues, event.content);
    if (event.type !== 'audio_chunk') continue;
    const bytes = Uint8Array.from(atob(event.content), character => character.charCodeAt(0));
    const samples = event.encoding === 'pcm_s16le'
      ? Float32Array.from(new Int16Array(bytes.buffer), sample => sample / 32768)
      : new Float32Array(bytes.buffer);
    if (samples.length) chunks.push({ samples, rate: event.sample_rate });
  }
  if (!chunks.length) throw new Error('Missing sample audio');
  return { chunks, cues };
}

function closePlayback(test, interrupted) {
  if (!test) return;
  test.controller.abort();
  clearTimeout(test.timer);
  test.stopVideoWatch?.();
  if (test.video && test.video.onLost === test.loseVideo) test.video.onLost = null;
  if (interrupted && test.sentVideoAudio && test.video?.ready) {
    try {
      test.video.client.ClearBuffer();
    } catch {
      test.video.fail();
    }
  }
  if (test.context && test.context.state !== 'closed') void test.context.close().catch(() => {});
}

export function useCallSetupPlayback({ language, sessionId, videoAvatar }) {
  const [status, setStatus] = useState(IDLE);
  const current = useRef(null);
  const stop = useCallback(() => {
    const test = current.current;
    current.current = null;
    closePlayback(test, true);
    setStatus(IDLE);
  }, []);

  useEffect(() => {
    const stopOnHide = () => { if (current.current) stop(); };
    const onVisibilityChange = () => { if (document.hidden) stopOnHide(); };
    window.addEventListener('pagehide', stopOnHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', stopOnHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      const test = current.current;
      current.current = null;
      closePlayback(test, true);
    };
  }, [stop]);

  const sampleSpeech = useCallback(displayTime => {
    const test = current.current;
    if (!test?.speech || test.context.state !== 'running') return null;
    return mouthAtTime(test.speech, test.cues, audioTimeAt(test.context, displayTime));
  }, []);

  const play = async () => {
    if (current.current) return;
    const test = { controller: new AbortController() };
    current.current = test;
    const isCurrent = () => current.current === test;
    const finish = phase => {
      if (!isCurrent()) return;
      current.current = null;
      closePlayback(test, phase === 'unavailable');
      setStatus({ phase, text: test.text, videoFallback: test.videoFallback });
    };
    setStatus({ phase: 'loading' });
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContext();
      test.context = context;
      if (context.state === 'suspended') await context.resume();
      if (!isCurrent()) return;
      if (context.state !== 'running') throw new Error('Audio output unavailable');
      const video = videoAvatar.current?.ready ? videoAvatar.current : null;

      let sample;
      try {
        test.timer = setTimeout(() => test.controller.abort(), 12000);
        const response = await fetch('/api/call-setup/sample', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: sessionId, language, avatar_id: video?.profileId }),
          signal: test.controller.signal,
        });
        if (!response.ok) throw new Error('Voice sample unavailable');
        const { text, events } = await response.json();
        if (!isCurrent()) return;
        sample = readSample(events);
        test.text = text;
      } catch {
        if (!isCurrent()) return;
        const tone = context.createOscillator();
        const level = context.createGain();
        const start = context.currentTime;
        tone.frequency.value = 440;
        level.gain.setValueAtTime(0, start);
        level.gain.linearRampToValueAtTime(0.12, start + 0.04);
        level.gain.setValueAtTime(0.12, start + 0.5);
        level.gain.linearRampToValueAtTime(0, start + 0.6);
        tone.connect(level).connect(context.destination);
        tone.onended = () => finish('toneDone');
        tone.start(start);
        tone.stop(start + 0.61);
        setStatus({ phase: 'tone' });
        return;
      } finally {
        clearTimeout(test.timer);
      }

      const startPlayback = synced => {
        if (!isCurrent()) return;
        test.stopVideoWatch?.();
        test.stopVideoWatch = null;
        try {
          test.speech = [];
          test.cues = sample.cues;
          let skipped = synced ? simliLeadIn(sample.chunks) : 0;
          let mediaStart = 0;
          let start = context.currentTime + (synced ? 0 : SPEECH_PREROLL_SECONDS);
          const sources = [];
          for (const { samples, rate } of sample.chunks) {
            const skip = Math.min(samples.length, Math.round(skipped * rate));
            skipped = Math.max(0, skipped - skip / rate);
            mediaStart += skip / rate;
            if (skip === samples.length) continue;
            const pcm = samples.subarray(skip);
            const buffer = context.createBuffer(1, pcm.length, rate);
            buffer.getChannelData(0).set(pcm);
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            sources.push(source);
            const chunk = createSpeechChunk(start, mediaStart, pcm, rate);
            test.speech.push(chunk);
            source.start(start);
            start = chunk.end;
            mediaStart += buffer.duration;
          }
          sources.at(-1).onended = () => {
            const remaining = start - audioTimeAt(context, performance.now());
            test.timer = setTimeout(() => finish('done'), Math.max(0, remaining * 1000));
          };
          setStatus({ phase: 'playing', text: test.text, videoFallback: test.videoFallback });
        } catch {
          finish('unavailable');
        }
      };

      if (video && videoAvatar.current === video) {
        test.video = video;
        test.loseVideo = () => {
          if (!isCurrent()) return;
          test.video = null;
          test.videoFallback = true;
          if (test.speech) setStatus({ phase: 'playing', text: test.text, videoFallback: true });
          else startPlayback(false);
        };
        video.onLost = test.loseVideo;
        try {
          const toVideoPcm = createSimliPcm(sample.chunks[0].rate);
          for (const { samples } of sample.chunks) {
            const pcm = toVideoPcm(samples);
            if (pcm.length) {
              video.client.sendAudioData(pcm);
              test.sentVideoAudio = true;
            }
          }
          test.stopVideoWatch = watchSimliOnset(context, video.audio, () => startPlayback(true), video.fail);
        } catch {
          video.fail();
        }
      } else {
        test.videoFallback = Boolean(video);
        startPlayback(false);
      }
    } catch {
      finish('unavailable');
    }
  };

  const active = ['loading', 'playing', 'tone'].includes(status.phase);
  return { ...status, active, play, stop, sampleSpeech };
}
