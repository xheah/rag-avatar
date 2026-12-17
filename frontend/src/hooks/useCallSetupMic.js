import { useCallback, useEffect, useRef, useState } from 'react';
import { joinSpeechParts } from '../components/nathanSpeech';
import { connectVoicePeer, loadVoiceConfiguration } from '../voiceConnection';

const IDLE = { phase: 'idle', text: '' };

function closeRecognizer(test) {
  if (!test) return;
  test.controller.abort();
  clearTimeout(test.timeout);
  test.pc?.close();
}

export function useCallSetupMic({ sessionId, language }) {
  const [phase, setPhase] = useState('idle');
  const [level, setLevel] = useState(0);
  const [meterAvailable, setMeterAvailable] = useState(true);
  const [speech, setSpeech] = useState(IDLE);
  const capture = useRef(null);
  const recognition = useRef(null);

  const release = useCallback(() => {
    const test = recognition.current;
    recognition.current = null;
    closeRecognizer(test);
    const mic = capture.current;
    capture.current = null;
    if (!mic) return;
    clearTimeout(mic.timeout);
    clearInterval(mic.meter);
    mic.stream?.getTracks().forEach(track => track.stop());
    if (mic.context && mic.context.state !== 'closed') void mic.context.close().catch(() => {});
  }, []);

  const stop = useCallback((nextPhase = 'idle') => {
    release();
    setPhase(nextPhase);
    setLevel(0);
    setSpeech(current => current.phase === 'done' ? current : IDLE);
  }, [release]);

  useEffect(() => {
    const stopOnHide = () => { if (capture.current) stop(); };
    const onVisibilityChange = () => { if (document.hidden) stopOnHide(); };
    window.addEventListener('pagehide', stopOnHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', stopOnHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      release();
    };
  }, [release, stop]);

  const start = async () => {
    if (capture.current) return;
    const mic = {};
    capture.current = mic;
    setPhase('requesting');
    setMeterAvailable(true);
    setSpeech(IDLE);

    // Create and resume from the button gesture so Safari can activate the audio graph.
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      mic.context = new AudioContext();
      if (mic.context.state === 'suspended') void mic.context.resume().catch(() => {});
    } catch {
      setMeterAvailable(false);
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (capture.current !== mic) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      mic.stream = stream;
      mic.timeout = setTimeout(() => stop('expired'), 45000);
      stream.getAudioTracks().forEach(track => {
        track.onended = () => { if (capture.current === mic) stop('unavailable'); };
      });
      setPhase('listening');
    } catch (error) {
      if (capture.current === mic) stop(error.name === 'NotAllowedError' ? 'denied' : 'unavailable');
      return;
    }

    if (!mic.context) return;
    try {
      const context = mic.context;
      const input = context.createMediaStreamSource(mic.stream);
      const meter = context.createAnalyser();
      const muted = context.createGain();
      const samples = new Float32Array(meter.fftSize);
      muted.gain.value = 0;
      input.connect(meter).connect(muted).connect(context.destination);
      const measure = () => {
        meter.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((energy, sample) => energy + sample * sample, 0) / samples.length);
        setLevel(rms > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(rms) + 55) / 55)) : 0);
      };
      measure();
      mic.meter = setInterval(measure, 80);
    } catch {
      setMeterAvailable(false);
    }
  };

  const checkTranscription = async () => {
    const mic = capture.current;
    if (!mic?.stream || recognition.current) return;
    clearTimeout(mic.timeout);
    mic.timeout = setTimeout(() => stop('expired'), 45000);
    const test = { controller: new AbortController(), finalText: '', preview: '' };
    recognition.current = test;
    setSpeech({ phase: 'connecting', text: '' });
    const isCurrent = () => recognition.current === test;
    const finish = state => {
      if (!isCurrent()) return;
      recognition.current = null;
      closeRecognizer(test);
      setSpeech({ phase: state, text: test.preview });
    };
    const connectionFailed = () => finish('unavailable');
    try {
      test.timeout = setTimeout(connectionFailed, 18000);
      const config = await loadVoiceConfiguration(test.controller.signal);
      if (!isCurrent()) return;
      const pc = new RTCPeerConnection({ iceServers: config.iceServers ?? [] });
      test.pc = pc;
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') connectionFailed();
      };
      const channel = pc.createDataChannel('chat');
      channel.onclose = connectionFailed;
      channel.onopen = () => {
        if (!isCurrent()) return;
        clearTimeout(test.timeout);
        test.timeout = setTimeout(() => finish(test.preview ? 'partial' : 'empty'), 15000);
        setSpeech({ phase: 'listening', text: '' });
      };
      channel.onmessage = event => {
        if (!isCurrent()) return;
        let result;
        try {
          result = JSON.parse(event.data);
        } catch {
          return;
        }
        if (result.type !== 'Results') return;
        const text = result.channel?.alternatives?.[0]?.transcript?.trim();
        if (text) {
          test.preview = joinSpeechParts([test.finalText, text], language);
          if (result.is_final || result.speech_final) test.finalText = test.preview;
          setSpeech({ phase: 'listening', text: test.preview });
        }
        if (result.speech_final && test.finalText) finish('done');
      };
      mic.stream.getTracks().forEach(track => pc.addTrack(track, mic.stream));
      await connectVoicePeer(pc, { sessionId, language, signal: test.controller.signal });
    } catch {
      connectionFailed();
    }
  };

  return { phase, level, meterAvailable, speech, start, stop, checkTranscription };
}
