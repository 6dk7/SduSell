import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

const ThemeContext = createContext(null);
const STORAGE_KEY = 'sdusell_theme';
const validTheme = (value) => value === 'light' || value === 'dark';

function readPreference() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return validTheme(saved) ? saved : null;
  } catch { return null; }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#101827' : '#F5F7FC');
}

export const useTheme = () => useContext(ThemeContext);

export function ThemeProvider({ children }) {
  // index.html has already resolved the initial theme before CSS and React load.
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const preference = useRef(null);

  useEffect(() => {
    preference.current = readPreference();
    let media = null;
    try { media = window.matchMedia('(prefers-color-scheme: dark)'); } catch { /* light fallback */ }
    const resolve = () => setTheme(preference.current || (media?.matches ? 'dark' : 'light'));
    const onSystemChange = () => { if (!preference.current) resolve(); };
    const onStorage = (event) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      preference.current = validTheme(event.newValue) ? event.newValue : null;
      resolve();
    };
    resolve();
    media?.addEventListener?.('change', onSystemChange);
    window.addEventListener('storage', onStorage);
    return () => {
      media?.removeEventListener?.('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => { applyTheme(theme); }, [theme]);

  const toggleTheme = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    preference.current = next;
    setTheme(next);
    applyTheme(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* keep the selection for this visit */ }
  }, [theme]);

  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
