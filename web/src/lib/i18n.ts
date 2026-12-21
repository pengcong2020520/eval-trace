import { createContext, useContext } from 'react';

export type Language = 'zh' | 'en';
export type Translate = (zh: string, en: string) => string;

export function initialLanguage(): Language {
  const preferred = new URLSearchParams(location.search).get('lang') ?? localStorage.getItem('eval_trace_lang');
  if (preferred === 'en' || preferred === 'zh') return preferred;
  return navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

export const I18n = createContext<{
  lang: Language; setLang: (lang: Language) => void; t: Translate;
}>({ lang: 'zh', setLang: () => {}, t: (zh) => zh });

export const useLang = () => useContext(I18n);

export const number = (value?: number | null, digits = 0) =>
  value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: digits });

export function duration(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return number(ms, 1) + ' ms';
  return number(ms / 1000, 2) + ' s';
}
export const percent = (rate?: number | null) => rate == null ? '—' : number(rate * 100, 1) + '%';
export function dateTime(ms?: number | null, short = false) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return '—';
  const two = (n: number) => String(n).padStart(2, '0');
  return two(date.getMonth() + 1) + '-' + two(date.getDate()) + ' ' + two(date.getHours()) + ':' +
    two(date.getMinutes()) + (short ? '' : ':' + two(date.getSeconds()));
}
export const pretty = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
export const shortId = (id: string) => id.length > 18 ? id.slice(0,8) + '…' + id.slice(-6) : id;
