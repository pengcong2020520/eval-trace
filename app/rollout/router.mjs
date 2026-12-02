import { randomUUID } from 'node:crypto';
import { admin, fail, identifier, sha256, validatePolicy } from '../data/contracts.mjs';
import { computeABEvidence } from './statistics.mjs';
import { summarizeGuardrails } from './guardrails.mjs';

export function createPolicy(input) {
  return validatePolicy({ mode: 'off', weight: 0, rollbackEpoch: 0, revision: 0, blockedHashes: [], minUsersPerArm: 392, minTasksPerArm: 392, baselineRate: 0.45, mde: 0.1, currency: 'CNY',unitValue: null,unitValueKnown:false, stageStartedAt: new Date().toISOString(), windowStart: new Date().toISOString(), windowEnd: null, ...input });
}
export class RolloutRouter {
  constructor({ store, instanceId, broadcast = () => {}, now = Date.now, cacheTtlMs = 500 }) {
    Object.assign(this, { store, instanceId, broadcast, now, cacheTtlMs });
    this.cache = new Map(); this.blocked = new Map(); this.pending = new Map(); this.generation = new Map();
  }
  bucket(experimentId, ownerId) { return parseInt(sha256(JSON.stringify([experimentId, ownerId])).slice(0, 8), 16) % 100; }
  async policy(agentId) {
    identifier(agentId);
    const memory = this.blocked.get(agentId)?.policy;
    if (memory) return structuredClone(memory);
    const cached = this.cache.get(agentId);
    if (cached && cached.until > this.now()) return structuredClone(cached.policy);
    const policy = await this.store.loadPolicy(agentId);
    if (!policy) fail('ROLLOUT_POLICY_MISSING', 404);
    validatePolicy(policy);
    const local = this.blocked.get(agentId);
    if (local) { policy.mode = 'off'; policy.weight = 0; policy.blockedHashes = [...new Set([...policy.blockedHashes, ...local.hashes])]; policy.rollbackEpoch = Math.max(policy.rollbackEpoch, local.epoch); }
    this.cache.set(agentId, { policy: structuredClone(policy), until: this.now() + this.cacheTtlMs });
    return policy;
  }
  async resolve({ agentId, ownerId }) {
    identifier(ownerId, 'OWNER');
    const policy = await this.policy(agentId), local = this.blocked.get(agentId);
    const canary = !local && !policy.blockedHashes.includes(policy.canaryHash) && (policy.mode === 'full' || (['canary', 'ab_50_50'].includes(policy.mode) && this.bucket(policy.experimentId, ownerId) < (policy.mode === 'ab_50_50' ? 50 : policy.weight)));
    return { agentHash: canary ? policy.canaryHash : policy.stableHash, variant: canary ? policy.canaryVersion : policy.stableVersion, experimentId: policy.mode === 'off' ? null : policy.experimentId, rollbackEpoch: policy.rollbackEpoch, shadowHash: !local && policy.mode === 'shadow' && !policy.blockedHashes.includes(policy.canaryHash) ? policy.canaryHash : null };
  }
  async assertDispatchAllowed({ agentId, agentHash }) {
    const local = this.blocked.get(agentId);
    if (local && (!local.stableHash || agentHash !== local.stableHash)) fail('CANARY_ROLLED_BACK');
    const policy = await this.policy(agentId);
    if (policy.blockedHashes.includes(agentHash)) fail('CANARY_ROLLED_BACK');
    if (![policy.stableHash, policy.canaryHash].includes(agentHash)) fail('UNKNOWN_AGENT_HASH');
  }
  async shouldRecycle({ agentId, ownerId, currentHash, hasActiveTurn }) {
    if (hasActiveTurn) return false;
    return (await this.resolve({ agentId, ownerId })).agentHash !== currentHash;
  }
  applyRollbackNotice({ agentId, hashes = [], epoch, stableHash }) {
    const existing = this.blocked.get(agentId);
    const policy = this.cache.get(agentId)?.policy || existing?.policy;
    const mergedHashes = [...new Set([...(existing?.hashes || []), ...hashes])], mergedEpoch = Math.max(epoch, existing?.epoch || 0);
    this.blocked.set(agentId, { hashes: mergedHashes, epoch: mergedEpoch, stableHash: stableHash || existing?.stableHash, policy: policy ? { ...policy, mode: 'off', weight: 0, rollbackEpoch: mergedEpoch, blockedHashes: [...new Set([...policy.blockedHashes, ...mergedHashes])] } : null });
    this.cache.delete(agentId); this.generation.set(agentId, (this.generation.get(agentId) || 0) + 1);
  }
  emergencyRollback({ agentId, actor, reason = 'manual' }) {
    admin(actor); identifier(agentId); identifier(reason);
    const cached = this.cache.get(agentId)?.policy;
    const prior = this.blocked.get(agentId);
    const notice = { agentId, hashes: [...new Set([...(cached?.blockedHashes || []), ...(prior?.hashes || []), ...(cached?.canaryHash ? [cached.canaryHash] : [])])], epoch: Math.max(cached?.rollbackEpoch || 0, prior?.epoch || 0) + 1, stableHash: cached?.stableHash || prior?.stableHash };
    this.applyRollbackNotice(notice); // Happens before any database or network work.
    const operation = { id: randomUUID(), agentId, actorId: actor.id, reason };
    this.pending.set(agentId, operation);
    Promise.resolve().then(() => this.broadcast(notice)).catch(() => {});
    const persistence = this.persistRollback(agentId);
    return { ...notice, localApplied: true, persistence };
  }
  async persistRollback(agentId) {
    const operation = this.pending.get(agentId);
    if (!operation) return { persisted: true };
    try {
      const policy = await this.store.rollback(operation);
      if (this.pending.get(agentId)?.id === operation.id) this.pending.delete(agentId);
      const local = this.blocked.get(agentId); local.epoch = Math.max(local.epoch, policy.rollbackEpoch); local.stableHash ||= policy.stableHash;
      local.policy = { ...policy, mode: 'off', weight: 0, rollbackEpoch: local.epoch, blockedHashes: [...new Set([...policy.blockedHashes, ...local.hashes])] };
      this.cache.delete(agentId); return { persisted: true, rollbackEpoch: policy.rollbackEpoch };
    } catch { return { persisted: false, code: 'ROLLBACK_PERSISTENCE_PENDING' }; }
  }
  async flushRollbacks() { return Promise.all([...this.pending.keys()].map((agent) => this.persistRollback(agent))); }
  async resumeNewCandidate({ actor, input }) {
    admin(actor);
    if (this.pending.has(input.agentId)) fail('ROLLBACK_PERSISTENCE_PENDING');
    const policy = await this.store.loadPolicy(input.agentId), local = this.blocked.get(input.agentId);
    if (!policy || !local || input.canaryHash === policy.canaryHash || local.hashes.includes(input.canaryHash)) fail('NEW_CANDIDATE_REQUIRED');
    if (input.mode && input.mode !== 'off') fail('NEW_CANDIDATE_STARTS_OFF');
    const next = createPolicy({ ...policy, ...input, mode: 'off', weight: 0, rollbackEpoch: policy.rollbackEpoch, blockedHashes: policy.blockedHashes });
    const result = await this.store.setPolicy(next);
    this.blocked.delete(input.agentId); this.cache.delete(input.agentId); return result;
  }
  async evidence(agentId, options = {}) { const policy = await this.policy(agentId); return computeABEvidence(policy, await this.store.cohort(agentId), { now: this.now(), ...options }); }
  async advance({ agentId, actor }) {
    admin(actor);
    if (this.blocked.has(agentId)) fail('CANARY_ROLLED_BACK');
    const result = await this.store.changePolicyAtomic(agentId, (policy, tasks) => {
      if (this.blocked.has(agentId) || policy.blockedHashes.includes(policy.canaryHash)) fail('CANARY_ROLLED_BACK');
      const since = Date.parse(policy.stageStartedAt), now = this.now(), at = new Date(now).toISOString();
      if (policy.mode === 'off') return { ...policy, mode: 'shadow', weight: 0, stageStartedAt: at, windowStart: at, windowEnd: null };
      if (now - since < 86400000) fail('ROLLOUT_DWELL_NOT_MET');
      const samples = tasks.filter((task) => task.agentHash === policy.canaryHash && !task.isEval && !task.isSeed && Date.parse(task.createdAt) >= since && Date.parse(task.createdAt) <= now);
      if (policy.mode === 'shadow') {
        const shadow = samples.filter((task) => task.isShadow);
        if (shadow.length < 50) fail('SHADOW_SAMPLE_UNDERPOWERED');
        if (shadow.some((task) => task.status !== 'completed' || task.contractPassed !== true || task.costSource !== 'live')) fail('SHADOW_CONTRACT_FAILED');
        return { ...policy, mode: 'canary', weight: 5, stageStartedAt: at };
      }
      if (policy.mode !== 'canary') fail('USE_SERVER_PROMOTION_GATE');
      const report = summarizeGuardrails(samples.filter((task) => !task.isShadow),{currency:policy.currency});
      if (!report.sufficient || report.breached) fail('CANARY_GUARDRAIL_NOT_MET');
      if (policy.weight === 5) return { ...policy, weight: 20, stageStartedAt: at };
      return { ...policy, mode: 'ab_50_50', weight: 50, stageStartedAt: at, windowStart: at, windowEnd: null };
    });
    this.cache.delete(agentId); return result;
  }
  async freezeExperiment({ agentId, actor }) {
    admin(actor);
    const result = await this.store.changePolicyAtomic(agentId, (policy) => {
      if (this.blocked.has(agentId) || policy.mode !== 'ab_50_50' || policy.windowEnd) fail('INVALID_FREEZE_STATE');
      return { ...policy, windowEnd: new Date(this.now()).toISOString() };
    });
    this.cache.delete(agentId); return result;
  }
  async promote({ agentId, actor }) {
    admin(actor);
    if (this.blocked.has(agentId)) fail('CANARY_ROLLED_BACK');
    const generation = this.generation.get(agentId) || 0;
    // store.promoteAtomic must read policy and ledger in the same serializable transaction.
    const result = await this.store.promoteAtomic(agentId, (policy, tasks) => {
      if (this.blocked.has(agentId) || generation !== (this.generation.get(agentId) || 0)) fail('CANARY_ROLLED_BACK');
      if (policy.mode !== 'ab_50_50' || policy.blockedHashes.includes(policy.canaryHash)) fail('INVALID_PROMOTION_STATE');
      const report = computeABEvidence(policy, tasks, { now: this.now() });
      if (!report.canPromote) fail('AB_NOT_SIGNIFICANT_OR_ROI_REGRESSED');
      return { report, actorId: actor.id };
    });
    if (this.blocked.has(agentId) || generation !== (this.generation.get(agentId) || 0)) fail('CANARY_ROLLED_BACK');
    this.cache.delete(agentId); return result;
  }
}
