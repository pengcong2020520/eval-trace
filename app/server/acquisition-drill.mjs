import { DatabaseSync } from 'node:sqlite';
import { AGENT } from '../eval/acquisition/campaign/routing.mjs';
import { summarizeGuardrails, lowVolumeWarning } from '../eval/guardrails.mjs';
import { MONITOR_WINDOW, inspectSplit, nextStep } from '../eval/release-readiness.mjs';
import { createRolloutEngine, ensureRolloutPolicy } from './rollout.mjs';

// Illustrative sample-size assumptions only, independent of observed outcomes.
export const DESIGN = Object.freeze({ baselineRate:0.45, mde:0.1 });

// Inspect the five minutes preceding each actual completion. The simulated
// customer clock can jump by weeks and is never a monitoring timestamp.
export function observe(rows, thresholds) {
  const calls = rows.flatMap(r => r.steps.map(step => ({
    at: Date.parse(step.execution?.completedAt), elapsedMs:step.execution?.elapsedMs,
    traceId:r.traceId, eventId:step.eventId, cost:0, priceKnown:false,
    status:step.failed ? 'failed' : step.execution?.reviewRequired ? 'needs-review' : 'completed'
  }))).filter(t => Number.isFinite(t.at) && Number.isFinite(t.elapsedMs)).sort((a,b) => a.at - b.at);
  let start = 0, peak = 0, breach = null, warning = null;
  for (const [i,call] of calls.entries()) {
    while (calls[start].at < call.at - MONITOR_WINDOW) start++;
    const count = i - start + 1;
    peak = Math.max(peak,count);
    if (!warning && count < thresholds.minSamples) {
      const signal = lowVolumeWarning(calls.slice(start,i+1),thresholds);
      if (signal) warning = {at:call.at,...signal};
    }
    if (!breach && count >= thresholds.minSamples) {
      const result = summarizeGuardrails(calls.slice(start,i+1),{...thresholds,includePartial:true});
      if (result.breached) breach = { at:call.at, ...result };
    }
  }
  const slowest = calls.reduce((a,b) => !a || a.elapsedMs < b.elapsedMs ? b : a,null);
  return { peak, breach, warning, measured:calls.length, slowest:slowest && {traceId:slowest.traceId,
    eventId:slowest.eventId,elapsedMs:slowest.elapsedMs} };
}

// Replay the recorded allocation in a disposable policy store. Neither a
// successful rehearsal nor its rollback writes to live dispatch state.
export function rehearseAB(policy, rows) {
  const db = new DatabaseSync(':memory:');
  try {
    ensureRolloutPolicy(db);
    const engine = createRolloutEngine({ db,provider:{agentId:AGENT},instanceId:AGENT });
    const plan = engine.configure({ ...policy, ...DESIGN });
    const tasks = rows.map(r => {
      const route = engine.resolveSession(r.leadId);
      return { owner_id:r.leadId,agent_variant:r.agentVersion,agent_hash:r.exposure.hash,
        assigned:r.exposure.dispatched && route.hash === r.exposure.hash,
        status:r.reasons.includes('task_failed') ? 'failed' : 'completed' };
    });
    const split = inspectSplit(plan,tasks,Date.now());
    const candidates = rows.filter(r => r.arm === 'candidate' && r.exposure.dispatched);
    const window = observe(candidates,plan.thresholds);
    const gate = nextStep({policy:plan,managed:true,startedAt:null,now:Date.now(),
      stages:['L2','L3','security'].map(stage => ({stage,passed:false})),
      safety:{status:'simulation'}, ab:{reasonCodes:[...split.reasons,'SIMULATION_ONLY']} });
    const receipt = {split,window,thresholds:plan.thresholds,blockers:gate.blockers,rollback:null};
    if (candidates.length) {
      const after = engine.rollback();
      const blocked = candidates.filter(r => engine.dispatchBlock({agent_hash:r.exposure.hash})?.error === 'CANARY_ROLLED_BACK');
      receipt.rollback = { reason:window.breach ? 'SAFETY_BREACH' : 'SANDBOX_DRILL', blocked:blocked.length,
        candidates:candidates.length, routingOff:after.mode==='off' && !engine.resolveSession('fresh-lead'),
        stableAllowed:engine.dispatchBlock({agent_hash:policy.stableHash}) === null };
    }
    return receipt;
  } finally { db.close(); }
}
