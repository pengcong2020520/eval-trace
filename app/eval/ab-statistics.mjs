import { createHash } from 'node:crypto';

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const number = (value, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail('INVALID_NUMBER');
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
function validateEvidencePolicy(policy) {
  if (!policy || typeof policy !== 'object') fail('INVALID_AB_POLICY');
  for (const key of ['experimentId', 'stableVersion', 'canaryVersion', 'stableHash', 'canaryHash', 'windowStart', 'windowEnd', 'currency'])
    if (typeof policy[key] !== 'string' || !policy[key]) fail('INVALID_AB_POLICY');
  if (policy.stableVersion === policy.canaryVersion || policy.stableHash === policy.canaryHash) fail('INVALID_AB_POLICY');
  if (!['CNY', 'USD'].includes(policy.currency)) fail('INVALID_AB_POLICY');
  for (const key of ['minUsersPerArm', 'minTasksPerArm']) number(policy[key], { min: 5, integer: true });
  for (const key of ['rollbackEpoch', 'revision']) number(policy[key], { integer: true });
  number(policy.unitValue, { min: 0.01, max: 1e6 });
}

export function requiredUsersPerArm({ baselineRate = 0.45, mde = 0.1 } = {}) {
  number(baselineRate, { min: 0.01, max: 0.99 }); number(mde, { min: 0.001, max: 0.5 });
  if (baselineRate + mde >= 1) fail('INVALID_MDE', 400);
  const p2 = baselineRate + mde, p = (baselineRate + p2) / 2;
  return Math.ceil((1.96 * Math.sqrt(2 * p * (1 - p)) + 0.8416 * Math.sqrt(baselineRate * (1 - baselineRate) + p2 * (1 - p2))) ** 2 / mde ** 2);
}
export function wilson(successes, total) {
  number(total, { min: 1, integer: true }); number(successes, { max: total, integer: true });
  const p = successes / total, z2 = 1.96 ** 2, d = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / d, half = 1.96 * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total) / d;
  return { rate: p, low: Math.max(0, center - half), high: Math.min(1, center + half) };
}
export function clusterPermutation(a, b, { iterations = 4000, seed = 42 } = {}) {
  number(iterations, { min: 999, max: 100000, integer: true }); number(seed, { integer: true });
  const owners = new Set();
  for (const records of [a, b]) {
    if (!Array.isArray(records) || records.length < 5) fail('INSUFFICIENT_USER_CLUSTERS');
    for (const record of records) {
      if (!record.ownerId || owners.has(record.ownerId)) fail('OVERLAPPING_USER_CLUSTERS');
      owners.add(record.ownerId); number(record.totalCount, { min: 1, integer: true }); number(record.adoptedCount, { max: record.totalCount, integer: true });
    }
  }
  // Each user has one vote in the decision statistic, even if they submit many tasks.
  const mean = (items) => items.reduce((sum, row) => sum + row.adoptedCount / row.totalCount, 0) / items.length;
  const difference = mean(b) - mean(a), absolute = Math.abs(difference), combined = [...a, ...b];
  let state = seed >>> 0, extremes = 0;
  const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < iterations; i++) {
    const copy = [...combined];
    for (let j = copy.length - 1; j > 0; j--) { const k = Math.floor(random() * (j + 1)); [copy[j], copy[k]] = [copy[k], copy[j]]; }
    if (Math.abs(mean(copy.slice(a.length)) - mean(copy.slice(0, a.length))) >= absolute - 1e-12) extremes++;
  }
  const pValue = (extremes + 1) / (iterations + 1);
  return { difference, pValue, significant: pValue < 0.05, iterations, seed, unit: 'independent-user-average' };
}

export function computeABEvidence(policy, tasks, { now = Date.now(), allowFixtures = false } = {}) {
  validateEvidencePolicy(policy);
  const start = Date.parse(policy.windowStart), end = Date.parse(policy.windowEnd);
  if (!policy.windowEnd || end > now || end <= start) fail('EXPERIMENT_WINDOW_NOT_FROZEN');
  if (!Array.isArray(tasks) || !tasks.length) fail('EMPTY_AB_COHORT');
  if(policy.unitValueKnown!==true)fail('AB_UNIT_VALUE_UNKNOWN');
  const variants = [policy.stableVersion, policy.canaryVersion], maps = [new Map(), new Map()], ids = new Set(), owners = new Map();
  const arms = variants.map((variant) => ({ variant,currency:policy.currency, tasks: 0, adopted: 0, cost: 0, users: 0, explicitRatingUp: 0, editDistanceTotal: 0, editDistanceSamples: 0 }));
  for (const task of tasks) {
    if (task.isShadow || task.isEval || task.isSeed) continue;
    if (task.experimentId !== policy.experimentId) fail('AB_EXPERIMENT_MISMATCH');
    const i = variants.indexOf(task.variant);
    if (i < 0 || task.agentHash !== [policy.stableHash, policy.canaryHash][i]) fail('AB_VARIANT_MISMATCH');
    if (!task.ownerId || !task.taskId || ids.has(`${task.ownerId}:${task.taskId}`)) fail('AB_DUPLICATE_TASK');
    ids.add(`${task.ownerId}:${task.taskId}`);
    const created = Date.parse(task.createdAt), finished = Date.parse(task.finishedAt);
    if (!Number.isFinite(created) || created < start || created >= end || !Number.isFinite(finished) || finished < created || finished > end || !['completed', 'failed', 'cancelled'].includes(task.status)) fail('AB_IMMATURE_OR_INVALID_TASK');
    if (owners.has(task.ownerId) && owners.get(task.ownerId) !== i) fail('OVERLAPPING_USER_CLUSTERS');
    owners.set(task.ownerId, i);
    if (task.currency !== policy.currency || !['live', 'fixture'].includes(task.costSource) || (!allowFixtures && task.costSource !== 'live')) fail('AB_COST_PROVENANCE_UNKNOWN');
    if (task.costSource === 'live' && task.priceKnown !== true) fail('AB_COST_PROVENANCE_UNKNOWN');
    number(task.cost, { max: 1e6 });
    if (typeof task.adopted !== 'boolean' || typeof task.ratingUp !== 'boolean') fail('AB_ADOPTION_UNKNOWN');
    if (task.adopted && (!Number.isFinite(Date.parse(task.adoptedAt)) || Date.parse(task.adoptedAt) < created)) fail('AB_ADOPTION_UNKNOWN');
    const adopted = task.adopted && Number.isFinite(Date.parse(task.adoptedAt)) && Date.parse(task.adoptedAt) >= created && Date.parse(task.adoptedAt) < end;
    const arm = arms[i]; arm.tasks++; arm.adopted += Number(adopted); arm.explicitRatingUp += Number(task.ratingUp); arm.cost += task.cost;
    if (adopted && task.editDistance !== null && task.editDistance !== undefined) { number(task.editDistance, { max: 1 }); arm.editDistanceTotal += task.editDistance; arm.editDistanceSamples++; }
    const row = maps[i].get(task.ownerId) || { ownerId: task.ownerId, totalCount: 0, adoptedCount: 0 };
    row.totalCount++; row.adoptedCount += Number(adopted); maps[i].set(task.ownerId, row);
  }
  const minUsers = Math.max(policy.minUsersPerArm, requiredUsersPerArm({ baselineRate: policy.baselineRate, mde: policy.mde }));
  for (let i = 0; i < 2; i++) {
    const arm = arms[i]; arm.users = maps[i].size;
    if (arm.tasks < policy.minTasksPerArm || arm.users < minUsers) fail('AB_SAMPLE_UNDERPOWERED');
    if (arm.cost <= 0 || !Number.isFinite(arm.cost) || !arm.adopted) fail('AB_ROI_UNKNOWN');
    arm.costPerAdopted = arm.cost / arm.adopted; arm.roi = arm.adopted * policy.unitValue / arm.cost;
    arm.taskAdoptionInterval = wilson(arm.adopted, arm.tasks);
    arm.averageEditDistance = arm.editDistanceSamples ? arm.editDistanceTotal / arm.editDistanceSamples : null;
  }
  const significance = clusterPermutation([...maps[0].values()], [...maps[1].values()]);
  const evidence = { experimentId: policy.experimentId, windowStart: policy.windowStart, windowEnd: policy.windowEnd, stableHash: policy.stableHash, canaryHash: policy.canaryHash, rollbackEpoch: policy.rollbackEpoch, revision: policy.revision, minUsers, arms, significance, generatedAt: new Date(now).toISOString(), provenance: allowFixtures ? 'fixture-analysis-only' : 'live-ledger' };
  return { ...evidence, digest: sha256(JSON.stringify(evidence)), canPromote: !allowFixtures && significance.significant && significance.difference > 0 && arms[1].roi >= arms[0].roi };
}
