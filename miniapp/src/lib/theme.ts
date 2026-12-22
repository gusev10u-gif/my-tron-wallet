import { useEffect } from 'react';
import { tg } from './telegram';

export type ThemeMode = 'auto' | 'light' | 'dark';
const KEY = 'theme_mode';

const resolve = (m: ThemeMode): 'light' | 'dark' =>
  m === 'auto' ? (tg?.colorScheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) : m;

export function applyTheme(m: ThemeMode = getThemeMode()) {
  const t = resolve(m);
  document.documentElement.dataset.theme = t;
  const bg = t === 'dark' ? '#0b0b0b' : '#ffffff';
  try { tg?.setBackgroundColor?.(bg); tg?.setHeaderColor?.(bg); } catch { /* старые клиенты */ }
}

export function getThemeMode(): ThemeMode {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'auto';
}

export const THEME_LABEL: Record<ThemeMode, string> = { auto: 'как в Telegram', light: 'дневная', dark: 'ночная' };

/** Дневная/ночная тема: по умолчанию как в Telegram, можно закрепить в настройках. */
export function setThemeMode(m: ThemeMode) {
  if (m === 'auto') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, m);
  applyTheme(m);
}

/** Тема Telegram сменилась, пока кошелёк открыт. */
export function useAutoTheme() {
  useEffect(() => {
    const on = () => applyTheme();
    tg?.onEvent?.('themeChanged', on);
    return () => tg?.offEvent?.('themeChanged', on);
  }, []);
}
