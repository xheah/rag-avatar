import { useEffect, useState } from 'react';

function readBookmarks(value) {
  try {
    const saved = JSON.parse(value);
    if (Array.isArray(saved)) {
      return new Map(saved.filter(message => (
        typeof message?.transcriptId === 'string' && typeof message.content === 'string'
      )).map(message => [message.transcriptId, message]));
    }
  } catch {
    // A malformed record should not hide the current transcript.
  }
  return new Map();
}

export function useTranscriptBookmarks(sessionId) {
  const key = `sales-tutor-transcript-bookmarks:${sessionId}`;
  const [bookmarks, setBookmarks] = useState(() => {
    try {
      return readBookmarks(localStorage.getItem(key));
    } catch {
      return new Map();
    }
  });

  useEffect(() => {
    const syncBookmarks = event => {
      if (event.key === key || event.key === null) setBookmarks(readBookmarks(event.newValue));
    };
    window.addEventListener('storage', syncBookmarks);
    return () => window.removeEventListener('storage', syncBookmarks);
  }, [key]);

  const updateBookmarks = next => {
    setBookmarks(next);
    try {
      if (next.size) localStorage.setItem(key, JSON.stringify([...next.values()]));
      else localStorage.removeItem(key);
    } catch {
      // Keep bookmarks usable while the app is open if browser storage is unavailable.
    }
  };

  const toggleBookmark = ({ transcriptId, content, role, speakerLabel, language }) => {
    const next = new Map(bookmarks);
    if (!next.delete(transcriptId)) {
      next.set(transcriptId, { transcriptId, content, role, speakerLabel, language });
    }
    updateBookmarks(next);
  };

  return { bookmarks, toggleBookmark, clearBookmarks: () => updateBookmarks(new Map()) };
}
