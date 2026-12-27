import { hash, isObject, json } from './contracts.mjs';

const digest=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const text=(v,n=256)=>typeof v==='string' && !!v.trim() && v.length<=n && !v.includes('[REDACTED]');
const known=s=>s && s.status!=='ERROR' && !s.truncated;
const stage=s=>s.attributes?.stage;
const eligible=s=>known(s) && stage(s)==='generate' && text(s.model) &&
  ['instructions','payload','settings'].every(k=>digest(s.attributes[k])) && text(s.attributes.receipt);

// An imported pair is separate from zero-call deterministic replay. We can
// verify the binding and the one-field difference, not the provider or the
// truth of a producer's scores. It must not change any original assessment.
function readPair(probe,steps,receipts) {
  const base={spanId:probe.spanId};
  const failed=reason=>({...base,reason,outcome:'unverified'});
  const input=probe.input,output=probe.output;
  if (!known(probe) || !isObject(input) || !isObject(output) ||
      json([input,output]).includes('[REDACTED]')) return failed('missing_evidence');
  const writer=steps.find(s=>s.spanId===input.writerId);
  if (!eligible(writer) || writer.attributes.sequence>=probe.attributes.sequence) return failed('missing_source');
  const {request,field,replacement,criteria,evaluator}=input;
  if (!isObject(request) || !text(field,96) || ['constructor','prototype','__proto__'].includes(field) ||
      !Object.hasOwn(request,field) || !text(request[field],2048) || !text(replacement,2048) ||
      request[field]===replacement || !Array.isArray(criteria) || !criteria.length || criteria.length>32 ||
      !criteria.every(k=>text(k,96)) || new Set(criteria).size!==criteria.length || !digest(evaluator)) {
    return failed('invalid_change');
  }
  const original=hash(json(request)),altered=hash(json({...request,[field]:replacement}));
  const attrs=writer.attributes;
  if (original!==attrs.payload || original===altered) return failed('baseline_mismatch');
  function outcome(row,expected) {
    if (!isObject(row) || !text(row.receipt) || receipts.has(row.receipt) || row.model!==writer.model ||
      row.settings!==attrs.settings || row.instructions!==attrs.instructions || row.payload!==expected ||
      row.evaluator!==evaluator) return null;
    receipts.add(row.receipt);
    if (row.status==='blocked' && text(row.reason) && row.text==null && row.checks==null)
      return {status:'blocked',reason:row.reason};
    if (row.status!=='scored' || !text(row.text,4096) || !Array.isArray(row.checks) ||
      row.checks.length!==criteria.length || row.checks.some((c,i)=>!isObject(c) ||
        c.id!==criteria[i] || typeof c.passed!=='boolean')) return null;
    const failed=row.checks.filter(c=>!c.passed).map(c=>c.id);
    return {status:failed.length?'failed':'passed',text:row.text,failed};
  }
  const before=outcome(output.control,original),after=outcome(output.variant,altered);
  if (!before||!after) return failed('unmatched_pair');
  const from=before.status==='passed',to=after.status==='passed';
  const reported=from?(to?'both':'regressed'):to?'improved':'neither';
  const sent=steps.findLast(s=>stage(s)==='delivery');
  const assembly=steps.findLast(s=>stage(s)==='assemble'&&s.attributes.sequence<sent?.attributes.sequence);
  const bound=known(sent)&&known(assembly)&&sent.output?.status==='sent'&&
    assembly.input?.generationId===writer.spanId&&assembly.attributes.sequence>writer.attributes.sequence&&
    (!sent.input?.assemblyId||sent.input.assemblyId===assembly.spanId)&&
    text(assembly.output?.text,32768)&&sent.output.text===assembly.output.text;
  const exact=text(before.text,4096)&&before.text===writer.output?.text;
  const reason=!bound?'missing_link':before.status==='blocked'?'control_blocked':
    after.status==='blocked'?'variant_blocked':!exact?'baseline_mismatch':undefined;
  return {...base,writerId:writer.spanId,field,original:request[field],replacement,criteria,before,after,
    reported,reason,outcome:reason?'unverified':reported};
}
export function contrastEvidence(steps) {
  const probes=steps.filter(s=>stage(s)==='contrast' && s.attributes.operator==='paired_generation');
  const originals=steps.filter(s=>stage(s)==='generate').map(s=>s.attributes.receipt);
  const receipts=new Set(originals),seen=new Set();
  for (const p of probes) for (const run of [p.output?.control,p.output?.variant]) {
    if (seen.has(run?.receipt)) receipts.add(run?.receipt);
    seen.add(run?.receipt);
  }
  return probes.map(s=>readPair(s,steps,new Set(receipts)));
}

// Index only projections that can be followed from the final model output
// through assembly to a matching receipt. A change in the local wrapper, the
// rule set or a retry instruction is grounds to split groups.
export function generationKey(spans) {
  const steps=spans.filter(s=>s.parentSpanId).sort((a,b)=>a.attributes.sequence-b.attributes.sequence);
  const last=k=>steps.findLast(s=>stage(s)===k);
  const writer=last('generate'),assembly=last('assemble'),delivery=last('delivery'),checks=last('assessment');
  if (!eligible(writer)||!known(assembly)||!known(delivery)||!known(checks) ||
      !digest(checks.attributes.version) || delivery.output?.status!=='sent' ||
      assembly.input?.generationId!==writer.spanId || !text(writer.output?.text,8192) ||
      !text(assembly.output?.text,16384) || assembly.output.text!==delivery.output.text) return;
  const {prefix='',suffix=''}=assembly.output?.local??{};
  if (typeof prefix!=='string'||typeof suffix!=='string'||prefix+writer.output.text+suffix!==assembly.output.text) return;
  const {instructions,settings,payload,receipt}=writer.attributes;
  const spec=checks.output.checks.map(c=>[c.id,c.label,c.dimension]);
  return {key:hash(json([writer.model,instructions,settings,payload,prefix,suffix,checks.attributes.version,spec])),
    content:hash(writer.output.text),receipt:hash(receipt),spanId:writer.spanId};
}

export function linkRepeatedInputs(sessions) {
  const buckets=new Map();
  for (const s of sessions) for (const request of s.requests) {
    const meta=request.generation;
    delete request.generation;
    if (!meta||!s.complete||request.incomplete||request.business==='unknown'||!s.agentHash) continue;
    const key=json([s.caseId,s.cohort,s.agentHash,s.agentVersion,s.topic,s.channel,request.position,request.trigger,meta.key]);
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push({request,meta,trial:s.trial});
  }
  for (const entries of buckets.values()) {
    if (new Set(entries.map(e=>e.meta.receipt)).size!==entries.length||
        new Set(entries.map(e=>e.request.business)).size!==2 ||
        new Set(entries.map(e=>e.meta.content)).size<2) continue;
    // Keep response size linear even for large repeat counts.
    const exemplars=new Map();
    for (const e of entries) {
      const key=e.request.business;
      const alternatives=exemplars.get(key)??[];
      if (!alternatives.length || alternatives.length===1 && alternatives[0].meta.content!==e.meta.content)
        alternatives.push(e);
      exemplars.set(key,alternatives);
    }
    for (const e of entries) {
      const other=exemplars.get(e.request.business==='passed'?'failed':'passed')?.find(x=>x.meta.content!==e.meta.content);
      if (other) e.request.matched={spanId:e.meta.spanId,otherTraceId:other.request.traceId,trial:other.trial,count:entries.length};
    }
  }
}
