import { createHash } from 'node:crypto';
import { canonicalize } from '../scripts/replay-tap.mjs';

export function fail(code, message = code) { throw Object.assign(new Error(message), { code }); }
export function finite(value, name, { min = 0, max = Infinity, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail('EVAL_INVALID_NUMBER', `Invalid ${name}`);
  return value;
}
export function nonempty(value, name, max = 262144) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > max) fail('EVAL_INVALID_FIELD', `Invalid ${name}`);
  return value;
}
export const digest = (value) => createHash('sha256').update(typeof value === 'string' ? value : canonicalize(value)).digest('hex');
export function sha256(value, name) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('EVAL_INVALID_HASH', `Invalid ${name}`);
  return value;
}
export function timestamp(value, name) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('EVAL_INVALID_TIMESTAMP', `Invalid ${name}`);
  return value;
}
export function endpoint(value, name) {
  nonempty(value, name, 2048);
  let url;
  try { url = new URL(value); } catch { fail('EVAL_CONFIG_REQUIRED', `Invalid ${name}`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) fail('EVAL_CONFIG_REQUIRED', `Invalid ${name}`);
  return url.href.replace(/\/$/, '');
}
