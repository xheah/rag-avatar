const THEME_KEY = 'sales-tutor-theme';

export function readTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // The theme still works when browser storage is blocked.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme, remember = false) {
  document.documentElement.dataset.theme = theme;
  if (remember) {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Keep the current page's theme even when it cannot be saved.
    }
  }
}

export function otherTheme(theme) {
  return theme === 'dark' ? 'light' : 'dark';
}

export function themeAction(theme) {
  return theme === 'dark' ? 'Light mode' : 'Dark mode';
}
