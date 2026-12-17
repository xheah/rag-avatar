import { useRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptPane } from '../components/TranscriptPane';
import { useTranscriptBookmarks } from '../hooks/useTranscriptBookmarks';

const messages = [
  { transcriptId: 'chat:user', role: 'user', content: 'What is your budget?' },
  { transcriptId: 'roleplay:1', role: 'user', content: 'Who approves the purchase?' },
  { transcriptId: 'different-roleplay:1', role: 'user', content: '采购流程是什么？' },
];

function Transcript({ visible = messages, sessionId = 'test-session' }) {
  const chatLog = useRef(null);
  const { bookmarks, toggleBookmark, clearBookmarks } = useTranscriptBookmarks(sessionId);
  return <>
    <TranscriptPane messages={visible} bookmarks={bookmarks} onToggleBookmark={toggleBookmark} chatLog={chatLog} />
    <button type="button" onClick={clearBookmarks}>Clear session</button>
  </>;
}

const getMessage = text => within(screen.getByText(text).closest('article'));

describe('Transcript Tools', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('restores bookmarked excerpts with their own IDs after reload and clears them with the session', () => {
    const open = render(<Transcript />);
    fireEvent.click(getMessage(messages[1].content).getByRole('button', { name: 'Bookmark excerpt' }));
    expect(getMessage(messages[2].content).getByRole('button', { name: 'Bookmark excerpt' })).toHaveAttribute('aria-pressed', 'false');
    open.unmount();

    const reopened = render(<Transcript visible={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bookmarks' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transcript' }), { target: { value: 'APPROVES' } });
    expect(screen.getByText(messages[1].content)).toBeVisible();
    expect(screen.queryByText(messages[2].content)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear session' }));
    expect(screen.queryByText(messages[1].content)).toBeNull();
    reopened.unmount();

    render(<Transcript visible={[]} />);
    expect(screen.queryByRole('button', { name: 'Bookmarks' })).toBeNull();
  });

  it('exports only selected excerpts, including those hidden by a filter, in transcript order', async () => {
    const createObjectURL = vi.fn(() => 'blob:transcript');
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      expect(this.download).toBe('sales-tutor-transcript.txt');
    });
    render(<Transcript />);
    expect(screen.getByRole('button', { name: 'Export selected' })).toBeDisabled();

    fireEvent.click(getMessage(messages[2].content).getByRole('checkbox', { name: 'Select excerpt' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'budget' } });
    expect(screen.queryByText(messages[2].content)).toBeNull();
    fireEvent.click(getMessage(messages[0].content).getByRole('checkbox', { name: 'Select excerpt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export selected (2)' }));

    expect(click).toHaveBeenCalledOnce();
    const [[file]] = createObjectURL.mock.calls;
    const text = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(file);
    });
    expect(text).toBe(`You\n${messages[0].content}\n\nYou\n${messages[2].content}\n`);
  });
});
