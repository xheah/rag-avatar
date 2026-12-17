export function loadVoiceConfiguration(signal) {
  return fetch('/api/voice_config', { signal })
    .then(response => response.ok ? response.json() : {}).catch(() => ({}));
}

function waitForIce(peer, signal) {
  if (!peer.iceGatheringState || peer.iceGatheringState === 'complete' || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', finish);
      peer.removeEventListener('icegatheringstatechange', changed);
      resolve();
    };
    const changed = () => { if (peer.iceGatheringState === 'complete') finish(); };
    const timeout = setTimeout(finish, 2200);
    peer.addEventListener('icegatheringstatechange', changed);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function connectVoicePeer(pc, { sessionId, language, signal }) {
  const offer = await pc.createOffer();
  if (signal.aborted) return;
  await pc.setLocalDescription(offer);
  await waitForIce(pc, signal);
  if (signal.aborted) return;
  const response = await fetch('/api/offer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type, session_id: sessionId, language }),
    signal,
  });
  if (!response.ok) throw new Error('Voice connection failed');
  const answer = await response.json();
  if (!signal.aborted) await pc.setRemoteDescription(new RTCSessionDescription(answer));
}
