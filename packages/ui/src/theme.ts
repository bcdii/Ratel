import { useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

const KEY = 'ratel-theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function readPreference(): ThemePreference {
  const v = localStorage.getItem(KEY);
  // Dark is the default; "system" is an explicit choice.
  return v === 'light' || v === 'system' ? v : 'dark';
}

export function applyTheme(pref: ThemePreference): void {
  const dark = pref === 'dark' || (pref === 'system' && media().matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Theme preference persisted in localStorage (dark by default); "system" follows the OS live. */
export function useTheme(): [ThemePreference, (p: ThemePreference) => void] {
  const [pref, setPref] = useState<ThemePreference>(readPreference);

  useEffect(() => {
    applyTheme(pref);
    localStorage.setItem(KEY, pref);
    if (pref !== 'system') return;
    const m = media();
    const onChange = () => applyTheme('system');
    m.addEventListener('change', onChange);
    return () => m.removeEventListener('change', onChange);
  }, [pref]);

  return [pref, setPref];
}
