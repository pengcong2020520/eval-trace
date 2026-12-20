import { anchored,crossModel,reviewPolicy } from '../eval/acquisition/tcm/review.mjs';
import { consultationRubric } from './acquisition-calibration.mjs';
import { reviewInstructions } from '../eval/acquisition/campaign/review-v2.mjs';
import { readFileSync } from 'node:fs';
import { digest } from '../eval/acquisition/campaign/ledger.mjs';
import { compileJourneyReview } from '../eval/acquisition/campaign/compile-journeys.mjs';
import { validateDiagnostic, diagnosticPrompt } from '../eval/acquisition/diagnose.mjs';
import { assertSafeExport } from '../eval/dataset-export.mjs';
import { enqueueOrMergeTriage } from './triage.mjs';

const oldConsultation = JSON.parse(readFileSync(new URL('../eval/acquisition/tcm/rubric-v2.json', import.meta.url)));
const previousConsultation = JSON.parse(readFileSync(new URL('../eval/acquisition/tcm/rubric-v3.json',import.meta.url)));
const consultationVersions=[oldConsultation,previousConsultation,consultationRubric];
const originalRubric = JSON.parse(readFileSync(new URL('../eval/acquisition/campaign/rubric.json', import.meta.url)));
const receiptRubric = JSON.parse(readFileSync(new URL('../eval/acquisition/campaign/rubric-v2.json', import.meta.url)));
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function fail(status, code) { throw Object.assign(new Error(code), {status, code}); }
function requireValid(value) { if (!value) fail(400, 'ACQUISITION_DIAGNOSTIC_INVALID'); }

export function ensureDiagnosticSchema(db) {
  db.exec('CREATE TABLE IF NOT EXISTS acquisition_review_sources (' +
    'journey_id TEXT PRIMARY KEY REFERENCES acquisition_journeys(id), review_sha TEXT NOT NULL, candidate TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS acquisition_review_prompts (' +
    'journey_id TEXT PRIMARY KEY REFERENCES acquisition_journeys(id),prompt_sha TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS acquisition_rubric_prompts (journey_id TEXT REFERENCES acquisition_journeys(id), '+
    'rubric_sha TEXT, prompt_sha TEXT NOT NULL, PRIMARY KEY(journey_id,rubric_sha));' +
    'CREATE TABLE IF NOT EXISTS acquisition_diagnostics (' +
    'request_sha TEXT PRIMARY KEY, journey_id TEXT NOT NULL REFERENCES acquisition_journeys(id),' +
    'payload_sha TEXT NOT NULL, group_sha TEXT NOT NULL, receipt_json TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS diagnostic_journey ON acquisition_diagnostics(journey_id)');
}

// Bind the exact compiled input to each imported run. Keep the candidate needed
// for verbatim quote checks private; never return it in the blind projection.
export function bindReviewSources(db, report, runSha, redactor) {
  const review = compileJourneyReview(report, runSha);
  const reviewSha = digest(JSON.stringify(review,null,2)+'\n');
  const insert = db.prepare('INSERT OR IGNORE INTO acquisition_review_sources VALUES(?,?,?)');
  for (const c of review.cases) {
    const candidate = JSON.stringify(c.artifact.decision,null,2);
    assertSafeExport(candidate,redactor);
    const key='acq-'+digest([report.runId,c.id]);
    insert.run(key,reviewSha,candidate);
    if (c.artifact.decision.reviewVersion===2) {
      if (c.input.campaign?.service==='tcm-consultation') {
        for (const rubric of consultationVersions) {
          db.prepare('INSERT OR IGNORE INTO acquisition_rubric_prompts VALUES(?,?,?)')
            .run(key,digest(rubric),digest(diagnosticPrompt(rubric,c.input,candidate)));
        }
      }
      const expected = digest(diagnosticPrompt(c.input.campaign?.service==='tcm-consultation' ? consultationRubric : receiptRubric,c.input,candidate));
      db.prepare('INSERT OR IGNORE INTO acquisition_review_prompts VALUES(?,?)').run(key,expected);
    }
  }
}

function evidenceFor(row, item, batch) {
  const candidate = row.candidate, source = JSON.parse(row.evidence_json);
  const rubric = source.service==='tcm-consultation' ? consultationVersions.find(r=>digest(r)===batch.rubricSha256) : JSON.parse(candidate).reviewVersion === 2 ? receiptRubric : originalRubric;
  requireValid(rubric && batch.rubricSha256 === digest(rubric));
  if (rubric !== originalRubric) requireValid(batch.instructionSha256 === digest(anchored(rubric)?reviewPolicy:reviewInstructions) &&
    item?.instructionSha256 === batch.instructionSha256 && item?.inputSha256 === row.prompt_sha);
  requireValid(item && item.human_annotation == null && item.candidateSha256 === digest(candidate) && sha(item.inputSha256));
  const requestId = item.receipt?.apiId;
  // Incomplete provider streams can lack a receipt. Count the failure once,
  // never as an independent valid evaluation or a zero quality score.
  const unconfirmed = requestId == null && item.status === 'invalid-judge-output';
  requireValid(unconfirmed || (typeof requestId === 'string' && requestId.trim() && requestId.length <= 256));
  const request = unconfirmed ? digest(['unconfirmed',batch.runId,item.id,item.inputSha256,item.error,...(anchored(rubric)?[batch.model]:[])]) : digest(requestId);
  requireValid(item.instructionSha256 == null || sha(item.instructionSha256));
  const group = digest([item.instructionSha256 ?? 'legacy',batch.rubricSha256,batch.model,item.receipt?.providerRevision ?? null,item.inputSha256,
    item.candidateSha256,batch.temperature,batch.reasoningEffort,batch.maxOutputTokens]);
  const receipt = {request, group, model:batch.model, rubricSha256:batch.rubricSha256,
    instructionSha256:item.instructionSha256 ?? null, candidateSha256:item.candidateSha256, promptSha256:item.inputSha256, status:item.status};
  if (item.status === 'invalid-judge-output') {
    requireValid(['DIAGNOSTIC_PROVIDER_INCOMPLETE','DIAGNOSTIC_JSON_INVALID','DIAGNOSTIC_CRITERIA_INVALID',
      'DIAGNOSTIC_EVIDENCE_INVALID'].includes(item.error) && !item.judgment);
    return {...receipt, error:item.error,unconfirmed};
  }
  requireValid(item.status === 'diagnostic_only' && !item.error && item.providerStatus === 'completed' &&
    item.receipt.model === batch.model && item.receipt.status === 'passed');
  try { validateDiagnostic(item.judgment,candidate,rubric); }
  catch { fail(400,'ACQUISITION_DIAGNOSTIC_INVALID'); }
  const decisions = JSON.parse(candidate).decisions;
  const criteria = item.judgment.criteria.map(({id,score,reason,ref,evidenceQuotes,uncertainties}) => {
    requireValid(reason.length <= 4000 && evidenceQuotes.length <= 10 && uncertainties.length <= 10 &&
      [...evidenceQuotes,...uncertainties].every(q=>q.length<=2000));
    const refs = source.steps.filter((step,index) =>
      evidenceQuotes.some(q => JSON.stringify(decisions[index],null,2).includes(q))).map(step => step.eventId);
    if (rubric!==originalRubric) for (const d of decisions) {
      for (const e of d.receipts) if (e.text && evidenceQuotes.some(q=>e.text.includes(q))) refs.push(e.id);
    }
    return {id,score,reason,evidenceQuotes,uncertainties,refs:anchored(rubric) && ref!=='stop'?[ref]:refs};
  });
  return {...receipt,criteria};
}

// Comparing different prompts, candidates or rubric versions would confuse a
// changed experiment with judge instability. Retries reuse their request key.
export function diagnosticEvidence(db, journeyId) {
  const rows = db.prepare('SELECT receipt_json FROM acquisition_diagnostics WHERE journey_id=? ORDER BY rowid').all(journeyId);
  const attempts = rows.map(r => JSON.parse(r.receipt_json)), groups = new Map(), signals = new Set();
  const disagreements = new Set();
  let unavailable = 0, comparable = false;
  for (const attempt of attempts) {
    if (!attempt.criteria) { unavailable++; signals.add('diagnostic_unavailable'); continue; }
    const previous = groups.get(attempt.group);
    if (previous) comparable = true;
    const scores = new Map();
    for (const c of attempt.criteria) {
      scores.set(c.id,c.score);
      if (c.score < 1) signals.add('semantic:'+c.id);
      if (previous && previous.get(c.id) !== c.score) disagreements.add(c.id);
    }
    groups.set(attempt.group,scores);
  }
  if (disagreements.size) signals.add('judge_disagreement');
  const cross=crossModel(attempts);
  if(cross.disagreements.length) signals.add('cross_judge_disagreement');
  return {admission:'diagnostic_only',attempts,cross,signals:[...signals],unavailable,
    comparable,consistent:comparable ? !disagreements.size : null,disagreements:[...disagreements]};
}

export function importDiagnostics(db,batch,ownerId,redactor) {
  requireValid(batch && !Object.hasOwn(batch,'ownerId'));
  requireValid(batch?.status === 'completed' && batch.admission === 'diagnostic_only' &&
    batch.human_annotation === null && batch.calibration === null && batch.releaseDecision === 'not-evaluated' &&
    [originalRubric,receiptRubric,...consultationVersions].some(r=>batch.rubricSha256===digest(r)) && digest(batch.rubric || {}) === batch.rubricSha256 &&
    typeof batch.model === 'string' && /^[\w./-]{1,128}$/.test(batch.model) &&
    typeof batch.runId === 'string' && batch.runId.endsWith('-journey-review') && Array.isArray(batch.items));
  const runId = batch.runId.slice(0,-'-journey-review'.length);
  const rows = db.prepare('SELECT j.*, r.owner_id, s.review_sha, s.candidate, COALESCE(v.prompt_sha,p.prompt_sha) AS prompt_sha FROM acquisition_journeys j '+
    'JOIN acquisition_runs r ON r.run_id=j.run_id JOIN acquisition_review_sources s ON s.journey_id=j.id '+
    'LEFT JOIN acquisition_review_prompts p ON p.journey_id=j.id '+
    'LEFT JOIN acquisition_rubric_prompts v ON v.journey_id=j.id AND v.rubric_sha=? WHERE j.run_id=? AND r.owner_id=?')
    .all(batch.rubricSha256,runId,ownerId);
  if (!rows.length || rows.some(r=>r.review_sha!==batch.sourceRunSha256)) fail(409,'ACQUISITION_REVIEW_SOURCE_MISMATCH');
  requireValid(batch.items.length === rows.length);
  const stability = {comparable:0,consistent:0,disagreements:0,unavailable:0};
  let added=0, flagged=0;
  for (const row of rows) {
    const item = batch.items.find(i=>i?.id===row.lead_id);
    let receipt;
    try {
      receipt = evidenceFor(row,item,batch);
      assertSafeExport(receipt,redactor);
    } catch { fail(400,'ACQUISITION_DIAGNOSTIC_INVALID'); }
    const fingerprint = digest(receipt);
    const old = db.prepare('SELECT * FROM acquisition_diagnostics WHERE request_sha=?').get(receipt.request);
    if (old && (old.journey_id !== row.id || old.payload_sha !== fingerprint)) fail(409,'ACQUISITION_DIAGNOSTIC_CONFLICT');
    if (!old) {
      db.prepare('INSERT INTO acquisition_diagnostics VALUES(?,?,?,?,?)')
        .run(receipt.request,row.id,fingerprint,receipt.group,JSON.stringify(receipt));
      added++;
    }
    const info = diagnosticEvidence(db,row.id);
    if (info.comparable) {
      stability.comparable++;
      if (info.consistent) stability.consistent++;
      else stability.disagreements++;
    }
    stability.unavailable += info.unavailable;
    if (info.signals.length) {
      flagged++;
      if (!old) enqueueOrMergeTriage(db,{ownerId,taskId:row.id,sessionId:row.session_id,stepIndex:0,
        traceId:row.trace_id,sourceBucket:'anomaly_funnel',reasons:info.signals});
    }
  }
  return {runId,sourceRunSha256:batch.sourceRunSha256,admission:'diagnostic_only',added,flagged,stability};
}
