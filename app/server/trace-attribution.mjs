import { calibrationProjection } from '../eval/dataset-export.mjs';
// Hypotheses are derived only from observable receipts. They do not label a case.
const rules = new Map([
  ['context_bloat',['context','F1']], ['length_truncated',['generation',null]],
  ['task_failed',['execution',null]], ['session_mismatch',['session','F4']],
  ['cross_judge_disagreement',['judge',null]], ['judge_disagreement',['judge',null]],
  ['diagnostic_unavailable',['judge',null]],
]);
const sampled = new Set(['green_baseline_audit','stratified_positive_sample']);
export const isBlindView = url => url.searchParams.get('view') === 'blind';

export function blindQueueItem({id,taskId,status}) { return {id,taskId,status}; }
export function blindMaterial({id,status,input,output}) { return {id,status,input,output}; }

export function traceAttribution(item, { snapshot } = {}) {
  const spans = (snapshot?.spans || []).filter(s => s.traceId === item.traceId && s.spanId);
  const errors = spans.filter(s => s.status === 'ERROR');
  const findings = [];
  if (errors.length) findings.push({code:'span_error',stage:'execution',suggestedCategory:null,
    refs:errors.map(s=>s.spanId),basis:'observed'});
  for (const code of item.reasons.filter(r=>!sampled.has(r))) {
    const [stage,category] = rules.get(code) ?? ['review',null];
    const refs = (errors.length ? errors : spans.filter(s => !s.parentSpanId)).map(s=>s.spanId);
    findings.push({code,stage,suggestedCategory:refs.length ? category : null,refs,
      basis:refs.length ? 'hypothesis' : 'insufficient_evidence'});
  }
  return {admission:'diagnostic_only',traceId:item.traceId,source:'runtime-snapshot',
    coverage:snapshot?.truncated?'partial':spans.length?'spans':'unavailable',findings};
}

// Review progress counts human submissions only. A calibration export still
// needs independent review before a binary judge can measure sensitivity.
export function reviewProgress(db) {
  const classification = {}, calibration = new Map();
  let regression = 0, verified = 0, blind = 0;
  for (const row of db.prepare('SELECT case_json,tdd_status FROM cases').iterate()) {
    const c = JSON.parse(row.case_json);
    if (c.mode === 'blind') blind++;
    if (c.primaryFailure && c.verdict===0) classification[c.primaryFailure]=(classification[c.primaryFailure]||0)+1;
    if (c.targetDataset==='regression') {
      regression++;
      if (row.tdd_status==='verified_red_green') verified++;
    }
    const rubric = calibrationProjection(c)?.assertionSpec?.rubric;
    if (rubric) {
      const {id,version,instruction}=rubric;
      const key=JSON.stringify([id,version,instruction]);
      if (!calibration.has(key)) calibration.set(key,{id,version,pass:0,fail:0,requiresIndependentReview:true});
      const group=calibration.get(key);
      if (c.verdict===1) group.pass++; else group.fail++;
    }
  }
  return {classification,regression,verified,blind,calibration:[...calibration.values()]};
}
