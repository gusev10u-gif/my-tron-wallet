import { useEffect, useState } from 'react';
import { tg } from './telegram';

export type ThemeMode = 'auto' | 'light' | 'dark';
const KEY = 'theme_mode';

const resolve = (m: ThemeMode): 'light' | 'dark' =>
  m === 'auto' ? (tg?.colorScheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) : m;

export function applyTheme(m: ThemeMode = getThemeMode()) {
  const t = resolve(m);
  document.documentElement.dataset.theme = t;
  const bg = t === 'dark' ? '#000000' : '#f1f2f6';
  const head = t === 'dark' ? '#1c1c1e' : '#ffffff';
  try { tg?.setBackgroundColor?.(bg); tg?.setHeaderColor?.(head); } catch { /* старые клиенты */ }
}

export function getThemeMode(): ThemeMode {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'auto';
}

/** Дневная/ночная тема: по умолчанию как в Telegram, можно закрепить вручную. */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(getThemeMode);
  useEffect(() => {
    applyTheme(mode);
    if (mode !== 'auto') return;
    const on = () => applyTheme('auto');
    tg?.onEvent?.('themeChanged', on);
    return () => tg?.offEvent?.('themeChanged', on);
  }, [mode]);
  const next = () => {
    const cur = resolve(mode);
    const m: ThemeMode = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem(KEY, m);
    setMode(m);
  };
  return { theme: resolve(mode), next };
}
