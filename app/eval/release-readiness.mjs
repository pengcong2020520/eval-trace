import defaults from './defaults.json' with { type: 'json' };
import { requiredUsersPerArm } from './ab-statistics.mjs';

export const DAY = 86400000;
export const MONITOR_WINDOW = 300000;

// Two-sided exact binomial test at p=1/2. Sum probabilities relative to
// the mode so even large, near-balanced cohorts don't underflow.
export function splitProbability(a, b) {
  const n = a + b, low = Math.min(a, b);
  if (!n) return null;
  let mass = 1, total = 0, tail = 0;
  for (let k = Math.floor(n / 2); k >= 0 && mass > 0; k--) {
    total += mass * (2 * k === n ? 1 : 2);
    if (k <= low) tail += mass * 2;
    mass *= k / (n - k + 1);
  }
  return Math.min(1, tail / total);
}

// The denominator is all exposed users, including pending and failed work.
// Never silently discard a misrouted user or an unfinished task.
export function inspectSplit(policy, tasks, now) {
  const users = [new Set(), new Set()], counts = [0, 0], reasons = new Set();
  if (policy.mode !== 'ab_50_50') reasons.add('NOT_RANDOMIZED_AB');
  if (!(Date.parse(policy.windowEnd) <= now)) reasons.add('EXPERIMENT_WINDOW_NOT_FROZEN');
  const required = Math.max(policy.minUsersPerArm, requiredUsersPerArm(policy));
  for (const task of tasks) {
    const index = [policy.stableVersion, policy.canaryVersion].indexOf(task.agent_variant);
    if (index < 0 || task.agent_hash !== [policy.stableHash, policy.canaryHash][index] || (policy.mode === 'ab_50_50' && !task.assigned)) {
      reasons.add('AB_VARIANT_MISMATCH');
      continue;
    }
    if (users[1 - index].has(task.owner_id)) reasons.add('OVERLAPPING_USER_CLUSTERS');
    if (!['completed', 'failed', 'cancelled'].includes(task.status)) reasons.add('AB_IMMATURE_OR_INVALID_TASK');
    users[index].add(task.owner_id);
    counts[index]++;
  }
  const arms = users.map((set, i) => ({ users: set.size, tasks: counts[i] }));
  const probability = policy.mode === 'ab_50_50' ? splitProbability(arms[0].users, arms[1].users) : null;
  if (probability !== null && probability < 0.001) reasons.add('AB_SAMPLE_RATIO_MISMATCH');
  if (arms.some(arm => arm.users < required || arm.tasks < policy.minTasksPerArm)) reasons.add('AB_SAMPLE_UNDERPOWERED');
  return { arms, required, probability, reasons: [...reasons] };
}

export function stageOf(policy) {
  return policy.mode === 'canary' ? 'canary_' + policy.canaryWeightPct : policy.mode;
}

export const releasePath=Object.freeze(['off', 'shadow', 'canary_5', 'canary_20', 'ab_50_50', 'full']);

export function nextStep({ policy, managed, startedAt, now, stages, shadow, safety, ab }) {
  const current = stageOf(policy);
  const path = releasePath;
  const index = path.indexOf(current);
  const next = index < 0 ? null : path[index + 1] || null;
  const blockers = [];
  if (current === 'off') {
    if (!policy.canaryVersion || !policy.stableVersion) blockers.push('VERSIONS_REQUIRED');
    if (policy.blockedHashes.includes(policy.canaryHash)) blockers.push('CANDIDATE_BLOCKED');
  } else if (next) {
    for (const stage of stages) {
      if (!stage.passed) blockers.push(stage.stage + '_REQUIRED');
    }
    if (current !== 'ab_50_50' && now - startedAt < DAY) blockers.push('OBSERVE_24H');
    if (current === 'shadow') {
      if (shadow.failed > 0) blockers.push('SHADOW_FAILED');
      if (shadow.live < defaults.shadowSamples) blockers.push('SHADOW_SAMPLE_SHORT');
    } else {
      if (safety.status !== 'measured' || safety.report.breached) blockers.push('SAFETY_NOT_GREEN');
      if (current === 'ab_50_50' && !ab.evidence?.canPromote) {
        blockers.push(...(ab.reasonCodes.length ? ab.reasonCodes : ['AB_NO_GAIN']));
      }
    }
  }
  return { current, next, startedAt, managed, blockers, ready: Boolean(next) && !blockers.length };
}
