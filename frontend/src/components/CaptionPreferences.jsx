import { useUiLanguage } from '../uiLanguage.jsx';

export function CaptionPreferences({ value, onChange }) {
  const { t } = useUiLanguage();
  return <>
    <div className="caption-preferences">
      <label className="settings-field">
        {t('Text size', '文字大小')}
        <select value={value.size} onChange={event => onChange({ ...value, size: event.target.value })}>
          <option value="standard">{t('Standard', '标准')}</option>
          <option value="large">{t('Large', '大')}</option>
          <option value="extra-large">{t('Extra large', '特大')}</option>
        </select>
      </label>
      <label className="settings-field">
        {t('Contrast', '对比度')}
        <select value={value.contrast} onChange={event => onChange({ ...value, contrast: event.target.value })}>
          <option value="standard">{t('Standard', '标准')}</option>
          <option value="high">{t('High', '高')}</option>
        </select>
      </label>
      <label className="settings-field">
        {t('Keep captions after speech ends', '语音结束后保留字幕')}
        <select value={value.hold} onChange={event => onChange({ ...value, hold: Number(event.target.value) })}>
          <option value={0}>{t('Hide immediately', '立即隐藏')}</option>
          <option value={3000}>{t('3 seconds', '3 秒')}</option>
          <option value={6000}>{t('6 seconds', '6 秒')}</option>
        </select>
      </label>
    </div>
    <div className="caption-preview">
      <p className="drawer-meta">{t('Preview', '预览')}</p>
      <div className="speech-caption" data-caption-size={value.size} data-caption-contrast={value.contrast}>
        <span className="caption-speaker">Nathan</span>
        <p className="caption-copy">{t('Let’s talk about what matters most to your customer.', '我们来聊聊你的客户最关心什么。')}</p>
      </div>
    </div>
  </>;
}
