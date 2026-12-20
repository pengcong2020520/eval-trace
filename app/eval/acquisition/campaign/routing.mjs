import { FREE_MODEL } from '../models.mjs';
import { createRolloutEngine, ensureRolloutPolicy, rolloutBucket } from '../../../server/rollout.mjs';
import { digest } from './ledger.mjs';

export const AGENT = 'lead-acquisition';
export const WEIGHTS = Object.freeze({ shadow: 0, canary_5: 5, canary_20: 20, ab_50_50: 50 });
export const PACKAGE_FILES = ['agent.json','role.md','skills/task-guide/SKILL.md','skills/task-guide/references/business.md',
  'skills/task-guide/references/platform-sandbox.md','workflows/README.md'];

export function versionHash(subject) {
  if (!subject || !/^\d+\.\d+\.\d+$/.test(subject.version) || subject.files?.length !== PACKAGE_FILES.length ||
      PACKAGE_FILES.some((file,i) => subject.files[i]?.path !== file || !/^[a-f0-9]{64}$/.test(subject.files[i].sha256)))
    throw new Error('ACQUISITION_PACKAGE_INVALID');
  return digest(subject.files.map(f => [f.path, f.sha256]));
}

export function assignmentPolicy({ experiment, stage, batch, stable, candidate }) {
  if (typeof experiment !== 'string' || !/^[a-z0-9-]{1,48}$/.test(experiment) || !Object.hasOwn(WEIGHTS,stage) ||
      !Number.isInteger(batch) || batch < 1 || batch > 9999) throw new Error('ACQUISITION_PLAN_INVALID');
  const stableHash = versionHash(stable), canaryHash = versionHash(candidate);
  if (stableHash === canaryHash || stable.version === candidate.version) throw new Error('ACQUISITION_VARIANTS_IDENTICAL');
  return { experimentId: experiment + (stage === 'ab_50_50' ? '-ab' : '-gray'),
    mode: stage.startsWith('canary_') ? 'canary' : stage, canaryWeightPct: WEIGHTS[stage],
    stableVersion: stable.version, stableHash, canaryVersion: candidate.version, canaryHash };
}

function matchesPilot(seed,{experiment,batch}) {
  const legacy = 'pilot-v1:' + experiment + ':' + batch;
  return seed===legacy || seed==='natural-v2:'+legacy;
}

// Use the application's actual rollout engine, with a policy local to this
// campaign ledger. No production session or task is created by a simulation.
export function configureCampaign(ledger, population, plan) {
  const policy = assignmentPolicy(plan);
  if (!matchesPilot(population.seed,plan)) throw new Error('ACQUISITION_BATCH_MISMATCH');
  ensureRolloutPolicy(ledger.db);
  const engine = createRolloutEngine({ db: ledger.db, provider: { agentId: AGENT }, instanceId: AGENT });
  engine.configure(policy);
  const assignments = population.actors.map(({ lead_id: leadId }) => {
    const route = engine.resolveSession(leadId);
    return { leadId, bucket: rolloutBucket(AGENT, policy.experimentId, leadId),
      arm: route.variant === policy.canaryVersion ? 'candidate' : 'stable', version: route.variant, hash: route.hash };
  });
  // The redactor treats repeated object references as cycles. Keep the
  // candidate manifest independent from the top-level subject.
  return { ...plan, candidate: structuredClone(plan.candidate), policy, assignments, admission: 'simulation_only' };
}

// A worker is bound to one package. Grouping by worker happens only after
// independent, sticky assignment. No outcome influences assignment.
export function allocateWorkers(ledger, routing) {
  const groups = ['stable','candidate'].map(arm => routing.assignments.filter(r => r.arm === arm));
  const slots = ledger.slots;
  if (slots < 2) throw new Error('ACQUISITION_WORKERS_REQUIRED');
  const stableCount = groups[0].length === 0 ? 0 : groups[1].length === 0 ? slots :
    Math.max(1, Math.min(slots - 1, Math.round(slots * groups[0].length / routing.assignments.length)));
  const workers = Array.from({ length: slots }, (_, i) => i < stableCount ? 'stable' : 'candidate');
  const assign = ledger.db.prepare('UPDATE leads SET slot=? WHERE id=? AND thread_id IS NULL');
  for (const [arm, rows] of groups.entries()) {
    // Pair opposite ends of the queue to spread slow multi-turn leads.
    const count = arm ? slots - stableCount : stableCount;
    for (const [i, row] of rows.entries()) {
      const slot = (arm ? stableCount : 0) + (i % (count * 2) < count ? i % count : count - 1 - i % count);
      if (assign.run(slot, row.leadId).changes !== 1) throw new Error('ACQUISITION_ALLOCATION_MISMATCH');
    }
  }
  return workers;
}

// Import is a second trust boundary. Recompute the expected bucket and
// compare every observed dispatch with its pinned target and event hash.
export function validateRouting(report, population) {
  const match = condition => { if (!condition) throw new Error('ACQUISITION_ROUTING_INVALID'); };
  const routing = report.routing;
  if (!routing) {
    match(!report.seed.startsWith('pilot-v1:') && !report.events[0].payload.routingSha256);
    return new Map();
  }
  // Early pilot exports shared the subject object. Only accept that
  // exact alias when the original event digest verifies the whole plan.
  if (routing.candidate === '[CIRCULAR]') routing.candidate = structuredClone(report.subject);
  const policy = assignmentPolicy(routing);
  match(typeof routing.experiment === 'string' && routing.admission === 'simulation_only' &&
    matchesPilot(report.seed,routing) &&
    report.events[0].payload.routingSha256 === digest(routing) && digest(policy) === digest(routing.policy) &&
    digest(report.subject) === digest(routing.candidate) && routing.assignments.length === population.actors.length);
  match(report.targets.length === (routing.stage === 'shadow' ? 5 : 4) &&
    report.targets.every((t,i) => t.label === (i === 4 ? 'shadow' : 'campaign-operator-' + i) &&
      typeof t.instanceId === 'string' && t.instanceId && t.runtime === 'actual-learn-codex-harness' && t.upstreamModel === FREE_MODEL && typeof t.nativeEngine === 'string' && t.nativeEngine &&
      t.nativeEngine === report.targets[0].nativeEngine && ['stable','candidate'].includes(t.arm) &&
      t.agentVersion === routing[t.arm].version && t.packageHash === versionHash(routing[t.arm])) &&
    new Set(report.targets.map(t => t.instanceId)).size === report.targets.length &&
    /^[a-f0-9]{64}$/.test(report.businessSha256) && report.releaseDecision === 'not-evaluated' &&
    report.human_annotation === null);
  const routes = new Map(), shadowThreads = new Set(), primaryThreads = new Set();
  for (const actor of population.actors) {
    const id = actor.lead_id;
    const bucket = rolloutBucket(AGENT, policy.experimentId, id);
    const arm = bucket < policy.canaryWeightPct ? 'candidate' : 'stable';
    const route = routing.assignments.find(r => r.leadId === id);
    match(route?.bucket === bucket && route.arm === arm && route.version === routing[arm].version &&
      route.hash === versionHash(routing[arm]));
    const events = report.events.filter(e => e.lead_id === id);
    const starts = events.filter(e => e.kind === 'agent.started');
    match(!primaryThreads.has(starts[0]?.payload.threadId));
    for (const start of starts) {
      const { slot, exposure, threadId } = start.payload, target = report.targets[slot];
      match(Number.isSafeInteger(slot) && slot >= 0 && slot < 4 && target?.label === 'campaign-operator-' + slot &&
        target.agentVersion === route.version && target.packageHash === route.hash && target.arm === arm &&
        digest(exposure) === digest(route) && threadId && threadId === starts[0].payload.threadId);
      primaryThreads.add(threadId);
    }
    const shadows = events.filter(e => e.kind === 'shadow.observed');
    match(shadows.length === Number(routing.stage === 'shadow' && starts.length > 0));
    const mirror = shadows[0]?.payload;
    if (mirror) {
      const target = report.targets.find(t => t.label === 'shadow');
      match(target?.packageHash === policy.canaryHash && target.agentVersion === policy.canaryVersion &&
        mirror.packageHash === policy.canaryHash && mirror.inputSha256 === starts[0].payload.inputSha256 &&
        shadows[0].parent === starts[0].id && !events.some(e => e.parent === shadows[0].id) &&
        typeof mirror.success === 'boolean' && (!mirror.success || (mirror.threadId && mirror.taskId &&
          /^[0-9a-f]{64}$/.test(mirror.artifactSha256) && !mirror.error)));
      if (mirror.threadId) {
        match(!shadowThreads.has(mirror.threadId));
        shadowThreads.add(mirror.threadId);
      }
    }
    routes.set(id, { ...route, dispatched: starts.length > 0, shadow: mirror || null });
  }
  match([...shadowThreads].every(id => !primaryThreads.has(id)));
  return routes;
}
