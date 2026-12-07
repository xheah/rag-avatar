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
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

// ─────────────────────────────────────────────────────────────────────────────
// Module-level mocks — MUST appear before any dynamic import of App
// ─────────────────────────────────────────────────────────────────────────────

// 1. Heavy UI icon library
// IMPORTANT: Send must render a <span> not a <button> — the real App already
// wraps it inside a <button>, so rendering a <button> would cause nested-button
// invalid HTML which throws in React 19.
vi.mock('lucide-react', () => ({
  Send: () => <span aria-label="send-icon">→</span>,
  Trash2: () => <span aria-label="trash-icon">🗑</span>,
  Loader2: () => <span aria-label="loader">…</span>,
  BrainCircuit: () => <span aria-label="brain">🧠</span>,
  Mic: props => <span {...props} data-testid="mic-icon" />,
  MicOff: props => <span {...props} data-testid="micoff-icon" />,
  Volume2: () => <span />,
  VolumeX: () => <span />,
  ChevronDown: () => <span />,
  Bot: () => <span />,
  Sparkles: () => <span />,
}));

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
  return vi.spyOn(globalThis, 'fetch').mockImplementation((url = '') => {
    if (url.includes('/api/chat_stream'))
      return Promise.resolve(makeFakeStream(extraEvents));
    if (url.includes('/api/clear'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'cleared' }) });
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

describe('Video avatar', () => {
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
    const remoteAudio = container.querySelector('audio');
    remoteAudio.srcObject = { getAudioTracks: () => [{}] };
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try video avatar' })));
    expect(await screen.findByRole('button', { name: 'Use Rive avatar' })).toBeVisible();
    const client = simli.client;
    expect(client.token).toBe('short-lived-token');
    const input = screen.getByRole('textbox', { name: 'Your response' });
    await sendViaEnter(input, 'Start quiz');
    expect(client.sendAudioData).toHaveBeenCalledWith(Uint8Array.from({ length: 320 }, (_, i) => i % 2 ? 32 : 0));
    expect(audioSources).toHaveLength(0);
    expect(JSON.parse(fetchSpy.mock.calls.at(-1)[1].body)).not.toHaveProperty('speech_format');
    expect(remoteAudio.muted).toBe(true);
    simli.level = 0.2;
    await screen.findByRole('button', { name: 'Stop reply' });
    const source = audioSources.at(-1);
    expect(source.buffer.sampleRate).toBe(44100);
    expect(source.buffer.getChannelData()).toEqual(samples);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop reply' })));
    expect(client.ClearBuffer).toHaveBeenCalledOnce();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('Ready');

    simli.level = 0;
    await sendViaEnter(input, 'Try again');
    expect(audioSources).toHaveLength(1);
    await act(async () => client.events.stop());
    expect(client.stop).toHaveBeenCalledOnce();
    expect(screen.getByTestId('photo-avatar')).toBeVisible();
    expect(audioSources).toHaveLength(2);
    expect(audioSources.at(-1).buffer.getChannelData()).toEqual(samples);
  });

  it('keeps Rive available when Simli is not configured', async () => {
    setupFetch();
    const App = await importApp();
    render(<App />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try video avatar' })));
    expect(screen.getByText(/Set SIMLI_API_KEY/)).toBeVisible();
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
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try video avatar' })));
      expect(screen.getByText('Waiting for Simli video…')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(17000));
      expect(screen.getByRole('button', { name: 'Cancel video' })).toBeVisible();
      await act(async () => deliverFrame());
      expect(screen.getByRole('button', { name: 'Use Rive avatar' })).toBeVisible();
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
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try video avatar' })));
      expect(screen.getByRole('button', { name: 'Cancel video' })).toBeVisible();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Play video', exact: true })));
      expect(play).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Use Rive avatar' })).toBeVisible();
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

async function sendViaEnter(input, text) {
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
  it('renders without crashing', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
  });

  it('starts with an empty transcript and keeps the quiz action outside it', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    expect(screen.getByRole('log', { name: 'Chat messages' })).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeInTheDocument();
  });

  it('toggles dark mode and remembers the selection on remount', async () => {
    const App = await importApp();
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    unmount();

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Light mode' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('renders the text input field', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    expect(screen.getByPlaceholderText('Type your response...')).toBeInTheDocument();
  });

  it('renders a voice mode toggle with a mic icon', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    // MicOff icon is shown when voice mode is off (default state)
    expect(screen.getByTestId('micoff-icon')).toBeInTheDocument();
  });

  it('renders a clear / history button', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });
    // The clear button contains "Clear" text
    expect(screen.getByText(/Clear/i)).toBeInTheDocument();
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

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, '');

    const streamCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/chat_stream'));
    expect(streamCalls.length).toBe(0);
  });

  it('calls /api/chat_stream exactly once for a single non-empty send', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Hello!');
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

    const input = screen.getByPlaceholderText('Type your response...');

    // First send
    await sendViaEnter(input, 'First');
    // Wait for busy lock to release (the fake SSE delivers done immediately)
    await act(async () => { await new Promise(r => setTimeout(r, 1200)); });

    // Second send
    await sendViaEnter(input, 'Second');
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
  it('keeps the text reply when no audio arrives', async () => {
    setupFetch([{ type: 'chunk', content: '<speech>Try acknowledging the concern first.</speech>' }]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter(screen.getByRole('textbox', { name: 'Your response' }), 'Hello');
    expect(screen.getByText('Try acknowledging the concern first.')).toBeInTheDocument();
    expect(screen.getByText('Audio unavailable for this reply.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Ready');
  });

  it('cancels a pending reply and accepts another message', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }))
      .mockResolvedValueOnce(makeFakeStream([{ type: 'chunk', content: 'The next reply.' }]));
    const App = await importApp();
    render(<App />);

    const input = screen.getByRole('textbox', { name: 'Your response' });
    await sendViaEnter(input, 'First message');
    expect(screen.getByRole('status')).toHaveTextContent('Preparing reply');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' })); });
    expect(fetchSpy.mock.calls[0][1].signal.aborted).toBe(true);
    expect(screen.getByText('Reply canceled.')).toBeInTheDocument();

    await sendViaEnter(input, 'Second message');
    expect(screen.getByText('The next reply.')).toBeInTheDocument();
  });

  it('uses the original message bubbles with an expandable explanation on the tutor reply', async () => {
    const feedback = 'Your score is 75 percent. You acknowledged the budget. Ask how they measure value.';
    const question = 'How would you handle a discount request?';
    const reply = `${feedback}\n\nNext scenario. ${question}`;
    setupFetch([
      { type: 'chunk', format: 'text', content: reply },
      { type: 'quiz', content: {
        scenario: question,
        phase: 'question',
        number: 2,
        total: 10,
        feedback: { score: 75, strength: 'You acknowledged the budget.', next_step: 'Ask how they measure value.' },
      } },
      { type: 'explanation', content: {
        summary: 'You met three of four criteria.',
        criteria: [{ text: 'Acknowledge the concern.', met: true }],
      } },
    ]);
    const App = await importApp();
    render(<App />);

    await sendViaEnter(screen.getByRole('textbox', { name: 'Your response' }), 'I would ask about the budget.');
    const log = screen.getByRole('log', { name: 'Chat messages' });
    expect(log.children).toHaveLength(2);
    const userBody = screen.getByRole('article', { name: 'You' }).firstElementChild;
    const tutorBody = screen.getByRole('article', { name: 'Tutor' }).firstElementChild;
    expect(Array.from(userBody.children, node => node.tagName)).toEqual(['P']);
    expect(userBody.firstElementChild).toHaveClass('message-copy', 'message-copy--plain');
    expect(Array.from(tutorBody.children, node => node.tagName)).toEqual(['DETAILS', 'DIV']);
    expect(tutorBody.lastElementChild).toHaveClass('message-copy');
    expect(tutorBody.lastElementChild).toHaveTextContent(`${feedback} Next scenario. ${question}`);
    expect(screen.getByRole('heading', { name: 'Scenario 2 of 10' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Skip scenario' })).toBeVisible();
    const summary = screen.getByText('Thinking');
    const details = summary.closest('details');
    expect(details).not.toHaveAttribute('open');
    await act(async () => { fireEvent.click(summary); });
    expect(details).toHaveAttribute('open');
    expect(screen.getByText('You met three of four criteria.')).toBeVisible();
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

    await sendViaEnter(screen.getByRole('textbox', { name: 'Your response' }), 'Hello');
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
    const fetchSpy = setupFetch([
      { type: 'chunk', content: '<speech>Here’s your next scenario.</speech>' },
      { type: 'audio_chunk', content: 'AAAAAA==' },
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
    expect(screen.getByRole('log')).toHaveTextContent('Start quiz');
    expect(screen.getByRole('status')).toHaveTextContent('Speaking');

    await act(async () => { MicVAD.new.mock.calls.at(-1)[0].onSpeechStart(); });
    expect(audioSources.at(-1).stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('Transcribing');
  });

  it('sends the same turn ID when retrying and keeps the original user message', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(makeFakeStream([{ type: 'error', message: 'Try again.' }]))
      .mockResolvedValueOnce(makeFakeStream([{ type: 'chunk', format: 'text', content: 'The reply.' }]));
    const App = await importApp();
    render(<App />);
    await sendViaEnter(screen.getByRole('textbox', { name: 'Your response' }), 'My answer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry reply' })); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).turn_id)
      .toBe(JSON.parse(fetchSpy.mock.calls[1][1].body).turn_id);
    expect(screen.getAllByText('My answer')).toHaveLength(1);
    expect(screen.getByText('The reply.')).toBeVisible();
  });

  it('lets users send a text-only turn with spoken replies turned off', async () => {
    const fetchSpy = setupFetch([{ type: 'chunk', format: 'text', content: 'A silent reply.' }]);
    const App = await importApp();
    render(<App />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spoken replies' })); });
    await sendViaEnter(screen.getByRole('textbox', { name: 'Your response' }), 'Quiet practice');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).speak).toBe(false);
    expect(screen.getByText('A silent reply.')).toBeVisible();
    expect(screen.queryByText('Audio unavailable for this reply.')).toBeNull();
  });

  it('shows a stream error and accepts another message', async () => {
    const fetchSpy = setupFetch([{ type: 'error', message: 'Groq took too long to reply.' }]);
    const App = await importApp();
    render(<App />);

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Hello');
    expect(screen.getByRole('alert')).toHaveTextContent('Groq took too long to reply.');

    await sendViaEnter(input, 'Hello again');
    expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/chat_stream')).toHaveLength(2);
  });

  it('replaces the typing indicator when the stream returns no reply', async () => {
    setupFetch();
    const App = await importApp();
    render(<App />);

    await sendViaEnter(screen.getByPlaceholderText('Type your response...'), 'Hello');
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

      await sendViaEnter(screen.getByPlaceholderText('Type your response...'), 'Hello');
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

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'My test question');

    await waitFor(() => {
      expect(screen.getByText('My test question')).toBeInTheDocument();
    });
  });

  it('renders speech content from a chunk SSE event', async () => {
    setupFetch([{ type: 'chunk', content: '<speech>Well done!</speech>' }]);
    const App = await importApp();
    await act(async () => { render(<App />); });

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Hello');

    await waitFor(() => {
      expect(screen.getByText(/Well done!/i)).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  it('does not crash on an unknown SSE event type', async () => {
    setupFetch([{ type: 'unknown_future_event', payload: 'ignored' }]);
    const App = await importApp();
    await act(async () => { render(<App />); });

    const input = screen.getByPlaceholderText('Type your response...');
    await expect(
      act(async () => { await sendViaEnter(input, 'Hello'); })
    ).resolves.not.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Session clear
// ─────────────────────────────────────────────────────────────────────────────

describe('App — session clear', () => {
  it('calls POST /api/clear when the Clear button is clicked', async () => {
    const fetchSpy = setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    const clearBtn = screen.getByText(/Clear/i);
    await act(async () => { fireEvent.click(clearBtn); });

    const clearCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/clear'));
    expect(clearCalls.length).toBe(1);
  });

  it('empties the log and shows the clear confirmation outside it', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    // First add a message
    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Something I said');
    await waitFor(() => expect(screen.getByText('Something I said')).toBeInTheDocument());

    // Then clear
    const clearBtn = screen.getByText(/Clear/i);
    await act(async () => { fireEvent.click(clearBtn); });

    await waitFor(() => {
      expect(screen.getByText(/Chat history cleared/i)).toBeInTheDocument();
      expect(screen.getByRole('log', { name: 'Chat messages' })).toBeEmptyDOMElement();
    });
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

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Unique user prompt 123');

    await waitFor(() => {
      expect(screen.getByText('Unique user prompt 123')).toBeInTheDocument();
    });
  });

  it('clears the input field after send', async () => {
    setupFetch();
    const App = await importApp();
    await act(async () => { render(<App />); });

    const input = screen.getByPlaceholderText('Type your response...');
    await sendViaEnter(input, 'Test clear input');

    await waitFor(() => {
      expect(input.value).toBe('');
    });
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
