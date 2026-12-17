export function transcriptSpeaker(message, t) {
  switch (message.speakerLabel) {
    case 'You': return t('You', '你');
    case 'Nathan · Coach': return t('Nathan · Coach', 'Nathan · 教练');
    case 'Nathan · Prospect': return t('Nathan · Prospect', 'Nathan · 潜在客户');
    default: return message.speakerLabel || (message.role === 'user' ? t('You', '你') : 'Nathan');
  }
}

export function downloadTranscript(messages, t) {
  const text = messages.map(message => `${transcriptSpeaker(message, t)}\n${message.content}`).join('\n\n');
  const url = URL.createObjectURL(new Blob([text, '\n'], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sales-tutor-transcript.txt';
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
