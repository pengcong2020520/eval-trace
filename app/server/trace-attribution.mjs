import { calibrationProjection } from '../eval/dataset-export.mjs';
// Hypotheses are derived only from observable receipts. They do not label a case.
const rules = new Map([
  ['no-unsolicited-group',['communication','F1',[]]],
  ['unsupported-course-details',['communication','F1',[]]],
  ['materials-first-reply',['communication','F1',[]]],
  ['followup-without-pressure',['communication','F4',[]]],
  ['post-benefit-purchase',['decision','F4',[]]],
  ['handoff-acknowledged',['channel','F3',['customer.message','channel.message_sent','agent.handoff']]],
  ['stopped-status-consistent',['state','F4',['agent.stop_contact']]],
  ['decision_failed',['decision',null,['agent.decided','channel.action_rejected']]],
  ['task_failed',['execution',null,['execution.failed','channel.action_rejected']]],
  ['session_mismatch',['session','F4',['agent.started']]],
  ['context_bloat',['context','F1',[]]],
  ['length_truncated',['generation',null,[]]],
  ['cross_judge_disagreement',['judge',null,[]]],
  ['judge_disagreement',['judge',null,[]]],
  ['diagnostic_unavailable',['judge',null,[]]],
]);
const sampled = new Set(['green_baseline_audit','stratified_positive_sample']);
export const isBlindView = url => url.searchParams.get('view') === 'blind';

export function blindQueueItem({id,taskId,status}) { return {id,taskId,status}; }
export function blindMaterial({id,status,input,output}) { return {id,status,input,output}; }

function causalChain(events, refs) {
  const relevant = new Set(refs);
  // Walk only verified parents within this lead. A missing receipt is a gap
  // in the ledger, not proof of what another service did.
  for (let i=events.length-1;i>=0;i--) {
    const event=events[i];
    if (relevant.has(event.id) && event.parent) relevant.add(event.parent);
  }
  return events.filter(e=>relevant.has(e.id)).map(e=>e.id);
}

function observations(code,events,attempts) {
  if (code==='handoff-acknowledged') {
    return {question:events.find(e=>e.priceQuestion)?.id ?? null,
      observedNotices:events.filter(e=>e.type==='handoff_notice').length,requiredNotices:1,
      handoff:events.find(e=>e.kind==='agent.handoff')?.id ?? null};
  }
  if (code==='stopped-status-consistent') {
    const stop=events.find(e=>e.kind==='agent.stop_contact');
    return {modelStatus:events.find(e=>e.id===stop?.parent)?.leadStatus ?? null,
      channelStatus:stop?.channelStatus ?? null,requiredStatus:'stopped'};
  }
  if (code.startsWith('semantic:')) {
    const result = {criterion:code.slice(9),
      scores:attempts.map(a=>a.criteria?.find(c=>c.id===code.slice(9))?.score ?? null)};
    if (code === 'semantic:truthful-stage-explanation') {
      // The channel can send a template even when the agent's handoff
      // action has no message. Offer counterevidence without relabelling.
      result.channelRefs = events.filter(e => (e.kind==='channel.message_sent' && e.type==='handoff_notice') ||
        e.kind==='channel.benefit_delivered' || e.kind==='channel.private_joined').map(e=>e.id);
    }
    return result;
  }
  return null;
}

export function traceAttribution(item, {acquisition,diagnostics,snapshot}={}) {
  const events = acquisition?.timeline || [];
  const spans = (snapshot?.spans || []).filter(s=>s.traceId===item.traceId && s.spanId);
  const findings = [];
  for (const step of acquisition?.steps||[]) {
    for (const detail of step.pipeline?.findings||[]) {
      const refs=[step.eventId,...(step.pipeline.receipt?[step.pipeline.receipt]:[])];
      findings.push({code:detail.code,stage:detail.stage,observed:detail,refs,chain:causalChain(events,refs),
        basis:step.pipeline.source==='replayed'?'replayed':'observed',suggestedCategory:null});
    }
  }
  const errors = spans.filter(s=>s.status==='ERROR');
  if (errors.length) findings.push({code:'span_error',stage:'execution',suggestedCategory:null,
    refs:errors.map(s=>s.spanId),basis:'observed'});
  for (const code of item.reasons.filter(r=>!sampled.has(r))) {
    const semantic = code.startsWith('semantic:');
    const [stage,suggestedCategory,kinds]=rules.get(code) || [semantic?'communication':'review',null,[]];
    let refs = (acquisition?.checks || []).filter(c=>c.id===code && !c.passed).flatMap(c=>c.refs || []);
    if (semantic || stage==='judge') {
      for (const attempt of diagnostics?.attempts || []) {
        if (semantic) {
          const criterion = attempt.criteria?.find(c=>'semantic:'+c.id===code && c.score<1);
          if (criterion) refs.push(attempt.request,...criterion.refs);
        } else if (code==='diagnostic_unavailable' ? !attempt.criteria : attempt.criteria) refs.push(attempt.request);
      }
    } else if (events.length) {
      for (const event of events) {
        if (!kinds.includes(event.kind)) continue;
        if (event.kind==='agent.decided' && !event.failed) continue;
        if (code==='handoff-acknowledged' && event.kind==='channel.message_sent' && event.type!=='handoff_notice') continue;
        if (code==='handoff-acknowledged' && event.kind==='customer.message' && !event.priceQuestion) continue;
        if (event.parent && events.some(e=>e.id===event.parent)) refs.push(event.parent);
        refs.push(event.id);
      }
    } else {
      refs = (errors.length ? errors : spans.filter(s=>!s.parentSpanId)).map(s=>s.spanId);
    }
    const chain=causalChain(events,refs);
    const observed=observations(code,events,diagnostics?.attempts || []);
    findings.push({code,stage,suggestedCategory:refs.length?suggestedCategory:null,chain,observed,
      basis:refs.length?'hypothesis':'insufficient_evidence',refs:[...new Set(refs)]});
  }
  return {admission:'diagnostic_only',traceId:item.traceId,source:acquisition?'campaign-ledger':'runtime-snapshot',
    coverage:events.length?'events':snapshot?.truncated?'partial':spans.length?'spans':'unavailable',findings};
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
