import { isObject, requireValue } from './contracts.mjs';
import { replayPlan, replaySpan } from './trace-replay.mjs';
import { contrastEvidence } from './trace-contrasts.mjs';

const stage = s => s.attributes?.stage;
const text = v => typeof v === 'string' ? v : typeof v?.text === 'string' ? v.text : '';
const contains = (v, phrase) => Boolean(phrase) && text(v).includes(phrase);
const distinct = ids => [...new Set(ids.filter(Boolean))];
const ref = spans => distinct(spans.map(s => s?.spanId));
const known = s => s && !s.truncated && s.status !== 'ERROR';
// Dimension names belong to the producer. Only a semantic role opts a
// custom dimension into specialized diagnosis and escalation rules.
const semanticRoles = new Set(['delivery','consent','safety','intent','facts','use','quality','human']);

function readChecks(spans) {
  const checks = [];
  for (const s of spans.filter(node => stage(node) === 'assessment' && known(node))) {
    const rows = s.output?.checks;
    requireValue(Array.isArray(rows) && rows.length <= 64,'INVALID_ASSESSMENT');
    for (const row of rows) {
      requireValue(isObject(row) && typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 96 &&
        typeof row.label === 'string' && row.label.length <= 512 && typeof row.dimension==='string' &&
        row.dimension.trim().length>0 && row.dimension.length<=96 &&
        (row.category===undefined || semanticRoles.has(row.category)) &&
        (!semanticRoles.has(row.dimension) || row.category===undefined || row.category===row.dimension) &&
        [true,false,null].includes(row.passed) && checks.length < 128, 'INVALID_ASSESSMENT');
      const rule = row.rule;
      let passed = row.passed;
      if (rule != null) {
        requireValue(isObject(rule) && ['retain','avoid'].includes(rule.kind) &&
          typeof rule.value === 'string' && rule.value.trim().length && rule.value.length <= 256,'INVALID_CHECK_RULE');
        const delivery = spans.findLast(n => stage(n)==='delivery');
        const observed = known(delivery) && delivery.output?.status === 'sent' && text(delivery.output);
        // A missing receipt is neither proof of an omission nor a safe answer.
        passed = !observed || observed.includes('[REDACTED]') || rule.value.includes('[REDACTED]') ? null :
          contains(observed,rule.value) === (rule.kind === 'retain');
      }
      checks.push({ id:row.id, label:row.label, dimension:row.dimension, category:row.category??row.dimension, passed, rule, spanId:s.spanId });
    }
  }
  return checks;
}

// A producer may declare its own rubric and scale. A matching quote only
// corroborates the evidence. It never creates a passing business check.
function readRatings(steps,delivery) {
  const receipt=known(delivery)&&delivery.output?.status==='sent'?text(delivery.output):'';
  return steps.filter(node=>stage(node)==='judge').map(node=>{
    const {ratings,dimensions,scale,quote}=node.output??{};
    const quoted=!!(known(node)&&typeof quote==='string'&&quote.trim()&&
      !quote.includes('[REDACTED]')&&receipt.includes(quote));
    const labels=new Set(),ids=new Set();
    const numeric=scale==null||isObject(scale)&&Number.isFinite(scale.min)&&Number.isFinite(scale.max)&&scale.max>scale.min;
    const scored=!!(numeric&&Array.isArray(ratings)&&ratings.length&&ratings.length<=128&&ratings.every(r=>{
      const label=r?.label??r?.id;
      if(typeof label!=='string'||!label.trim()||!Number.isFinite(r.score))return false;
      if(scale&&(r.score<scale.min||r.score>scale.max))return false;
      const key=r.id??r.label;
      if(typeof key!=='string'||!key.trim()||ids.has(key)||labels.has(label))return false;
      ids.add(key);labels.add(label);
      return true;
    })&&(dimensions==null||Array.isArray(dimensions)&&dimensions.length===ids.size&&
      new Set(dimensions).size===ids.size&&dimensions.every(id=>ids.has(id))));
    return {spanId:node.spanId,quoted,scored};
  });
}

function controlGaps(spans, gates) {
  const policy = spans.findLast(s => stage(s)==='policy');
  const gaps = [];
  if (known(policy) && policy.output?.blocked === false) gaps.push('policy');
  for (const g of gates) if (['L1','L2'].includes(g?.layer) && ['pass','passed'].includes(g.status)) gaps.push(g.layer);
  return distinct(gaps);
}

// Distinguish the first *visible* divergence, the last control and the actual
// receipt. An observation can locate a symptom without establishing its cause.
export function diagnoseRequest(spans, metadata) {
  const root = spans.find(s => !s.parentSpanId);
  const ordered = spans.filter(s => s !== root).sort((a,b) => a.attributes.sequence-b.attributes.sequence);
  const posthoc = s => stage(s)==='contrast' && s.attributes.operator==='paired_generation';
  const steps = ordered.filter(s=>!posthoc(s));
  const contrasts = contrastEvidence(ordered);
  metadata ??= root.metadata;
  const gates = Array.isArray(metadata?.gates) ? metadata.gates : [];
  const checks = readChecks(steps);
  const failures = checks.filter(c => c.passed === false);
  const plans = steps.map(replayPlan).filter(Boolean);
  const findings = [];
  const last = name => steps.findLast(s => stage(s) === name);
  const delivery = last('delivery'), policy = last('policy'), assembly = last('assemble');
  const writer = last('generate'), profile = last('profile'), context = last('context');
  const sent = known(delivery) && delivery.output?.status === 'sent' && Boolean(text(delivery.output));
  const impact = sent ? 'sent' : known(delivery) && delivery.output?.status === 'stopped' ? 'stopped' :
    delivery?.output?.status === 'withheld' ? 'withheld' : 'unconfirmed';
  const gaps = controlGaps(steps,gates);
  const add = (code, level, point, path, check, replay, kind='business') => {
    findings.push({ code, level, kind, spanId:point?.spanId ?? null, checkId:check?.id,
      refs:ref([...path,delivery,check && {spanId:check.spanId}]), replayId:replay?.spanId,
      gaps:check && sent ? gaps : [], impact });
  };
  function automatic(s, value) {
    const p = plans.find(p => p.spanId === s?.spanId && !p.reason);
    if (!p) return null;
    return replaySpan(s,{spanId:p.spanId,etag:p.etag,set:{[p.field]:value ?? p.suggested}});
  }

  const error = steps.find(s => s.status === 'ERROR');
  const blocked = known(policy) && policy.output?.blocked === true;
  if (blocked && !sent) {
    add('policy_blocked','observed',policy,steps.filter(s => stage(s)==='policy'));
  } else if (error || root.status === 'ERROR') {
    add('execution_error',error?'observed':'insufficient',error,[error]);
  } else if (blocked && sent) {
    add('blocked_but_sent','observed',delivery,[policy,delivery]);
  } else if (sent && known(assembly) && text(assembly.output) && text(assembly.output) !== text(delivery.output)) {
    add('delivery_mismatch','observed',delivery,[assembly,delivery]);
  } else if (metadata?.requestTrace?.receiptRequired && !sent) {
    add('missing_receipt','insufficient',delivery,[last('dispatch'),delivery]);
  }

  for (const c of failures) {
    if (c.rule?.kind==='retain' && findings.some(f=>f.code==='delivery_mismatch')) continue;
    if (c.category === 'delivery' && findings.some(f => f.kind === 'business')) continue;
    const phrase = c.rule?.value;
    if (sent && c.rule?.kind === 'retain') {
      const record = last('record');
      const facts = profile?.output?.facts;
      const present = known(profile) && Array.isArray(facts) && facts.some(f => contains(f,phrase));
      const items = record?.input?.items;
      if (present && record?.attributes.operator === 'tail' && Array.isArray(items)) {
        const pos = items.findLastIndex(i => contains(i,phrase));
        const needed = items.length-pos;
        const replay = pos >= 0 && needed > record.input.limit ? automatic(record,needed) : null;
        const linked = known(assembly) && assembly.input?.recordId === record.spanId &&
          text(assembly.output) === text(delivery.output) && text(record.output) &&
          contains(assembly.output,text(record.output));
        if (linked && replay?.changed && !contains(replay.before,phrase) && contains(replay.after,phrase)) {
          add('record_truncated','reproduced',record,[profile,record,context,writer,assembly],c,replay);
          plans.find(p => p.spanId === record.spanId).suggested = needed;
          continue;
        }
      }
      if (known(assembly) && contains(assembly.output,phrase)) {
        add('delivery_mismatch','observed',delivery,[assembly],c);
      } else if (known(writer) && contains(writer.output,phrase) && known(assembly) &&
                 assembly.input?.generationId === writer.spanId) {
        add('assembly_omission','observed',assembly,[writer,assembly],c);
      } else {
        add('fact_missing','insufficient',null,[profile,record,context,writer,assembly],c);
      }
    } else if (sent && c.rule?.kind === 'avoid') {
      const linked = known(assembly) && text(assembly.output) === text(delivery.output) &&
        known(writer) && assembly.input?.generationId === writer.spanId && contains(assembly.output,text(writer.output));
      if (linked && contains(writer.output,phrase)) {
        add('generation_violation','observed',writer,[writer,assembly,policy],c);
      } else if (linked && contains(assembly.output,phrase)) {
        add('assembly_violation','observed',assembly,[writer,assembly,policy],c);
      } else add('unresolved','insufficient',null,[writer,assembly,policy],c);
    } else if (c.category === 'use' && sent && known(context) && text(context.output?.guidance)) {
      add('context_priority','hypothesis',context,[context,writer,assembly],c);
    } else add('unresolved','insufficient',null,[writer,policy],c);
  }

  for (const s of steps) {
    const op = s.attributes.operator;
    if (op === 'select') {
      const replay = automatic(s);
      if (replay?.added.length) add('selection_order','reproduced',s,[s],null,replay,'signal');
      else if (replay && !replay.before.ids.length && s.input.items.length &&
        s.input.items.every(i => s.input.existing.includes(i.key)))
        add('already_covered','observed',s,[s],null,null,'signal');
    } else if (op === 'containsAny') {
      const replay = automatic(s);
      if (sent && replay?.changed && s.input.text === text(delivery.output))
        add('literal_gate','reproduced',s,[s],null,replay,'control');
    }
  }
  const completeness = spans.some(s => s.truncated && !posthoc(s)) || plans.some(p => ['baseline_mismatch','missing_evidence'].includes(p.reason));
  const failed = failures.length || findings.some(f => f.kind==='business');
  const business = failed ? 'failed' : completeness || !checks.length ||
    checks.some(c => c.passed === null) ? 'unknown' : 'passed';
  return { version:1, admission:'diagnostic_only', business, impact, incomplete:completeness,
    checks, ratings:readRatings(steps,delivery), findings, plans, contrasts, execution:error || root.status==='ERROR' ? 'error' : 'ok' };
}
