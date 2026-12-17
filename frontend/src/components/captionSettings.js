export const CAPTION_PREFERENCES_KEY = 'sales-tutor-caption-preferences';

export function readCaptionPreferences() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(CAPTION_PREFERENCES_KEY));
  } catch {
    // Use the defaults if browser storage is unavailable or unreadable.
  }
  return {
    size: ['standard', 'large', 'extra-large'].includes(saved?.size) ? saved.size : 'standard',
    contrast: saved?.contrast === 'high' ? 'high' : 'standard',
    hold: [3000, 6000].includes(saved?.hold) ? saved.hold : 0,
  };
}
