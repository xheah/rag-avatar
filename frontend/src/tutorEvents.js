export async function* readTutorEvents(body, onBytes) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      onBytes();
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const event of events) {
        if (!event.startsWith('data:')) continue;
        let payload;
        try {
          payload = JSON.parse(event.slice(5).trim());
        } catch {
          continue;
        }
        if (payload && typeof payload === 'object') yield payload;
      }
    }
  } finally {
    await reader.cancel?.().catch(() => {});
    reader.releaseLock?.();
  }
}
