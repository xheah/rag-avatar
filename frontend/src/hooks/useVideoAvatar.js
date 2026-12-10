import { useCallback, useEffect, useRef, useState } from 'react';

const TOKEN_TIMEOUT_MS = 8000;
// Simli gives each attempt 15 seconds, with a short backoff before the first retry.
const STREAM_TIMEOUT_MS = 35000;
const VIDEO_UNAVAILABLE = 'Video avatar disconnected. The animated avatar is ready.';
const AVATAR_KEY = 'sales-tutor-video-avatar';
const DEFAULT_AVATAR = 'daniel';

function startupMessage(error) {
  const reason = error instanceof Error ? error.message : String(error);
  if (reason.includes('INVALID_FACE_ID')) {
    return 'This video avatar is unavailable. The animated avatar is ready.';
  }
  if (reason.includes('SESSION_TOKEN_EXPIRED')) {
    return 'The Simli session expired before connecting. Try video again.';
  }
  return 'Couldn’t start the Simli video stream. The animated avatar is ready.';
}

function timeoutMessage(session) {
  if (session.playBlocked) return 'Your browser blocked video playback. Try video again and select Play video.';
  if (session.video.srcObject) return 'Simli connected, but the browser didn’t play a video frame. The animated avatar is ready.';
  if (session.joinFailed) return 'The browser couldn’t join Simli’s WebRTC room. The animated avatar is ready.';
  if (session.roomReceived) return 'Simli’s WebRTC room didn’t deliver a video track. The animated avatar is ready.';
  return 'Couldn’t connect the video avatar. The animated avatar is ready.';
}

function release(session) {
  clearTimeout(session.timeout);
  session.controller.abort();
  session.audio.muted = true;
  session.audio.srcObject = null;
  session.video.srcObject = null;
  void session.client?.stop().catch(() => {});
}

export function useVideoAvatar(reportEvent) {
  const current = useRef(null);
  const video = useRef(null);
  const audio = useRef(null);
  const [mode, setMode] = useState('rive');
  const [notice, setNotice] = useState('');
  const [needsPlay, setNeedsPlay] = useState(false);
  const [profileId, setProfileId] = useState(() => localStorage.getItem(AVATAR_KEY) || DEFAULT_AVATAR);
  const [profiles, setProfiles] = useState([]);

  const close = useCallback((session, message = '') => {
    if (current.current !== session) return;
    current.current = null;
    release(session);
    if (session.connectedAt !== undefined) {
      reportEvent('simli_session', 'simli', { duration_ms: performance.now() - session.connectedAt });
    }
    if (message) reportEvent('avatar_failure', 'simli', { fallback: 'rive' });
    setMode('rive');
    setNotice(message);
    setNeedsPlay(false);
    session.onLost?.();
  }, [reportEvent]);

  useEffect(() => {
    const onPageHide = () => { if (current.current) close(current.current); };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      onPageHide();
    };
  }, [close]);

  const showVideo = session => {
    if (current.current !== session || session.ready || !session.started) return;
    if (session.video.srcObject && session.video.paused) return;
    clearTimeout(session.timeout);
    session.ready = true;
    session.connectedAt = performance.now();
    setNeedsPlay(false);
    setNotice('');
    setMode('video');
  };

  const playVideo = async () => {
    const session = current.current;
    if (!session?.video.srcObject || session.ready) return;
    if (!session.video.paused) {
      showVideo(session);
      return;
    }
    try {
      await session.video.play();
      if (current.current !== session || session.ready) return;
      session.playBlocked = false;
      setNeedsPlay(false);
      setNotice('Connecting video…');
      showVideo(session);
    } catch (error) {
      if (current.current !== session || session.ready || error.name !== 'NotAllowedError') return;
      session.playBlocked = true;
      setNeedsPlay(true);
      setNotice('Your browser paused the Simli stream. Select Play video to continue.');
    }
  };

  const connect = async selected => {
    const session = {
      controller: new AbortController(),
      video: video.current,
      audio: audio.current,
      profileId: selected,
      ready: false,
      onLost: null,
    };
    current.current = session;
    session.audio.muted = true;
    session.audio.volume = 0;
    setNotice('');
    setMode('connecting');
    const fail = message => close(session, message);
    session.fail = () => fail(VIDEO_UNAVAILABLE);
    let token;
    session.timeout = setTimeout(() => fail('The request for a Simli session timed out.'), TOKEN_TIMEOUT_MS);
    try {
      const response = await fetch('/api/avatar/video', {
        method: 'POST', signal: session.controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar_id: selected }),
      });
      if (response.status === 503) {
        fail('Video isn’t configured for this workspace. The animated avatar is ready.');
        return;
      }
      if (!response.ok) {
        fail(`Couldn’t start the video avatar. The animated avatar is ready.`);
        return;
      }
      ({ session_token: token } = await response.json());
      if (typeof token !== 'string' || !token) throw new Error('Missing video session token');
    } catch {
      fail('Couldn’t request a Simli session. The animated avatar is ready.');
      return;
    }

    if (current.current !== session) return;
    clearTimeout(session.timeout);
    setNotice('Connecting video…');
    session.timeout = setTimeout(
      () => fail(timeoutMessage(session)),
      STREAM_TIMEOUT_MS,
    );
    try {
      const { SimliClient, LogLevel } = await import('simli-client');
      if (current.current !== session) return;
      const client = new SimliClient(token, session.video, session.audio, null, LogLevel.ERROR);
      session.client = client;
      client.on('error', reason => session.ready ? session.fail() : fail(startupMessage(reason)));
      client.on('stop', session.fail);
      client.on('connection_info', () => {
        session.roomReceived = true;
        session.joinFailed = false;
      });
      client.on('startup_error', reason => {
        if (session.ready) session.fail();
        else if (String(reason).startsWith('LiveKit join failed')) session.joinFailed = true;
      });
      await client.start();
      if (current.current !== session) return;
      session.started = true;
      showVideo(session);
      if (!session.ready) void playVideo();
    } catch (error) {
      fail(startupMessage(error));
    }
  };

  const toggle = () => {
    if (current.current) close(current.current);
    else void connect(profileId);
  };

  const selectProfile = selected => {
    if (selected === profileId || !profiles.some(profile => profile.id === selected)) return;
    setProfileId(selected);
    localStorage.setItem(AVATAR_KEY, selected);
    if (current.current) {
      close(current.current);
      void connect(selected);
    }
  };

  const loadProfiles = async () => {
    if (profiles.length) return;
    try {
      const response = await fetch('/api/avatar/video');
      if (!response.ok) return;
      const { avatars } = await response.json();
      if (Array.isArray(avatars)) setProfiles(avatars);
    } catch {
      // The established Animated and Photorealistic controls still work.
    }
  };

  return { current, video, audio, mode, notice, toggle, needsPlay, playVideo, profileId, profiles, selectProfile, loadProfiles };
}
