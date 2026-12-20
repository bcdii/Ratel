import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { es } from './locales/es';
import { pt } from './locales/pt';

/**
 * Interface languages. English text is the key: `t('Changed files')` shows the English sentence itself
 * when no translation exists, so a missing entry degrades to English instead of a raw identifier.
 */
export type Locale = 'en' | 'pt' | 'es';

export const LOCALES: { id: Locale; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'pt', label: 'Português' },
  { id: 'es', label: 'Español' },
];

const DICTIONARIES: Record<Locale, Record<string, string> | undefined> = { en: undefined, pt, es };
const INTL: Record<Locale, string> = { en: 'en', pt: 'pt-BR', es: 'es' };
const KEY = 'ratel-locale';

function detect(): Locale {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'pt' || saved === 'es') return saved;
  } catch {
    // storage unavailable: fall back to the browser language
  }
  for (const lang of typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]) {
    const base = lang.toLowerCase().split('-')[0];
    if (base === 'pt' || base === 'es' || base === 'en') return base;
  }
  return 'en';
}

let current: Locale = detect();
const listeners = new Set<() => void>();
if (typeof document !== 'undefined') document.documentElement.lang = INTL[current];

export function getLocale(): Locale {
  return current;
}

/** BCP 47 tag for Intl APIs (dates, numbers, relative time). */
export function intlLocale(): string {
  return INTL[current];
}

export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  try {
    localStorage.setItem(KEY, locale);
  } catch {
    // not persisted; still applies to this page
  }
  if (typeof document !== 'undefined') document.documentElement.lang = INTL[locale];
  for (const l of listeners) l();
}

/** Re-renders the caller when the language changes. Used once at the root: the whole tree re-renders from there. */
export function useLocale(): Locale {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
}

type Vars = Record<string, string | number | undefined>;

/** Translates `text` and fills `{name}` placeholders. */
export function t(text: string, vars?: Vars): string {
  const s = DICTIONARIES[current]?.[text] ?? text;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] === undefined ? m : String(vars[k]))) : s;
}

/** Picks the singular or plural sentence by `n` (also available as `{n}`). */
export function plural(n: number, one: string, many: string, vars?: Vars): string {
  return t(n === 1 ? one : many, { n, ...vars });
}

/** Like `t`, but placeholders may be elements: `tr('Stored in {path}.', { path: <code>…</code> })`. */
export function tr(text: string, vars: Record<string, ReactNode>): ReactNode {
  const s = DICTIONARIES[current]?.[text] ?? text;
  return s.split(/(\{\w+\})/).map((part, i) => {
    const k = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{k !== undefined && k in vars ? vars[k] : part}</Fragment>;
  });
}

/** A table of labels built with `t`, rebuilt when the language changes. */
export function perLocale<T>(make: () => T): () => T {
  let cache: { locale: Locale; value: T } | undefined;
  return () => {
    if (cache?.locale !== current) cache = { locale: current, value: make() };
    return cache.value;
  };
}
