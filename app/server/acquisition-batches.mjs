import { ensureRevisionSchema } from './acquisition-revisions.mjs';
import { digest } from '../eval/acquisition/campaign/ledger.mjs';
import { versionHash } from '../eval/acquisition/campaign/routing.mjs';
import { requiredUsersPerArm, wilson } from '../eval/ab-statistics.mjs';
import { rehearseAB, DESIGN } from './acquisition-drill.mjs';
import { diagnosticEvidence } from './acquisition-diagnostics.mjs';
import { agentStability } from './acquisition-stability.mjs';

export function ensureBatchSchema(db) {
  ensureRevisionSchema(db);
  db.exec('CREATE TABLE IF NOT EXISTS acquisition_batches (' +
    'run_id TEXT PRIMARY KEY REFERENCES acquisition_runs(run_id), owner_id TEXT NOT NULL, ' +
    'experiment TEXT, batch INTEGER, stage TEXT NOT NULL, plan_sha TEXT, meta_json TEXT NOT NULL, ' +
    'UNIQUE(owner_id,experiment,batch))');
}

// Register within the same transaction as the authenticated import. A new
// run ID must not permit counting the same synthetic population twice.
export function recordBatch(db, ownerId, report) {
  const { routing, runId, targets, subject } = report;
  if (db.prepare('SELECT 1 FROM acquisition_batches WHERE run_id=?').get(runId)) return;
  const fixed = ['course-acquisition-20261204','natural-v2:course-acquisition-20261204'];
  if (!routing && (!fixed.includes(report.seed) || !targets?.[0]?.upstreamModel)) return;
  let hash;
  try { hash = versionHash(subject); } catch { if (!routing) return; throw new Error('ACQUISITION_PACKAGE_INVALID'); }
  const { upstreamModel: model, nativeEngine, runtime } = targets[0];
  const identity = [model,nativeEngine,runtime,report.businessSha256];
  if (report.seed.startsWith('natural-v2:')) identity.push('natural-v2');
  const runtimeSha = digest(identity);
  if (!routing && (typeof nativeEngine !== 'string' || !nativeEngine || runtime !== 'actual-learn-codex-harness' ||
    !targets.every(t => t.agentVersion === subject.version && t.upstreamModel === model &&
      t.nativeEngine === nativeEngine && t.runtime === runtime))) return;
  const meta = { hash, runtimeSha, nativeEngine, model, version: subject.version,
    requests:Number.isSafeInteger(report.modelRequests) ? report.modelRequests : null,
    events: report.events.length, startedAt: Number.isFinite(Date.parse(report.startedAt)) ? new Date(report.startedAt).toISOString() : null };
  let plan = null;
  if (routing) {
    meta.stableHash = routing.policy.stableHash;
    meta.stableVersion = routing.stable.version;
    plan = digest([runtimeSha, meta.stableHash, meta.stableVersion, hash, meta.version]);
    const conflict = db.prepare('SELECT 1 FROM acquisition_batches WHERE owner_id=? AND experiment=? AND (batch=? OR plan_sha<>?)')
      .get(ownerId,routing.experiment,routing.batch,plan);
    if (conflict) throw Object.assign(new Error('ACQUISITION_BATCH_CONFLICT'), {status:409,code:'ACQUISITION_BATCH_CONFLICT'});
    if (routing.stage === 'ab_50_50') {
      const prior = db.prepare("SELECT run_id FROM acquisition_batches WHERE owner_id=? AND experiment=? AND stage='ab_50_50'")
        .all(ownerId,routing.experiment);
      const read = db.prepare('SELECT trace_id,evidence_json FROM acquisition_journeys WHERE run_id=?');
      const rows = [...prior,{run_id:runId}].flatMap(b => read.all(b.run_id)).map(row => {
        const e = JSON.parse(row.evidence_json);
        return {...e, arm:e.exposure.arm, traceId:row.trace_id};
      });
      meta.drill = rehearseAB(routing.policy,rows);
    }
  }
  db.prepare('INSERT INTO acquisition_batches VALUES (?,?,?,?,?,?,?)').run(runId,ownerId,
    routing?.experiment ?? null,routing?.batch ?? null,routing?.stage ?? 'stability',plan,JSON.stringify(meta));
}

function measure(rows) {
  const steps = rows.flatMap(r => r.steps);
  const attempts = rows.flatMap(r => r.judge.attempts);
  const n = predicate => rows.filter(predicate).length;
  const times = steps.map(s => s.execution?.elapsedMs).filter(Number.isFinite).sort((a,b) => a-b);
  return {
    users: new Set(rows.map(r => r.leadId)).size, journeys: rows.length, decisions: steps.length,
    p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null, timed: times.length,
    passedTurns: steps.filter(s => !s.failed).length,
    l1: n(r => r.l1Passed), goals: n(r => r.failedGoals?.length === 0), pending: n(r => r.review === 'pending'),
    judged: n(r => r.judge.attempts.some(a => a.criteria)), attempts: attempts.length,
    unavailable: attempts.filter(a => !a.criteria).length, warnings: n(r => r.judge.signals.some(s => s.startsWith('semantic:'))),
    comparable: n(r => r.judge.comparable), disagreements: n(r => r.judge.consistent === false),
    stable: n(r => r.arm === 'stable'), candidate: n(r => r.arm === 'candidate'),
    shadows: n(r => r.exposure?.shadow), shadowPassed: n(r => r.exposure?.shadow?.success),
    shadowDifferences: n(r => r.exposure?.shadow?.success && r.exposure.shadow.action !== r.steps[0]?.action),
    joined: n(r => r.joined), delivered: n(r => r.both), eligible: n(r => ['student','switcher','entrant'].includes(r.scenarioId)),
    stopped: n(r => r.stopped), handedOff: n(r => r.handedOff), replied: n(r => r.replied),
  };
}

function issues(rows) {
  const groups = new Map();
  for (const row of rows) {
    const reasons = new Set([...row.reasons,...row.failedGoals,...row.steps.flatMap(s => s.failedChecks),...row.judge.signals]);
    for (const code of reasons) {
      if (!groups.has(code)) groups.set(code, {code, traces: []});
      groups.get(code).traces.push({traceId: row.traceId, scenario: row.scenarioId, arm: row.arm, batch: row.batch});
    }
  }
  return [...groups.values()].sort((a,b) => b.traces.length - a.traces.length);
}

function experiment(rows,drill) {
  const ab = rows.filter(r => r.stage === 'ab_50_50');
  const arms = ['stable','candidate'].map(arm => {
    const group = ab.filter(r => r.arm === arm);
    const stats = measure(group);
    return { arm, ...stats, interval: stats.users ? wilson(stats.delivered,stats.users) : null };
  });
  // Planning scenario only. Never fit a success threshold to observed users
  // or infer online adoption, revenue or a winner from a sandbox receipt.
  return { arms, design:DESIGN, required:requiredUsersPerArm(DESIGN), probability:drill?.split.probability ?? null, drill };
}

export function acquisitionPilot(db, ownerId, selected, signals) {
  const active = db.prepare('SELECT experiment,meta_json FROM acquisition_batches WHERE owner_id=? AND experiment IS NOT NULL '+
    'ORDER BY (run_id=?) DESC,rowid DESC LIMIT 1').get(ownerId,selected ?? null);
  if (!active) return null;
  const meta = JSON.parse(active.meta_json);
  const batches = [], all = [];
  let drill = null;
  const read = db.prepare('SELECT j.id,j.trace_id,j.evidence_json,t.status FROM acquisition_journeys j '+
    'LEFT JOIN triage t ON t.task_id=j.id AND t.session_id=j.session_id AND t.step_index=0 AND t.owner_id=? WHERE j.run_id=? ORDER BY j.lead_id');
  const study = db.prepare('SELECT * FROM acquisition_batches WHERE owner_id=? AND (experiment=? OR '+
    '(experiment IS NULL AND json_extract(meta_json,\'$.runtimeSha\')=?)) ORDER BY rowid')
    .all(ownerId,active.experiment,meta.runtimeSha);
  for (const item of study) {
    const info = JSON.parse(item.meta_json);
    if (info.drill) drill = info.drill;
    const control = info.hash === meta.stableHash && info.version === meta.stableVersion;
    if (!item.experiment && !control && (info.hash !== meta.hash || info.version !== meta.version)) continue;
    const rows = read.all(ownerId,item.run_id).map(row => {
      const evidence = JSON.parse(row.evidence_json);
      return { ...evidence, ...signals(evidence), stage:item.stage, batch:item.batch, id:row.id,
        traceId:row.trace_id, review:row.status, arm:evidence.exposure?.arm || (control ? 'stable' : 'candidate'),
        judge:diagnosticEvidence(db,row.id) };
    });
    batches.push({ runId:item.run_id, stage:item.stage, batch:item.batch, startedAt:info.startedAt,
      requests:info.requests, events:info.events, ...measure(rows) });
    all.push(...rows);
  }
  const trials = all.filter(r => r.stage === 'stability');
  const revisions = db.prepare('SELECT receipt_json FROM acquisition_revisions WHERE owner_id=? AND experiment=? ORDER BY rowid')
    .all(ownerId,active.experiment).map(r=>JSON.parse(r.receipt_json));
  const stability = ['stable','candidate'].map(arm => {
    const group = trials.filter(r => r.arm === arm);
    const distinct = new Map(group.map(r => [r.leadId,r]));
    const users = [...distinct.values()].map(r => ({
      scenario:r.scenarioId, traceId:r.traceId, ...agentStability(db,r.id)
    }));
    const valid = users.filter(u => u.passHat3 != null);
    return { arm, users, revisions:revisions.filter(r=>r.arm===arm), ready:valid.length, total:users.length, passHat3:valid.length ?
      valid.reduce((sum,u) => sum + u.passHat3,0) / valid.length : null };
  });
  return { experiment:active.experiment, admission:'simulation_only', canPromote:false, model:meta.model,
    stable:meta.stableVersion, candidate:meta.version, batches, summary:measure(all),
    traffic:measure(all.filter(r => r.stage !== 'stability')), stability, ab:experiment(all,drill), issues:issues(all) };
}
