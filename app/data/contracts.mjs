import { createHash } from 'node:crypto';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export function fail(code, status = 409) { throw Object.assign(new Error(code), { code, status }); }
export function identifier(value, name = 'IDENTIFIER') {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.@:-]{1,160}$/.test(value)) fail(`INVALID_${name}`, 400);
  return value;
}
export function hash(value) {
  if (!/^[a-f0-9]{64}$/.test(value || '')) fail('INVALID_HASH', 400);
  return value;
}
export function number(value, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail('INVALID_NUMBER', 400);
  return value;
}
export function admin(actor) { if (actor?.role !== 'admin' || !actor.id) fail('ADMIN_REQUIRED', 403); return identifier(actor.id); }
export function snapshotJson(snapshot) {
  let text;
  try { text = JSON.stringify(snapshot); } catch { fail('SNAPSHOT_INVALID', 400); }
  if (!text || snapshot === null || Array.isArray(snapshot) || typeof snapshot !== 'object') fail('SNAPSHOT_INVALID', 400);
  if (Buffer.byteLength(text) > 16384) fail('SNAPSHOT_TOO_LARGE', 413);
  // This is a second boundary check, not a substitute for producer-side redaction.
  if (/(?:sk-[A-Za-z0-9_-]{12,}|rtk_[A-Za-z0-9_-]{12,}|gh[op]_[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}|postgres(?:ql)?:\/\/[^\s"/]+:[^\s"/@]+@)/i.test(text)) fail('SNAPSHOT_SECRET_REJECTED', 400);
  const inspect = (value) => { if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) { if (/^(?:authorization|password|api[_-]?key|access[_-]?token|secret)$/i.test(key) && child !== null && !['[REDACTED]', '[redacted]', '<redacted>'].includes(child)) fail('SNAPSHOT_SECRET_REJECTED', 400); inspect(child); }
  };
  inspect(JSON.parse(text));
  return text;
}
