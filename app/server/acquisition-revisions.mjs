import { digest } from '../eval/acquisition/campaign/ledger.mjs';
import { revisionCase } from '../eval/acquisition/campaign/revision-case.mjs';
import { evaluateStateRetention } from '../eval/revise-simulator.mjs';

export function ensureRevisionSchema(db) {
  db.exec('CREATE TABLE IF NOT EXISTS acquisition_revisions (' +
    'owner_id TEXT NOT NULL, experiment TEXT NOT NULL, instance_sha TEXT NOT NULL, thread_sha TEXT NOT NULL, ' +
    'payload_sha TEXT NOT NULL, receipt_json TEXT NOT NULL, PRIMARY KEY(owner_id,instance_sha), UNIQUE(owner_id,thread_sha))');
}

function check(condition, status=400) {
  if (!condition) {
    const code = status === 400 ? 'ACQUISITION_REVISION_INVALID' : 'ACQUISITION_REVISION_CONFLICT';
    throw Object.assign(new Error(code),{status,code});
  }
}

// Store only the hash-checked retention receipt. Never ingest free-form
// drafts into the user funnel or determine success from a submitted score.
export function importRevision(db,input,ownerId) {
  const { experiment, trial } = input || {};
  check(typeof experiment === 'string' && !Object.hasOwn(input,'ownerId') && trial?.status === 'completed' &&
    trial.admission === 'simulation_only' && !Object.hasOwn(trial,'ownerId'));
  const batch = db.prepare('SELECT meta_json FROM acquisition_batches WHERE owner_id=? AND experiment=? LIMIT 1').get(ownerId,experiment);
  check(batch,409);
  const study = JSON.parse(batch.meta_json), {target,steps} = trial;
  const arm = trial.hash === study.hash ? 'candidate' : 'stable';
  check(trial.hash === (arm === 'candidate' ? study.hash : study.stableHash) &&
    target?.nativeEngine === study.nativeEngine && target?.agentVersion === (arm === 'candidate' ? study.version : study.stableVersion) &&
    target.runtime === 'actual-learn-codex-harness' && target.upstreamModel === study.model &&
    trial.model === study.model && typeof target.instanceId === 'string' && target.instanceId &&
    Array.isArray(steps) && steps.length === revisionCase.revisions.length+2 &&
    new Set(steps.map(s=>s?.turnId)).size === steps.length);
  const drafts = [];
  const evidence = steps.map((step,i) => {
    const last = i === steps.length-1, artifact = step?.documents?.[0];
    check(typeof step?.threadId === 'string' && step.threadId && typeof step.taskId === 'string' && step.taskId &&
      typeof step.turnId === 'string' && step.turnId && step.threadId === steps[0].threadId && step.taskId === steps[0].taskId &&
      step.action === (last ? 'confirm' : i ? 'revise' : 'plan') && step.status === (last ? 'completed' : 'waiting') &&
      (step.action !== 'revise' || step.note === revisionCase.revisions[i-1]) &&
      Array.isArray(step.documents) && step.documents.length === 1 &&
      artifact?.locator === (last ? 'outputs/simulation.md' : 'outputs/review-' + i + '.md') &&
      typeof artifact.content === 'string' && artifact.content.trim() && digest(artifact.content) === artifact.revision);
    const result = evaluateStateRetention({mustRetainAcrossRevisions:revisionCase.mustRetainAcrossRevisions,
      finalText:artifact.content,draftSnapshots:drafts});
    drafts.push({text:artifact.content});
    return {action:step.action,sha256:artifact.revision,missing:result.droppedAcrossRevisions,
      dropped:result.seenInDraftThenDropped};
  });
  const sha = digest(trial), instance = digest(target.instanceId), thread = digest(steps[0].threadId);
  const old = db.prepare('SELECT * FROM acquisition_revisions WHERE owner_id=? AND (instance_sha=? OR thread_sha=?)')
    .get(ownerId,instance,thread);
  check(!old || (old.experiment === experiment && old.payload_sha === sha),409);
  const receipt = {arm, thread, evidence, passed:evidence.every(e=>!e.missing.length), admission:'simulation_only'};
  if (!old) db.prepare('INSERT INTO acquisition_revisions VALUES(?,?,?,?,?,?)')
    .run(ownerId,experiment,instance,thread,sha,JSON.stringify(receipt));
  return {...receipt,duplicate:Boolean(old)};
}
