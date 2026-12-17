import { useRef, useState } from 'react';
import { Bookmark, Download } from 'lucide-react';
import { useUiLanguage } from '../uiLanguage.jsx';
import { downloadTranscript, transcriptSpeaker } from '../transcript.js';
import { TutorMessage } from './TutorMessage';
import './transcript.css';

const normalizeSearch = text => text.normalize('NFKC').toLowerCase();

export function TranscriptPane({ messages, bookmarks, onToggleBookmark, chatLog, onScroll, onHistory }) {
  const { t } = useUiLanguage();
  const [search, setSearch] = useState('');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const bookmarkFilter = useRef(null);
  const live = messages.filter(message => message.content);
  const liveIds = new Set(live.map(message => message.transcriptId));
  const available = [...live, ...[...bookmarks.values()].filter(message => !liveIds.has(message.transcriptId))];
  const excerpts = available.filter(message => selected.has(message.transcriptId));
  const inScope = bookmarkedOnly ? available.filter(message => bookmarks.has(message.transcriptId)) : live;
  const query = normalizeSearch(search.trim());
  const matches = query ? inScope.filter(message => (
    normalizeSearch(`${transcriptSpeaker(message, t)} ${message.content}`).includes(query)
  )) : inScope;

  const scrollToStart = () => {
    chatLog.current?.scrollTo?.({ top: 0 });
  };

  const selectExcerpt = id => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  const toggleBookmark = message => {
    if (bookmarkedOnly && bookmarks.has(message.transcriptId)) {
      bookmarkFilter.current?.focus({ preventScroll: true });
      if (!liveIds.has(message.transcriptId) && selected.has(message.transcriptId)) selectExcerpt(message.transcriptId);
    }
    onToggleBookmark(message);
  };

  return <>
    {(available.length > 0 || bookmarkedOnly || onHistory) && <div className="transcript-tools transcript-toolbar">
      {(available.length > 0 || bookmarkedOnly) && <input type="search" className="transcript-search"
        aria-label={t('Search transcript', '搜索对话记录')} placeholder={t('Search transcript', '搜索对话记录')}
        value={search} onChange={event => { setSearch(event.target.value); scrollToStart(); }} />}
      <div className="transcript-toolbar__actions">
        {(available.length > 0 || bookmarkedOnly) && <>
          <button type="button" className="button transcript-filter" ref={bookmarkFilter} aria-pressed={bookmarkedOnly}
            onClick={() => { setBookmarkedOnly(value => !value); scrollToStart(); }}>
            <Bookmark size={16} aria-hidden="true" />{t('Bookmarks', '书签')}
          </button>
          <button type="button" className="button" disabled={!excerpts.length} onClick={() => downloadTranscript(excerpts, t)}>
            <Download size={16} aria-hidden="true" />
            {excerpts.length ? t(`Export selected (${excerpts.length})`, `导出所选片段（${excerpts.length}）`) : t('Export selected', '导出所选片段')}
          </button>
        </>}
        {onHistory && <button className="button" type="button" onClick={onHistory}>{t('Practice history', '练习历史')}</button>}
      </div>
    </div>}
    <div role="log" aria-label={t('Chat messages', '对话消息')} className="chat-log" ref={chatLog} tabIndex={0} onScroll={onScroll}>
      {matches.map(message => <TutorMessage key={message.transcriptId} message={message} actions={
        <div className="transcript-message-actions">
          <button type="button" className="button transcript-bookmark" aria-label={t('Bookmark excerpt', '收藏片段')}
            title={t('Bookmark excerpt', '收藏片段')} aria-pressed={bookmarks.has(message.transcriptId)}
            onClick={() => toggleBookmark(message)}>
            <Bookmark size={16} aria-hidden="true" />
          </button>
          <label className="transcript-select">
            <input type="checkbox" aria-label={t('Select excerpt', '选择片段')} checked={selected.has(message.transcriptId)}
              onChange={() => selectExcerpt(message.transcriptId)} />
            <span>{t('Select', '选择')}</span>
          </label>
        </div>
      } />)}
      {!matches.length && <p className="drawer-empty">{query
        ? t('No excerpts match your search.', '没有符合搜索条件的片段。')
        : bookmarkedOnly ? t('No bookmarked excerpts yet.', '还没有收藏的片段。')
          : t('The transcript will appear here as you talk.', '对话开始后，记录会显示在这里。')}
      </p>}
    </div>
  </>;
}
