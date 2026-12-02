import { applyTheme, otherTheme, readTheme, themeAction } from './theme.js';

const chatHistory = document.getElementById('chat-history');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const sendButton = document.getElementById('send-btn');
const startQuiz = document.getElementById('start-quiz');
const status = document.getElementById('status');
const chatError = document.getElementById('chat-error');
const themeButton = document.getElementById('toggle-theme');
const REPLY_TIMEOUT_MS = 25000;
let busy = false;
let theme = readTheme();
applyTheme(theme);
themeButton.textContent = themeAction(theme);
themeButton.addEventListener('click', () => {
  theme = otherTheme(theme);
  applyTheme(theme, true);
  themeButton.textContent = themeAction(theme);
});

function appendMessage(speaker, text) {
  const shouldFollow = speaker === 'You'
    || chatHistory.scrollHeight - chatHistory.scrollTop - chatHistory.clientHeight < 64;
  const message = document.createElement('article');
  message.className = speaker === 'You' ? 'message-row message-row--user' : 'message-row';
  message.setAttribute('aria-label', speaker);

  const body = document.createElement('div');
  body.className = 'message-body';
  const copy = document.createElement('p');
  copy.className = 'message-copy message-copy--plain';
  copy.textContent = text;
  body.append(copy);
  message.append(body);
  chatHistory.append(message);
  if (shouldFollow) chatHistory.scrollTop = chatHistory.scrollHeight;
}

function updateSendButton() {
  sendButton.disabled = busy || !chatInput.value.trim();
}

async function sendMessage(text) {
  if (!text || busy) return;
  busy = true;
  chatInput.value = '';
  chatInput.focus({ preventScroll: true });
  startQuiz.hidden = true;
  chatError.hidden = true;
  updateSendButton();
  appendMessage('You', text);
  status.textContent = 'Preparing reply';
  status.dataset.state = 'preparing';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REPLY_TIMEOUT_MS);

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, session_id: 'demo_user' }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Request failed');
    const data = await response.json();
    if (data.error || !data.response?.trim()) throw new Error('No tutor reply');
    appendMessage('Tutor', data.response);
  } catch {
    chatError.hidden = false;
    chatError.textContent = controller.signal.aborted
      ? 'The tutor took too long to reply. Please try again.'
      : 'Couldn’t get a reply. Please try again.';
  } finally {
    clearTimeout(timeout);
    busy = false;
    status.textContent = 'Ready';
    status.dataset.state = 'idle';
    updateSendButton();
  }
}

chatInput.addEventListener('input', updateSendButton);
chatForm.addEventListener('submit', event => {
  event.preventDefault();
  void sendMessage(chatInput.value.trim());
});
chatInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});
startQuiz.addEventListener('click', () => { void sendMessage('Start quiz'); });
