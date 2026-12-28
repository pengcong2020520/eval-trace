import { parse } from './contracts.mjs';
import { delivered, readEvaluations } from './evaluation-receipts.mjs';
import { stabilityEvidence } from './cause-evidence.mjs';
import { diagnoseRequest } from './trace-diagnosis.mjs';

const list=v=>Array.isArray(v)?v:[];
const status=v=>['pass','passed'].includes(v)?'passed':['fail','failed','blocked'].includes(v)?'failed':'unknown';

// Preserve producer claims separately. A missing receipt, duplicate claim or
// disagreement must not acquire the authority of a measured verdict.
function gate(t,layer,observation) {
  const claims=list(t.metadata.gates).filter(g=>g?.layer===layer);
  const reported=claims.length===1?status(claims[0].status):'unknown';
  const conflict=claims.length>1?'duplicate_claim':reported!=='unknown'&&observation.status!=='unknown'&&
    reported!==observation.status?'disagreement':null;
  return {layer,...observation,reported,measured:!conflict&&observation.status!=='unknown',
    ...(conflict?{status:'unknown',reason:conflict,observed:observation.status}:{})};
}

function rules(t,analysis,independent,delivery) {
  const {node,readable,matches}=delivery;
  const error=t.spans.find(s=>s.status==='ERROR');
  const failed=analysis.execution==='error';
  const required=t.metadata.requestTrace.receiptRequired===true;
  const checks=[
    {id:'execution',spanId:error?.spanId,passed:failed?false:t.status==='ok'?true:null},
    {id:'delivery',spanId:node?.spanId,passed:readable?matches:required&&!node?false:null},
    ...analysis.checks.filter(c=>c.rule).map(c=>({id:c.id,title:c.label,spanId:c.spanId,passed:c.passed})),
    ...independent.filter(c=>c.source==='rule').map(c=>({id:c.id,title:c.label,spanId:c.spanId,passed:c.passed})),
  ];
  const failure=checks.some(c=>c.passed===false),missing=checks.some(c=>c.passed!==true);
  return {source:'rules',checks,status:failure?'failed':missing?'unknown':'passed',
    reason:failure?'rule_failure':missing?'unverified_delivery':'rules_checked'};
}

function judge(analysis,independent,delivery,receipt,panel) {
  const scores=independent.filter(c=>c.source==='judge'&&typeof c.passed==='boolean');
  const votes=scores.map(c=>c.passed?'passed':'failed');
  if(receipt)votes.push(receipt.status);
  // Archived pairs were verified against the full dialogue and the final
  // delivery. Keep their two ballots independent of the session grade.
  const pair=panel?.spanId===delivery.node?.spanId&&list(panel?.evidence).length===2?panel:null;
  if(pair)for(const i of [0,1])votes.push(pair.rows.some(r=>r.blocking&&r.scores[i]<r.minimum)?'failed':'passed');
  const invalid=analysis.ratings.some(r=>!r.scored||!r.quoted);
  const reason=!delivery.matches?'unverified_delivery':invalid?'invalid_rating':
    !votes.length?(analysis.ratings.length?'unbound_rating':'missing_judge'):
    pair?.status==='split'||new Set(votes).size>1?'disagreement':null;
  return {source:'judge',status:reason?'unknown':votes[0],reason:reason??'judge_scored',
    votes:votes.length,receipt,checks:[...scores.map(c=>({id:c.id,title:c.label,passed:c.passed,spanId:c.spanId})),
      ...(receipt?.checks??[]),...list(pair?.rows).filter(r=>r.blocking).map(r=>({id:r.name,
        title:r.name,reason:r.scores.join(' / '),passed:r.status==='split'?null:r.status==='agree',spanId:pair.spanId}))]};
}

function stability(panel) {
  const trials=panel.trials.length;
  const reason=panel.status==='not_scheduled'?'not_scheduled':panel.repeat<2?'single_trial':panel.reason;
  const status=reason?'unknown':panel.status==='all_passed'?'passed':
    ['all_failed','unstable'].includes(panel.status)?'failed':'unknown';
  return {source:'trials',status,reason:reason??panel.status,trials,repeat:panel.repeat,
    missing:panel.repeat==null?null:Math.max(panel.repeat-trials,0),samples:panel.trials};
}

// Read through on every detail request: a judge or another trial may arrive
// after the trace is sealed. Keep this projection out of release/admission SQL.
export function requestEvaluation(db,t,{analysis=diagnoseRequest(t.spans,t.metadata),
  stability:panel=stabilityEvidence(db,t),report}={}) {
  report??=parse(db.prepare('SELECT report_json FROM badcase_index WHERE trace_id=?').get(t.traceId)?.report_json);
  const {judge:receipt,session,evidenceHash}=readEvaluations(db,t);
  const delivery=delivered(t),checks=list(report?.independent);
  const gates=[gate(t,'L1',rules(t,analysis,checks,delivery)),
    gate(t,'L2',judge(analysis,checks,delivery,receipt,report?.panel)),gate(t,'L3',stability(panel))];
  return {version:1,admission:'diagnostic_only',traceId:t.traceId,sessionId:t.sessionId,
    position:t.metadata.requestTrace.position,evidenceHash,gates,complete:gates.every(g=>g.measured),session};
}
