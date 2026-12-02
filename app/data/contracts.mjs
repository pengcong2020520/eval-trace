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
export function validatePolicy(policy) {
  identifier(policy.agentId, 'AGENT'); identifier(policy.experimentId, 'EXPERIMENT');
  hash(policy.stableHash); hash(policy.canaryHash);
  if (policy.stableHash === policy.canaryHash) fail('IDENTICAL_VARIANTS', 400);
  identifier(policy.stableVersion); identifier(policy.canaryVersion);
  if (policy.stableVersion === policy.canaryVersion) fail('IDENTICAL_VARIANTS', 400);
  if (!['off', 'shadow', 'canary', 'ab_50_50', 'full'].includes(policy.mode)) fail('INVALID_ROLLOUT_MODE', 400);
  if (![0, 5, 20, 50, 100].includes(policy.weight)) fail('INVALID_ROLLOUT_WEIGHT', 400);
  if ((['off', 'shadow'].includes(policy.mode) && policy.weight !== 0) || (policy.mode === 'canary' && ![5, 20].includes(policy.weight)) || (policy.mode === 'ab_50_50' && policy.weight !== 50) || (policy.mode === 'full' && policy.weight !== 100)) fail('ROLLOUT_MODE_WEIGHT_MISMATCH', 400);
  for (const field of ['rollbackEpoch', 'revision']) number(policy[field], { integer: true });
  number(policy.minUsersPerArm, { min: 20, integer: true }); number(policy.minTasksPerArm, { min: 20, integer: true });
  number(policy.baselineRate, { min: 0.01, max: 0.99 }); number(policy.mde, { min: 0.001, max: 0.5 });
  if (policy.baselineRate + policy.mde >= 1) fail('INVALID_MDE', 400);
  policy.currency ||= 'CNY';if(!['CNY','USD'].includes(policy.currency))fail('INVALID_VALUATION_CURRENCY',400);policy.unitValueKnown ??= false;if(typeof policy.unitValueKnown!=='boolean')fail('INVALID_UNIT_VALUE_PROVENANCE',400);if(policy.unitValueKnown)number(policy.unitValue,{min:0.01,max:1e6});else policy.unitValue=null;
  if (!Array.isArray(policy.blockedHashes)) fail('INVALID_BLOCKED_HASHES', 400);
  policy.blockedHashes.forEach(hash);
  if (!Number.isFinite(Date.parse(policy.windowStart)) || (policy.windowEnd && (!Number.isFinite(Date.parse(policy.windowEnd)) || Date.parse(policy.windowEnd) <= Date.parse(policy.windowStart)))) fail('INVALID_EXPERIMENT_WINDOW', 400);
  if (!Number.isFinite(Date.parse(policy.stageStartedAt))) fail('INVALID_STAGE_TIME', 400);
  return policy;
}
