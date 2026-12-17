import { createContext, useCallback, useContext, useEffect, useState } from 'react';

const UI_LANGUAGE_KEY = 'sales-tutor-ui-language';
const UiLanguage = createContext({ uiLanguage: 'en', t: english => english, setUiLanguage() {} });

export function UiLanguageProvider({ children }) {
  const [uiLanguage, setLanguage] = useState(() => localStorage.getItem(UI_LANGUAGE_KEY) === 'zh' ? 'zh' : 'en');
  const setUiLanguage = useCallback(language => {
    const next = language === 'zh' ? 'zh' : 'en';
    localStorage.setItem(UI_LANGUAGE_KEY, next);
    setLanguage(next);
  }, []);
  const t = useCallback((english, mandarin) => uiLanguage === 'zh' ? mandarin ?? english : english, [uiLanguage]);

  useEffect(() => {
    document.documentElement.lang = uiLanguage === 'zh' ? 'zh-CN' : 'en';
  }, [uiLanguage]);

  return <UiLanguage.Provider value={{ uiLanguage, setUiLanguage, t }}>{children}</UiLanguage.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useUiLanguage() {
  return useContext(UiLanguage);
}
