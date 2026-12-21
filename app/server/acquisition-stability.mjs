import { digest } from '../eval/acquisition/campaign/ledger.mjs';
import { passHatK } from '../eval/metrics.mjs';

// Compare observed rule outcomes for the same simulated user and agent pack.
// A different version, a second judge, or another upload is never a new trial.
export function trialIdentity(run, leadId) {
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!validHash(run.businessSha256) || !validHash(run.populationSha256) ||
      !run.subject.files?.length || !run.subject.files.every(f=>f.path && validHash(f.sha256)) ||
      !run.targets?.length || !run.targets.every(t=>t.upstreamModel && t.nativeEngine && t.runtime)) return null;
  const models = new Set(run.targets.map(t=>JSON.stringify([t.upstreamModel,t.nativeEngine,t.runtime])));
  if (models.size !== 1) return null;
  const first = run.events.find(e=>e.lead_id===leadId && e.kind==='agent.started');
  if (!first?.payload.threadId) return null;
  const arm = run.routing?.assignments.find(r=>r.leadId===leadId)?.arm;
  const subject = arm ? run.routing[arm] : run.subject;
  const group = digest([leadId,run.seed,run.populationSha256,run.businessSha256,subject.version,
    subject.files.map(f=>[f.path,f.sha256]).sort(),[...models],run.sources[leadId],...(run.knowledge?[run.knowledge.archive]:[])]);
  return {group, execution:digest(first.payload.threadId)};
}

export function registerTrials(db,report,evidence) {
  const add = db.prepare('INSERT OR IGNORE INTO acquisition_trials VALUES(?,?,?,?)');
  for (const row of evidence) {
    const identity = trialIdentity(report,row.leadId);
    if (identity) add.run('acq-'+digest([report.runId,row.leadId]),identity.group,identity.execution,
      Number(row.reasons.length===0));
  }
}

export function agentStability(db,journeyId,includeTrials=false) {
  // Keep the conservative outcome on duplicates and link to that exact run.
  const rows = db.prepare('SELECT traceId,passed,at FROM (SELECT j.trace_id AS traceId,r.created_ms AS at,t.passed,'+
    'ROW_NUMBER() OVER (PARTITION BY t.execution_sha ORDER BY t.passed,r.rowid) AS n FROM acquisition_trials t '+
    'JOIN acquisition_trials ref ON t.group_sha=ref.group_sha '+
    'JOIN acquisition_journeys j ON j.id=t.journey_id JOIN acquisition_runs r ON r.run_id=j.run_id '+
    'JOIN acquisition_journeys origin ON origin.id=ref.journey_id JOIN acquisition_runs owner ON owner.run_id=origin.run_id '+
    'WHERE ref.journey_id=? AND r.owner_id=owner.owner_id) WHERE n=1 ORDER BY at,traceId').all(journeyId);
  const successes = rows.reduce((total,row)=>total+row.passed,0);
  return {basis:'imported-simulation-rules',trials:rows.length,successes,
    ...(includeTrials?{runs:rows.slice(-10)}:{}),
    passHat2:rows.length>=2?passHatK(successes,rows.length,2):null,
    passHat3:rows.length>=3?passHatK(successes,rows.length,3):null,eligibleForLive:false};
}
