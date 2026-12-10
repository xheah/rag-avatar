import { expect, it, vi } from 'vitest';
import { readTutorEvents } from '../tutorEvents';

it('handles fragmented UTF-8 and releases the reader when the consumer stops', async () => {
  const encoded = new TextEncoder().encode('ignored\r\n\r\ndata: {"type":"chunk","content":"I’m here"}\r\n\r\n');
  const split = encoded.indexOf(0xe2) + 1;
  const reader = {
    read: vi.fn()
      .mockResolvedValueOnce({ value: encoded.slice(0, split) })
      .mockResolvedValueOnce({ value: encoded.slice(split) }),
    cancel: vi.fn(async () => {}),
    releaseLock: vi.fn(),
  };
  const bytes = vi.fn();
  for await (const payload of readTutorEvents({ getReader: () => reader }, bytes)) {
    expect(payload).toEqual({ type: 'chunk', content: 'I’m here' });
    break;
  }
  expect(bytes).toHaveBeenCalledTimes(2);
  expect(reader.cancel).toHaveBeenCalledOnce();
  expect(reader.releaseLock).toHaveBeenCalledOnce();
});
