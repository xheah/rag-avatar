import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useUiLanguage } from '../uiLanguage.jsx';

const STORAGE_KEY = 'sales-tutor-call-presets';

function readPresets() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(saved)) return saved.filter(preset => (
      typeof preset?.name === 'string' && preset.name.trim() &&
      ['en', 'zh'].includes(preset.language) && ['rive', 'video'].includes(preset.avatar) &&
      typeof preset.profileId === 'string' && typeof preset.captions === 'boolean' && typeof preset.spokenReplies === 'boolean'
    ));
  } catch {
    // Keep the drawer usable if browser storage is blocked or has become unreadable.
  }
  return [];
}

export function CallPresets({ settings, profiles, busy, onApply }) {
  const { t } = useUiLanguage();
  const [presets, setPresets] = useState(readPresets);
  const [name, setName] = useState('');
  const [error, setError] = useState(null);
  const input = useRef(null);

  const persist = next => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setPresets(next);
      setError(null);
      return true;
    } catch {
      setError('storage');
      return false;
    }
  };

  const save = event => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    if (presets.some(preset => preset.name.toLowerCase() === trimmed.toLowerCase())) {
      setError('duplicate');
      return;
    }
    if (persist([...presets, { ...settings, name: trimmed }])) setName('');
  };

  return <>
    <form className="call-preset-form" onSubmit={save}>
      <label>
        {t('Preset name', '预设名称')}
        <input ref={input} value={name} required maxLength={60} onChange={event => {
          setName(event.target.value);
          setError(null);
        }} />
      </label>
      <button className="button button--primary" type="submit" disabled={busy || !name.trim()}>
        {t('Save current settings', '保存当前设置')}
      </button>
    </form>
    {error && <p role="alert" className="drawer-meta">{error === 'duplicate'
      ? t('A preset already uses this name.', '已有同名预设。')
      : t('Couldn’t update presets in this browser.', '无法在此浏览器中更新预设。')}</p>}
    {presets.length > 0 && <ul className="call-preset-list">
      {presets.map(preset => {
        const avatar = preset.avatar === 'rive' ? t('Animated', '卡通形象')
          : profiles.find(profile => profile.id === preset.profileId)?.label ?? preset.profileId;
        return <li key={preset.name}>
          <div>
            <strong>{preset.name}</strong>
            <p className="drawer-meta">{[
              avatar,
              preset.language === 'zh' ? t('Mandarin', '普通话') : t('English', '英语'),
              preset.captions ? t('Captions on', '字幕开启') : t('Captions off', '字幕关闭'),
              preset.spokenReplies ? t('Spoken replies on', '语音回复开启') : t('Spoken replies off', '语音回复关闭'),
            ].join(' · ')}</p>
          </div>
          <div className="drawer-actions">
            <button type="button" className="button" disabled={busy}
              aria-label={t(`Apply ${preset.name}`, `应用 ${preset.name}`)} onClick={() => onApply(preset)}>{t('Apply', '应用')}</button>
            <button type="button" className="button icon-button" aria-label={t(`Delete ${preset.name}`, `删除 ${preset.name}`)}
              onClick={() => { if (persist(presets.filter(item => item !== preset))) input.current?.focus(); }}>
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </div>
        </li>;
      })}
    </ul>}
  </>;
}
