import { createHash } from 'node:crypto';

export function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

export function requireValue(condition, code = 'INVALID_REQUEST') {
  if (!condition) reject(400, code);
}
export const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
export const hash = value => createHash('sha256').update(value).digest('hex');
export const json = JSON.stringify;
export const parse = (value, fallback = null) => {
  try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; }
};
export const textField = (value, max = 256) => {
  requireValue(typeof value === 'string' && value.trim() && value.length <= max, 'INVALID_TEXT');
  return value.trim();
};
export function integer(value, fallback, min, max) {
  if (value == null) return fallback;
  requireValue(/^\d+$/.test(String(value)) && Number(value) >= min && Number(value) <= max, 'INVALID_NUMBER');
  return Number(value);
}
export function paging(params) {
  return { limit: integer(params.get('limit'), 50, 1, 200), offset: integer(params.get('offset'), 0, 0, 10_000_000) };
}

export const camel = string => string.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
export function decode(row) {
  if (!row) return null;
  return Object.fromEntries(Object.entries(row).map(([field, value]) => field.endsWith('_json')
    ? [camel(field.slice(0, -5)), parse(value)] : [camel(field), value]));
}
