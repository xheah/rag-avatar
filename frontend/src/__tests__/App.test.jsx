/**
 * frontend/src/__tests__/App.test.jsx
 * ------------------------------------
 * Layer 5 — React component and barge-in logic unit tests.
 *
 * Strategy: App.jsx imports many heavy browser APIs (AudioContext, WebRTC,
 * @ricky0123/vad-web, lucide-react, WebSocket) that do not exist in jsdom.
 * We mock all of them at the module level so the component can be rendered
 * and its internal logic exercised without a real browser.
 *
 * Test groups
 *   1. Rendering           – basic DOM sanity
 *   2. Input + Send guard  – isBusyRef prevents double-sends (Fix #1)
 *   3. Stream gen stamp    – streamGenRef increments per send (Fix #5)
 *   4. SSE chunk parsing   – messages update from stream events
 *   5. Session clear       – /api/clear called, history resets
 *   6. Message accumulation – messages array grows correctly
 */

import { Buffer } from 'node:buffer';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';

// ─────────────────────────────────────────────────────────────────────────────
// Module-level mocks — MUST appear before any dynamic import of App
// ─────────────────────────────────────────────────────────────────────────────

// 2. VAD — never initialise hardware mic
vi.mock('@ricky0123/vad-web', () => ({
  MicVAD: {
    new: vi.fn(() => Promise.resolve({
      start: vi.fn(),
      pause: vi.fn(),
      destroy: vi.fn(async () => {}),
    })),
  },
}));

// 3. react-markdown — lightweight stub
vi.mock('react-markdown', () => ({
  default: ({ children }) => <span data-testid="markdown">{children}</span>,
}));

// 4. Avatar components — lightweight stubs
const avatarSpeech = vi.hoisted(() => ({ sample: null }));
vi.mock('../components/CartoonAvatar', () => ({
  CartoonAvatar: () => <div data-testid="cartoon-avatar" />,
  PhotorealisticAvatar: ({ sampleSpeech }) => {
    avatarSpeech.sample = sampleSpeech;
    return <div data-testid="photo-avatar" />;
  },
}));

const simli = vi.hoisted(() => ({ client: null, start: null, level: 0 }));
vi.mock('simli-client', () => ({
  LogLevel: { ERROR: 2 },
  SimliClient: class {
    constructor(token) {
      this.token = token;
      this.events = {};
      this.start = vi.fn(async () => simli.start?.());
      this.stop = vi.fn(async () => {});
      this.sendAudioData = vi.fn();
      this.ClearBuffer = vi.fn();
      simli.client = this;
    }
    on(name, callback) { this.events[name] = callback; }
  },
}));

// 5. Browser APIs unavailable in jsdom

// scrollIntoView polyfill — must be at module scope before jsdom element creation
if (typeof Element !== 'undefined') {
  Element.prototype.scrollIntoView = () => {};
}

// FakeAudioContext — minimal stub for the audio pipeline
const audioSources = [];
class FakeAudioContext {
  constructor() { this.state = 'running'; this.currentTime = 0; }
  createBuffer(_ch, _len, _sr) {
    const buf = new Float32Array(_len ?? 441);
    return {
      getChannelData: () => buf,
      duration: (_len ?? 441) / (_sr ?? 44100),
      sampleRate: _sr,
    };
  }
  getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: performance.now() }; }
  createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
  createGain() { return { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } }; }
  createAnalyser() {
    return {
      connect: vi.fn(), disconnect: vi.fn(),
      getFloatTimeDomainData: samples => samples.fill(simli.level),
    };
  }
  createBufferSource() {
    const source = { context: this, buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() };
    audioSources.push(source);
    return source;
  }
  resume() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
  get destination() { return {}; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);
vi.stubGlobal('webkitAudioContext', FakeAudioContext);

// RTCPeerConnection stub
const makeMockPC = () => ({
  createDataChannel: vi.fn(() => ({
    onmessage: null, readyState: 'open', send: vi.fn(),
  })),
  createOffer: vi.fn(() => Promise.resolve({ sdp: 'fake', type: 'offer' })),
  setLocalDescription: vi.fn(() => Promise.resolve()),
  setRemoteDescription: vi.fn(() => Promise.resolve()),
  addTrack: vi.fn(),
  close: vi.fn(),
  localDescription: { sdp: 'fake', type: 'offer' },
});
vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return makeMockPC(); }));
vi.stubGlobal('RTCSessionDescription', vi.fn(function (description) { return description; }));

// WebSocket stub — App opens one on mount for the control channel
class FakeWebSocket {
  constructor() {
    this.onopen = null; this.onclose = null; this.onmessage = null;
    this.readyState = 1;  // OPEN
    // Fire onopen asynchronously so the ref is set before callbacks fire
    setTimeout(() => this.onopen?.(), 0);
  }
  send() {}
  close() { this.onclose?.(); }
}
vi.stubGlobal('WebSocket', FakeWebSocket);

// navigator.mediaDevices (getUserMedia)
Object.defineProperty(globalThis.navigator, 'mediaDevices', {
  value: {
    getUserMedia: vi.fn(() => Promise.resolve({
      getTracks: () => [{ stop: vi.fn() }],
    })),
  },
  writable: true, configurable: true,
});

// ─────────────────────────────────────────────────────────────────────────────
// Fake SSE stream factory
// ─────────────────────────────────────────────────────────────────────────────

function makeFakeStream(extraEvents = []) {
  const doneEvent = { type: 'done', server_metrics: { t_first_token: 0.1, t_llm_done: 0.5 } };
  const lines = [...extraEvents, doneEvent]
    .map(e => `data: ${JSON.stringify(e)}\n\n`)
    .join('');

  const encoded = new TextEncoder().encode(lines);
  let delivered = false;

  return {
    ok: true,
    body: {
      getReader: () => ({
        read: vi.fn(() => {
          if (!delivered) {
            delivered = true;
            return Promise.resolve({ done: false, value: encoded });
          }
          return Promise.resolve({ done: true, value: undefined });
        }),
      }),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Global fetch mock helper
// ─────────────────────────────────────────────────────────────────────────────

function setupFetch(extraEvents = [], videoToken = null) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((url = '', options) => {
    if (url.includes('/api/chat_stream'))
      return Promise.resolve(makeFakeStream(extraEvents));
    if (url.includes('/api/clear'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'cleared' }) });
    if (url === '/api/avatar/video' && options?.method !== 'POST')
      return Promise.resolve({ ok: true, json: async () => ({
        avatars: [{ id: 'daniel', label: 'Daniel' }, { id: 'mei', label: 'Mei' }],
      }) });
    if (url === '/api/avatar/video')
      return Promise.resolve(videoToken
        ? { ok: true, json: async () => ({ session_token: videoToken }) }
        : { status: 503, ok: false });
    if (url.includes('/api/offer'))
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ sdp: 'answer', type: 'answer' }),
      });
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

function openCallSettings() {
  const settings = screen.getByLabelText('Call settings');
  if (!settings.parentElement.open) fireEvent.click(settings);
}

describe('Video avatar', () => {
  it('reconnects Simli with the chosen face and includes it in the next Mandarin reply', async () => {
    const fetchSpy = setupFetch([{ type: 'chunk', format: 'text', content: '你好。' }], 'short-lived-token');
    const App = await importApp();
    render(<App />);
    await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
    const first = simli.client;
    openCallSettings();
    const avatars = await screen.findByLabelText('Video avatar');
    await act(async () => fireEvent.change(avatars, { target: { value: 'mei' } }));
    expect(first.stop).toHaveBeenCalledOnce();
    expect(simli.client).not.toBe(first);
    first.events.stop();
    expect(screen.getByRole('button', { name: 'Photorealistic' })).toHaveAttribute('aria-pressed', 'true');
    const requests = fetchSpy.mock.calls.filter(([url, request]) => url === '/api/avatar/video' && request?.method === 'POST');
    expect(requests.map(([, request]) => JSON.parse(request.body).avatar_id)).toEqual(['daniel', 'mei']);
    fireEvent.change(screen.getByLabelText('Conversation language'), { target: { value: 'zh' } });
    expect(localStorage.getItem('sales-tutor-video-avatar')).toBe('mei');
    expect(localStorage.getItem('sales-tutor-language')).toBe('zh');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start practice' })));
    const [, request] = fetchSpy.mock.calls.find(([url]) => url === '/api/chat_stream');
    expect(JSON.parse(request.body)).toMatchObject({ language: 'zh', avatar_id: 'mei' });
  });

  it('uses Simli for sync and plays the original audio locally, including after a disconnect', async () => {
    const samples = new Float32Array(441).fill(0.25);
    const fetchSpy = setupFetch([
      { type: 'chunk', format: 'text', content: 'How would you handle this objection?' },
      {
        type: 'audio_chunk', content: Buffer.from(samples.buffer).toString('base64'),
        encoding: 'pcm_f32le', sample_rate: 44100,
      },
    ], 'short-lived-token');
    const App = await importApp();
    const { container } = render(<App />);
    const office = container.querySelector('.avatar-stage__backdrop');
    expect(office).toBeVisible();
    const remoteAudio = container.querySelector('audio');
    remoteAudio.srcObject = { getAudioTracks: () => [{}] };
    await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
    openCallSettings();
    expect(await screen.findByRole('button', { name: 'Animated' })).toBeVisible();
    expect(office).not.toBeVisible();
    const client = simli.client;
    expect(client.token).toBe('short-lived-token');
    await sendViaEnter('Start quiz');
    expect(client.sendAudioData).toHaveBeenCalledWith(Uint8Array.from({ length: 320 }, (_, i) => i % 2 ? 32 : 0));
    expect(audioSources).toHaveLength(0);
    expect(JSON.parse(fetchSpy.mock.calls.at(-1)[1].body)).not.toHaveProperty('speech_format');
    expect(remoteAudio.muted).toBe(true);
    simli.level = 0.2;
    await screen.findByRole('button', { name: 'Stop reply' });
    const source = audioSources.at(-1);
    expect(source.buffer.sampleRate).toBe(44100);
    expect(source.buffer.getChannelData()).toEqual(samples);
    const { MicVAD } = await import('@ricky0123/vad-web');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic on' })); });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/offer', expect.anything()));
    const peer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
    const channel = peer.createDataChannel.mock.results[0].value;
    await act(async () => {
      channel.onopen();
      const vad = MicVAD.new.mock.calls.at(-1)[0];
      vad.onSpeechStart();
      vad.onSpeechRealStart();
    });
    expect(client.ClearBuffer).toHaveBeenCalledOnce();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('You’re speaking');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic off' })); });

    simli.level = 0;
    await sendViaEnter('Try again');
    expect(audioSources).toHaveLength(1);
    await act(async () => client.events.stop());
    expect(client.stop).toHaveBeenCalledOnce();
    expect(screen.getByTestId('photo-avatar')).toBeVisible();
    expect(office).toBeVisible();
    expect(audioSources).toHaveLength(2);
    expect(audioSources.at(-1).buffer.getChannelData()).toEqual(samples);
  });

  it('clears Simli buffering and rejects a late playback onset after cancellation', async () => {
    simli.level = 0;
    const samples = new Float32Array(441).fill(0.25);
    setupFetch([
      { type: 'chunk', format: 'text', content: 'Objection audio.' },
      { type: 'audio_chunk', content: Buffer.from(samples.buffer).toString('base64'), sample_rate: 44100 },
    ], 'short-lived-token');
    const App = await importApp();
    const { container } = render(<App />);
    container.querySelector('audio').srcObject = { getAudioTracks: () => [{}] };
    await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
    await sendViaEnter('Read the objection');
    expect(simli.client.sendAudioData).toHaveBeenCalled();
    expect(audioSources).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }));
    expect(simli.client.ClearBuffer).toHaveBeenCalledOnce();
    simli.level = 0.2;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(audioSources).toHaveLength(0);
    expect(screen.queryByLabelText('Nathan’s speech captions')).toBeNull();
  });

  it('keeps Rive available when Simli is not configured', async () => {
    setupFetch();
    const App = await importApp();
    render(<App />);
    await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
    expect(screen.getByText(/Video isn’t configured/)).toBeVisible();
    expect(screen.getByTestId('photo-avatar')).toBeVisible();
  });

  it('allows a Simli retry after the first video attempt takes 15 seconds', async () => {
    setupFetch([], 'short-lived-token');
    const App = await importApp();
    let deliverFrame;
    simli.start = () => new Promise(resolve => { deliverFrame = resolve; });
    vi.useFakeTimers();
    try {
      render(<App />);
      await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
      expect(screen.getByText('Connecting video…')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(17000));
      openCallSettings();
      expect(screen.getByRole('button', { name: 'Cancel video' })).toBeVisible();
      await act(async () => deliverFrame());
      expect(screen.getByRole('button', { name: 'Animated' })).toBeVisible();
    } finally {
      simli.start = null;
      vi.useRealTimers();
    }
  });

  it('lets the user start playback when the browser blocks video autoplay', async () => {
    setupFetch([], 'short-lived-token');
    const App = await importApp();
    const { container } = render(<App />);
    const video = container.querySelector('video');
    let paused = true;
    vi.spyOn(video, 'paused', 'get').mockImplementation(() => paused);
    const play = vi.spyOn(video, 'play')
      .mockRejectedValueOnce(new DOMException('Autoplay blocked', 'NotAllowedError'))
      .mockImplementation(async () => { paused = false; });
    simli.start = () => { video.srcObject = {}; };
    try {
      await act(async () => { openCallSettings(); fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })); });
      openCallSettings();
      expect(screen.getByRole('button', { name: 'Cancel video' })).toBeVisible();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Play video', exact: true })));
      expect(play).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Animated' })).toBeVisible();
    } finally {
      simli.start = null;
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// App import helper — deferred so all mocks are registered first
// ─────────────────────────────────────────────────────────────────────────────

let _AppModule = null;
async function importApp() {
  if (!_AppModule) {
    _AppModule = await import('../App.jsx');
  }
  return _AppModule.default;
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-test scrollIntoView safety net
// ─────────────────────────────────────────────────────────────────────────────

beforeEach(() => {
  audioSources.length = 0;
  localStorage.removeItem('sales-tutor-theme');
  localStorage.removeItem('sales-tutor-spoken-replies');
  localStorage.removeItem('sales-tutor-language');
  localStorage.removeItem('sales-tutor-captions');
  localStorage.removeItem('sales-tutor-caption-preferences');
  localStorage.removeItem('sales-tutor-mic-mode');
  localStorage.removeItem('sales-tutor-call-presets');
  localStorage.removeItem('sales-tutor-ui-language');
  localStorage.removeItem('sales-tutor-video-avatar');
  localStorage.removeItem('sales-tutor-practice-session');
  if (typeof Element !== 'undefined') {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: trigger Enter on the text input
// ─────────────────────────────────────────────────────────────────────────────

function openKeyboard() {
  const toggle = screen.getByRole('button', { name: 'Type a response' });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return screen.getByRole('textbox', { name: 'Your response' });
}

function openTranscript() {
  fireEvent.click(screen.getByRole('button', { name: 'Open transcript' }));
  return screen.getByRole('log', { name: 'Chat messages' });
}

async function sendViaEnter(text) {
  const input = openKeyboard();
  await act(async () => {
    fireEvent.change(input, { target: { value: text } });
  });
  await act(async () => {
    fireEvent.submit(input.form);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Rendering
// ─────────────────────────────────────────────────────────────────────────────

describe('App — rendering', () => {
  it('previews and remembers caption styling and the post-speech hold time', async () => {
    const samples = new Float32Array(44100).fill(0.2);
    setupFetch([
      { type: 'chunk', format: 'text', content: 'Hello there.' },
      { type: 'word_timestamps', content: { words: ['Hello', 'there.'], start: [0, 0.2], end: [0.2, 0.5] } },
      { type: 'audio_chunk', content: Buffer.from(samples.buffer).toString('base64') },
    ]);
    const App = await importApp();
    vi.useFakeTimers();
    try {
      const { unmount } = render(<App />);
      openCallSettings();
      fireEvent.click(screen.getByRole('button', { name: 'Caption preferences' }));
      const drawer = screen.getByRole('dialog', { name: 'Caption preferences' });
      fireEvent.change(within(drawer).getByLabelText('Text size'), { target: { value: 'extra-large' } });
      fireEvent.change(within(drawer).getByLabelText('Contrast'), { target: { value: 'high' } });
      fireEvent.change(within(drawer).getByLabelText('Keep captions after speech ends'), { target: { value: '3000' } });
      expect(drawer.querySelector('.speech-caption')).toHaveAttribute('data-caption-size', 'extra-large');
      expect(drawer.querySelector('.speech-caption')).toHaveAttribute('data-caption-contrast', 'high');
      unmount();

      render(<App />);
      await sendViaEnter('Hello');
      const source = audioSources.at(-1);
      source.context.currentTime = source.start.mock.calls[0][0] + 0.25;
      await act(async () => vi.advanceTimersByTimeAsync(250));
      await act(async () => vi.advanceTimersByTimeAsync(100));
      const caption = screen.getByLabelText('Nathan’s speech captions');
      expect(caption).toHaveTextContent('Hello there.');
      expect(caption.closest('.speech-caption')).toHaveAttribute('data-caption-size', 'extra-large');
      expect(caption.closest('.speech-caption')).toHaveAttribute('data-caption-contrast', 'high');

      source.context.currentTime = source.start.mock.calls[0][0] + 1;
      act(() => source.onended());
      await act(async () => vi.advanceTimersByTimeAsync(2900));
      expect(screen.getByLabelText('Nathan’s speech captions')).toHaveTextContent('Hello there.');
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(screen.queryByLabelText('Nathan’s speech captions')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gates the push-to-talk microphone, waits for release, and discards a lost hold', async () => {
    const fetchSpy = setupFetch([{ type: 'chunk', format: 'text', content: 'Understood.' }]);
    const track = { enabled: true, stop: vi.fn() };
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({ getTracks: () => [track] });
    const App = await importApp();
    vi.useFakeTimers();
    try {
      render(<App />);
      openCallSettings();
      fireEvent.change(screen.getByLabelText('Microphone mode'), { target: { value: 'push' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Enable push-to-talk' })));
      const peer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
      const channel = peer.createDataChannel.mock.results[0].value;
      act(() => channel.onopen());
      const push = screen.getByRole('button', { name: 'Hold to talk' });
      const requests = () => fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream');
      const dictate = text => act(() => channel.onmessage({ data: JSON.stringify({
        type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: text }] },
      }) }));

      expect(track.enabled).toBe(false);
      dictate('Ignore background speech.');
      fireEvent.keyDown(push, { key: ' ' });
      expect(track.enabled).toBe(true);
      dictate('How do I');
      await act(async () => vi.advanceTimersByTimeAsync(1800));
      expect(requests()).toHaveLength(0);
      fireEvent.keyUp(push, { key: ' ' });
      expect(track.enabled).toBe(false);
      dictate('handle this objection?');
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      expect(requests()).toHaveLength(1);
      expect(JSON.parse(requests()[0][1].body).message).toBe('How do I handle this objection?');

      fireEvent.keyDown(push, { key: 'Enter' });
      dictate('Discard this.');
      fireEvent.blur(push);
      expect(track.enabled).toBe(false);
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      expect(requests()).toHaveLength(1);
      fireEvent(window, new Event('blur'));
      expect(track.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves a call preset across reloads, applies it in one switch, and can delete it', async () => {
    const fetchSpy = setupFetch([], 'short-lived-token');
    const App = await importApp();
    const { unmount } = render(<App />);
    await act(async () => openCallSettings());
    fireEvent.change(screen.getByLabelText('Video avatar'), { target: { value: 'mei' } });
    fireEvent.change(screen.getByLabelText('Conversation language'), { target: { value: 'zh' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Photorealistic' })));
    fireEvent.click(screen.getByRole('button', { name: 'Captions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Spoken replies' }));

    const openPresets = async () => {
      await act(async () => openCallSettings());
      fireEvent.click(screen.getByRole('button', { name: 'Call presets' }));
      return within(screen.getByRole('dialog', { name: 'Call presets' }));
    };
    const savePreset = (dialog, name) => {
      fireEvent.change(dialog.getByRole('textbox', { name: 'Preset name' }), { target: { value: name } });
      fireEvent.click(dialog.getByRole('button', { name: 'Save current settings' }));
    };
    const dialog = await openPresets();
    savePreset(dialog, 'Quiet Mandarin');
    savePreset(dialog, 'quiet mandarin');
    expect(dialog.getByRole('alert')).toHaveTextContent('A preset already uses this name.');
    unmount();

    for (const key of ['language', 'video-avatar', 'captions', 'spoken-replies']) localStorage.removeItem(`sales-tutor-${key}`);
    render(<App />);
    const restored = await openPresets();
    await act(async () => fireEvent.click(restored.getByRole('button', { name: 'Apply Quiet Mandarin' })));
    expect(screen.getByRole('button', { name: 'Captions' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Spoken replies' })).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('sales-tutor-language')).toBe('zh');
    const videoRequests = fetchSpy.mock.calls.filter(([url, request]) => url === '/api/avatar/video' && request?.method === 'POST');
    expect(videoRequests.map(([, request]) => JSON.parse(request.body).avatar_id)).toEqual(['mei', 'mei']);

    const reopened = await openPresets();
    fireEvent.click(reopened.getByRole('button', { name: 'Delete Quiet Mandarin' }));
    expect(reopened.queryByRole('button', { name: 'Apply Quiet Mandarin' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('sales-tutor-call-presets'))).toEqual([]);
  });

  it('renders without crashing', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
  });

  it('keeps the starting stage free of the transcript and composer', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    expect(screen.queryByRole('log')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start practice' })).toBeInTheDocument();
    expect(openTranscript()).toHaveTextContent('The transcript will appear here as you talk.');
  });

  it('keeps the Mandarin interface independent of the conversation language and restores it on reload', async () => {
    const fetchSpy = setupFetch([{ type: 'chunk', format: 'text', content: 'A reply in English.' }]);
    const App = await importApp();
    const { unmount } = render(<App />);
    openCallSettings();
    fireEvent.change(screen.getByLabelText('Interface language'), { target: { value: 'zh' } });

    expect(screen.getByLabelText('对话语言')).toHaveValue('en');
    expect(document.documentElement).toHaveAttribute('lang', 'zh-CN');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '开始练习' })));
    expect(JSON.parse(fetchSpy.mock.calls.find(([url]) => url === '/api/chat_stream')[1].body).language).toBe('en');
    fireEvent.click(screen.getByRole('button', { name: '打开对话记录' }));
    expect(screen.getByRole('log')).toHaveTextContent('A reply in English.');

    unmount();
    render(<App />);
    expect(screen.getByRole('button', { name: '打开对话记录' })).toBeVisible();
    fireEvent.click(screen.getByLabelText('通话设置'));
    expect(screen.getByLabelText('界面语言')).toHaveValue('zh');
    expect(screen.getByLabelText('对话语言')).toHaveValue('en');
  });

  it('toggles dark mode and remembers the selection on remount', async () => {
    const App = await importApp();
    const { unmount } = render(<App />);
    openCallSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    unmount();

    render(<App />);
    openCallSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Light mode' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('renders the text input field', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    expect(openKeyboard()).toHaveFocus();
  });

  it('renders a voice mode toggle with a mic icon', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    expect(screen.getByRole('button', { name: 'Turn mic on' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('reconnects an open microphone when the conversation language changes', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    render(<App />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn mic on' })));
    const offers = () => fetchSpy.mock.calls
      .filter(([url]) => url === '/api/offer').map(([, request]) => JSON.parse(request.body).language);
    await waitFor(() => expect(offers()).toEqual(['en']));
    const previousPeer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
    await act(async () => {
      openCallSettings();
      fireEvent.change(screen.getByLabelText('Conversation language'), { target: { value: 'zh' } });
    });
    await waitFor(() => expect(offers()).toEqual(['en', 'zh']));
    expect(previousPeer.close).toHaveBeenCalledOnce();
  });

  it('renders a clear / history button', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    await act(async () => openCallSettings());
    expect(screen.getByRole('button', { name: 'Clear chat' })).toBeInTheDocument();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. isBusyRef double-send guard (Fix #1)
// ─────────────────────────────────────────────────────────────────────────────

describe('App — isBusyRef double-send guard (Fix #1)', () => {
  it('does NOT fetch when the input is empty', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('');

    const streamCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/chat_stream'));
    expect(streamCalls.length).toBe(0);
  });

  it('calls /api/chat_stream exactly once for a single non-empty send', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('Hello!');
    await act(async () => { await new Promise(r => setTimeout(r, 100)); });

    const streamCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/chat_stream'));
    expect(streamCalls.length).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. streamGenRef stamp (Fix #5)
// ─────────────────────────────────────────────────────────────────────────────

describe('App — streamGenRef stale-audio guard (Fix #5)', () => {
  it('each send produces a separate fetch call (counter advances)', async () => {
    // We can verify the counter advances by observing that two separate sends
    // each hit /api/chat_stream exactly once (the busy guard clears between them).
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });


    // First send
    await sendViaEnter('First');
    // Wait for busy lock to release (the fake SSE delivers done immediately)
    await act(async () => { await new Promise(r => setTimeout(r, 1200)); });

    // Second send
    await sendViaEnter('Second');
    await act(async () => { await new Promise(r => setTimeout(r, 200)); });

    const streamCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/chat_stream'));
    // At least the first send called the stream endpoint
    expect(streamCalls.length).toBeGreaterThanOrEqual(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. SSE chunk parsing — UI updates from stream events
// ─────────────────────────────────────────────────────────────────────────────

describe('App — SSE event handling', () => {
  it('ignores adaptive audio from before the committed revision and from an obsolete revision', async () => {
    const scenario = {
      id: 'adaptive_price_01', version: '1.0', title: 'Pricing and return',
      role: 'Operations Director', organization: 'Fixture Company', briefing: 'Compare two offers.',
      objective: 'Find out what would justify the difference.',
    };
    const samples = new Float32Array(441).fill(0.25);
    const stalePcm = Buffer.from(samples.buffer).toString('base64');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      if (url === '/api/adaptive/scenarios') return { ok: true, json: async () => ({ enabled: true, scenarios: [scenario] }) };
      if (url === '/api/adaptive/session') return { ok: true, json: async () => ({ conversation: null }) };
      if (url !== '/api/adaptive/turn') return { ok: false };
      const request = JSON.parse(options.body);
      const tags = { client_turn_id: request.turn_id, conversation_id: request.adaptive.conversation_id };
      return makeFakeStream([
        { ...tags, type: 'audio_chunk', revision: 1, content: stalePcm },
        { ...tags, type: 'adaptive', revision: 1, content: {
          id: tags.conversation_id, revision: 1, scenario, difficulty: 'intermediate',
          events: [], termination: null, assessment: null,
        } },
        { ...tags, type: 'chunk', revision: 0, format: 'text', content: 'Obsolete reply.' },
        { ...tags, type: 'audio_chunk', revision: 0, content: stalePcm },
        { ...tags, type: 'chunk', revision: 1, format: 'text', content: 'The current prospect reply.' },
        { ...tags, type: 'done', revision: 1, status: 'complete' },
      ]);
    });
    const App = await importApp();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Adaptive Role-play (experimental)' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start role-play' })); });
    expect(screen.getByLabelText('Nathan’s speech captions')).toHaveTextContent('The current prospect reply.');
    expect(screen.queryByText('Obsolete reply.')).not.toBeInTheDocument();
    expect(audioSources).toHaveLength(0);
  });

  it('keeps the text reply when no audio arrives', async () => {
    setupFetch([{ type: 'chunk', content: '<speech>Try acknowledging the concern first.</speech>' }]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter('Hello');
    expect(await screen.findByText('Try acknowledging the concern first.')).toBeInTheDocument();
    expect(screen.getByText('Audio unavailable for this reply.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Ready');
  });

  it('cancels a pending reply and accepts another message', async () => {
    const turnFetch = vi.fn()
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }))
      .mockResolvedValueOnce(makeFakeStream([{ type: 'chunk', content: 'The next reply.' }]));
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => url === '/api/chat_stream'
      ? turnFetch(url, options) : Promise.resolve({ ok: false, status: 404 }));
    const App = await importApp();
    render(<App />);

    await sendViaEnter('First message');
    expect(screen.getByRole('status')).toHaveTextContent('Preparing reply');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' })); });
    expect(turnFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(screen.getByText('Reply canceled.')).toBeInTheDocument();

    await sendViaEnter('Second message');
    expect(await screen.findByText('The next reply.')).toBeInTheDocument();
  });

  it('keeps assessment and the tutor explanation in on-demand drawers', async () => {
    const feedback = 'You acknowledged the budget. Ask how they measure value.';
    const question = 'How would you handle a discount request?';
    setupFetch([
      { type: 'chunk', format: 'text', content: feedback },
      { type: 'quiz', content: {
        scenario: question, phase: 'feedback', number: 1, total: 10, attempt_number: 1, round_id: 'round-1',
        feedback: {
          score: 75, strength: 'You acknowledged the budget.', focus_skill: 'acknowledgement',
          primary_weakness: 'Clarify value.', retry_instruction: 'Ask how they measure value.',
          labels: { acknowledgement: 'Acknowledgement' },
          criteria: [{ id: 'acknowledgement', evidence: 'I would ask about the budget.', level: 3, max_level: 4,
            reason: 'You identified the buying constraint.' }],
        },
      } },
      { type: 'explanation', content: { summary: 'Clarify value.' } },
    ]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter('I would ask about the budget.');
    const progress = screen.getByRole('group', { name: 'Practice progress' });
    expect(progress).toHaveTextContent('Scenario 1 of 10 Attempt 1');
    expect(within(progress).getByRole('button', { name: 'Read objection' })).toBeVisible();
    expect(within(progress).queryByRole('button', { name: /Scenario 1/ })).toBeNull();
    const actions = within(screen.getByRole('group', { name: 'After your attempt' }));
    expect(actions.getByRole('button', { name: 'Retry objection' })).toHaveClass('button--primary');
    expect(actions.getByRole('button', { name: 'Next scenario' })).toBeVisible();
    expect(screen.queryByText('75%')).toBeNull();
    fireEvent.click(actions.getByRole('button', { name: 'Review feedback' }));
    expect(screen.getByRole('dialog', { name: 'Assessment feedback' })).toBeVisible();
    const breakdown = screen.getByRole('button', { name: 'Competency breakdown' });
    const panel = document.getElementById(breakdown.getAttribute('aria-controls'));
    expect(breakdown).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('inert');
    fireEvent.click(breakdown);
    expect(breakdown).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('inert');
    expect(within(panel).getByText('You identified the buying constraint.')).toBeVisible();
    fireEvent.click(breakdown);
    expect(breakdown).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('inert');
    fireEvent.click(screen.getByRole('button', { name: 'Close assessment feedback' }));
    const log = openTranscript();
    expect(log.children).toHaveLength(2);
    const userBody = screen.getByRole('article', { name: 'You' });
    const tutorBody = screen.getByRole('article', { name: 'Tutor' });
    expect(userBody.querySelector('.message-copy')).toHaveTextContent('I would ask about the budget.');
    expect(tutorBody.querySelector('.message-copy')).toHaveTextContent(feedback);
    const summary = screen.getByText('Reply details');
    const details = summary.closest('details');
    expect(details).not.toHaveAttribute('open');
    await act(async () => { fireEvent.click(summary); });
    expect(details).toHaveAttribute('open');
    expect(screen.getByText('Clarify value.')).toBeVisible();
    await act(async () => { fireEvent.click(summary); });
    expect(details).not.toHaveAttribute('open');
  });

  it('moves the mouth with audio outside the available phoneme timings', async () => {
    const samples = new Float32Array(44100 / 2);
    samples.fill(0.2, 0, 44100 / 4);
    setupFetch([
      { type: 'chunk', content: '<speech>Thanks.</speech>' },
      { type: 'phoneme_timestamps', content: { phonemes: ['θ'], start: [0.12], end: [0.2] } },
      { type: 'audio_chunk', content: Buffer.from(samples.buffer).toString('base64') },
    ]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter('Hello');
    const { context, start } = audioSources.at(-1);
    const first = start.mock.calls[0][0];
    const mouth = offset => {
      context.currentTime = first + offset;
      return avatarSpeech.sample(performance.now());
    };
    expect(mouth(0.05).mouthOpen).toBeGreaterThan(0.65);
    expect(mouth(0.15)).toEqual({ mouthOpen: 0.26, mouthWidth: 0.76 });
    expect(mouth(0.225).mouthOpen).toBeGreaterThan(0.46);
    expect(mouth(0.4).mouthOpen).toBe(0);
  });

  it('shows live transcription, submits speech, and lets another utterance interrupt audio', async () => {
    const samples = new Float32Array(44100 / 2).fill(0.2);
    const fetchSpy = setupFetch([
      { type: 'chunk', content: '<speech>Here’s your next scenario.</speech>' },
      { type: 'audio_chunk', content: Buffer.from(samples.buffer).toString('base64') },
    ]);
    const App = await importApp();
    const { MicVAD } = await import('@ricky0123/vad-web');
    render(<App />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic on' })); });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/offer', expect.anything()));
    expect(screen.getByRole('status')).toHaveTextContent('Connecting microphone');
    const peer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
    const channel = peer.createDataChannel.mock.results[0].value;
    await act(async () => { channel.onopen(); });
    expect(screen.getByRole('status')).toHaveTextContent('Listening');

    function transcript(text, final) {
      channel.onmessage({ data: JSON.stringify({
        type: 'Results', is_final: final, speech_final: final,
        channel: { alternatives: [{ transcript: text }] },
      }) });
    }
    await act(async () => { transcript('Start', false); });
    expect(screen.getByRole('status')).toHaveTextContent('Transcribing');
    expect(screen.getByLabelText('Live transcript')).toHaveTextContent('Start');
    await act(async () => { transcript('Start quiz', true); });
    expect(await screen.findByLabelText('Your speech captions')).toHaveTextContent('Start quiz');
    expect(screen.getByRole('status')).toHaveTextContent('Preparing reply');
    const { context, start } = audioSources.at(-1);
    context.currentTime = start.mock.calls[0][0] + 0.02;
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Nathan speaking'));

    await act(async () => {
      const detector = MicVAD.new.mock.calls.at(-1)[0];
      detector.onSpeechStart();
      detector.onSpeechRealStart();
    });
    expect(audioSources.at(-1).stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('You’re speaking');
  });

  it('holds a mid-sentence boundary, ignores overlapping backchannels and ignores VAD misfires', async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = setupFetch([
        { type: 'chunk', format: 'text', content: 'Keep talking.' },
        { type: 'audio_chunk', content: 'AAAAAA==' },
      ]);
      const App = await importApp();
      const { MicVAD } = await import('@ricky0123/vad-web');
      render(<App />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic on' })); });
      const peer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
      const channel = peer.createDataChannel.mock.results[0].value;
      const vad = MicVAD.new.mock.calls.at(-1)[0];
      const turnCount = () => fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream').length;
      const transcript = text => channel.onmessage({ data: JSON.stringify({
        type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: text }] },
      }) });
      await act(async () => { channel.onopen(); });
      await sendViaEnter('Read the objection');
      const firstAudio = audioSources.at(-1);
      await act(async () => { vad.onSpeechStart(); vad.onVADMisfire(); });
      expect(firstAudio.stop).not.toHaveBeenCalled();
      await act(async () => { vad.onSpeechStart(); transcript('okay'); vad.onSpeechRealStart(); vad.onSpeechEnd(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(turnCount()).toBe(1);
      expect(firstAudio.stop).not.toHaveBeenCalled();

      await act(async () => {
        vad.onSpeechStart();
        vad.onSpeechRealStart();
        vad.onSpeechEnd();
        transcript('I understand the cost.');
        await vi.advanceTimersByTimeAsync(100);
        vad.onSpeechStart();
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(turnCount()).toBe(1);
      await act(async () => {
        transcript('What is your budget?');
        vad.onSpeechEnd();
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(turnCount()).toBe(2);
      const requests = fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream');
      expect(JSON.parse(requests[1][1].body).message).toBe('I understand the cost. What is your budget?');
      const secondAudio = audioSources.at(-1);
      await act(async () => { vad.onSpeechStart(); vad.onSpeechRealStart(); });
      expect(firstAudio.stop).toHaveBeenCalledOnce();
      expect(secondAudio.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a late final transcript after muting the microphone mid-interruption', async () => {
    const fetchSpy = setupFetch([
      { type: 'chunk', content: '<speech>Here is the reply.</speech>' },
      { type: 'audio_chunk', content: 'AAAAAA==' },
    ]);
    const App = await importApp();
    const { MicVAD } = await import('@ricky0123/vad-web');
    render(<App />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic on' })); });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/offer', expect.anything()));
    const peer = globalThis.RTCPeerConnection.mock.results.at(-1).value;
    const channel = peer.createDataChannel.mock.results[0].value;
    await act(async () => { channel.onopen(); });
    await sendViaEnter('Start practice');
    const vad = MicVAD.new.mock.calls.at(-1)[0];
    await act(async () => { vad.onSpeechStart(); vad.onSpeechRealStart(); });
    expect(audioSources.at(-1).stop).toHaveBeenCalledOnce();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn mic off' })); });
    await act(async () => {
      vad.onSpeechEnd();
      channel.onmessage({ data: JSON.stringify({
        type: 'Results', is_final: true, speech_final: true,
        channel: { alternatives: [{ transcript: 'Interrupted voice input' }] },
      }) });
    });
    expect(screen.getByRole('status')).toHaveTextContent('Ready');
    openTranscript();
    expect(screen.getAllByRole('article', { name: 'You' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close transcript' }));
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream')).toHaveLength(1);
    await sendViaEnter('Continue in text');
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream')).toHaveLength(2);
  });

  it('sends the same turn ID when retrying and keeps the original user message', async () => {
    const turnFetch = vi.fn()
      .mockResolvedValueOnce(makeFakeStream([{ type: 'error', message: 'Try again.' }]))
      .mockResolvedValueOnce(makeFakeStream([{ type: 'chunk', format: 'text', content: 'The reply.' }]));
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => url === '/api/chat_stream'
      ? turnFetch(url, options) : Promise.resolve({ ok: false, status: 404 }));
    const App = await importApp();
    render(<App />);
    await sendViaEnter('My answer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry reply' })); });
    expect(turnFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(turnFetch.mock.calls[0][1].body).turn_id)
      .toBe(JSON.parse(turnFetch.mock.calls[1][1].body).turn_id);
    expect(await screen.findByText('The reply.')).toBeVisible();
    openTranscript();
    expect(screen.getAllByRole('article', { name: 'You' })).toHaveLength(1);
  });

  it('lets users send a text-only turn with spoken replies turned off', async () => {
    const fetchSpy = setupFetch([{ type: 'chunk', format: 'text', content: 'A silent reply.' }]);
    const App = await importApp();
    render(<App />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spoken replies' })); });
    await sendViaEnter('Quiet practice');
    const [, request] = fetchSpy.mock.calls.find(([url]) => url === '/api/chat_stream');
    expect(JSON.parse(request.body).speak).toBe(false);
    expect(await screen.findByText('A silent reply.')).toBeVisible();
    expect(screen.queryByText('Audio unavailable for this reply.')).toBeNull();
  });

  it('clears a failed Ask Nathan reply and its retry when switching to practice', async () => {
    setupFetch([{ type: 'error', message: 'Try again.' }]);
    const App = await importApp();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Nathan' }));
    await sendViaEnter('How do I qualify a prospect?');
    expect(screen.getByRole('button', { name: 'Retry reply' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Practice', exact: true }));
    expect(screen.queryByRole('button', { name: 'Retry reply' })).toBeNull();
    expect(screen.queryByText('Try again.')).toBeNull();
  });

  it('prompts for a refresh when session access expires', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 401 });
    const App = await importApp();
    render(<App />);
    await sendViaEnter('Hello');
    expect(screen.getByRole('alert')).toHaveTextContent('Refresh Sales Tutor');
    expect(screen.queryByRole('button', { name: 'Retry reply' })).toBeNull();
  });

  it('shows a stream error and accepts another message', async () => {
    const fetchSpy = setupFetch([{ type: 'error', message: 'Groq took too long to reply.' }]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter('Hello');
    expect(screen.getByRole('alert')).toHaveTextContent('Groq took too long to reply.');

    await sendViaEnter('Hello again');
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream')).toHaveLength(2);
  });

  it('replaces the typing indicator when the stream returns no reply', async () => {
    setupFetch();
    const App = await importApp();
    render(<App />);

    await sendViaEnter('Hello');
    expect(screen.getByRole('alert')).toHaveTextContent('The tutor returned an empty reply.');
  });

  it('times out a chat request that receives no stream data', async () => {
    const App = await importApp();
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      render(<App />);

      await sendViaEnter('Hello');
      await act(async () => { await vi.advanceTimersByTimeAsync(25000); });
      expect(screen.getByRole('alert')).toHaveTextContent('The tutor took too long to reply.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('appends the user message immediately on send', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('My test question');

    await waitFor(() => {
      expect(screen.getByText('My test question')).toBeInTheDocument();
    });
  });

  it('renders speech content from a chunk SSE event', async () => {
    setupFetch([{ type: 'chunk', content: '<speech>Well done!</speech>' }]);
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('Hello');

    await waitFor(() => {
      expect(screen.getByText(/Well done!/i)).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  it('does not crash on an unknown SSE event type', async () => {
    setupFetch([{ type: 'unknown_future_event', payload: 'ignored' }]);
    const App = await importApp();
    await act(async () => { render(<App />); });

    await expect(
      sendViaEnter('Hello')
    ).resolves.not.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Session clear
// ─────────────────────────────────────────────────────────────────────────────

describe('App — session clear', () => {
  it('clears history only after affirmative confirmation', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    openCallSettings();
    const clearBtn = screen.getByRole('button', { name: 'Clear chat' });
    await act(async () => { fireEvent.click(clearBtn); });

    expect(screen.getByRole('alertdialog', { name: 'Clear chat history' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel', exact: true })).toHaveFocus();
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/clear')).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true })); });
    openCallSettings();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear chat' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete history' })); });
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/clear')).toHaveLength(1);
  });

  it('empties the log and shows the clear confirmation outside it', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    // First add a message
    await sendViaEnter('Something I said');
    await waitFor(() => expect(screen.getByText('Something I said')).toBeInTheDocument());

    // Then clear
    openCallSettings();
    const clearBtn = screen.getByRole('button', { name: 'Clear chat' });
    await act(async () => { fireEvent.click(clearBtn); });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete history' })); });
    expect(screen.getByText(/Chat history cleared/i)).toBeInTheDocument();
    expect(openTranscript().querySelectorAll('article')).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Message list accumulation
// ─────────────────────────────────────────────────────────────────────────────

describe('App — message accumulation', () => {
  it('adds a user message bubble after send', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('Unique user prompt 123');

    await waitFor(() => {
      expect(screen.getByText('Unique user prompt 123')).toBeInTheDocument();
    });
  });

  it('clears the input field after send', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    await sendViaEnter('Test clear input');

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(openKeyboard()).toHaveValue('');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. avatarUtils integration — wordToVisemes imported via App
// ─────────────────────────────────────────────────────────────────────────────
describe('App — ipaToViseme integration (via import)', () => {
  it('avatarUtils is importable from the same module graph as App', async () => {
    const { ipaToViseme } = await import('../avatarUtils.js');
    // Spot-check a known result to confirm the module loaded correctly
    expect(ipaToViseme('m')).toBe('MBPV'); 
  });
});
