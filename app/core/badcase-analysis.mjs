import { detectImplicitSignals, isKnownL1Error, positiveSampleDecision } from '../server/triage.mjs';
import defaults from '../eval/defaults.json' with { type: 'json' };
import { comparisonProof } from './regression-evidence.mjs';
import { diagnoseRequest } from './trace-diagnosis.mjs';
import { replaySpan } from './trace-replay.mjs';
import { hash, json } from './contracts.mjs';

export const message = x => typeof x === 'string' ? x :
  [x?.text,x?.content,x?.answer,x?.reply,x?.prompt].find(v=>typeof v==='string') ?? '';
const safe = s => !!s && !s.truncated && s.status!=='ERROR';
const includes = (s,v) => message(s).includes(v);
const list = x => Array.isArray(x)?x:[];
const stage = node => node.attributes.stage;
const weights = {reproduced:4,observed:3,hypothesis:2,insufficient:1};

// Track a required literal across boundaries. Seeing a matching word in a
// retrieved document does not establish that it was used to generate a reply.
function localize(check,steps,analysis,input) {
  const value=check.rule?.value;
  const last=k=>steps.findLast(n=>stage(n)===k);
  const writer=last('generate'), assembly=last('assemble');
  const profile=last('profile'),context=last('context');
  const chain=[];
  const point=(node,seen)=>{if(node)chain.push({stage:stage(node),spanId:node.spanId,seen:safe(node)?seen:null});};
  let special;
  if (value && !value.includes('[REDACTED]')) {
    const seenInput=input.some(m=>m.role==='user'&&includes(m.content,value));
    const facts=list(profile?.output?.facts),evidence=list(context?.output?.evidence);
    point(profile,Array.isArray(profile?.output?.facts)?facts.some(t=>includes(t,value)):null);
    point(context,context?.output?.prepared!=null||evidence.some(e=>e?.text)?
      includes(context.output.prepared,value)||evidence.some(e=>includes(e,value)):null);
    for(const n of [last('record'),writer,assembly,last('delivery')])point(n,message(n?.output)?includes(n.output,value):null);
    chain.sort((a,b)=>steps.findIndex(s=>s.spanId===a.spanId)-steps.findIndex(s=>s.spanId===b.spanId));
    if (check.rule.kind==='retain' && analysis.impact==='sent') {
      if (safe(profile)&&seenInput&&Array.isArray(profile.output?.facts)&&!facts.some(f=>includes(f,value))) {
        special={code:'profile_gap',spanId:profile.spanId,level:'hypothesis'};
      } else if (safe(context)&&safe(writer)&&safe(assembly)&&assembly.input?.generationId===writer.spanId &&
        writer.input?.context===context.spanId&&chain.some(p=>p.stage==='context'&&p.seen===true)&&!includes(writer.output,value)) {
        special={code:'generation_gap',spanId:writer.spanId,level:'hypothesis'};
      }
    }
  }
  const finding=analysis.findings.find(f=>f.checkId===check.id && f.refs.includes(check.spanId));
  const votes=[];
  for(const s of steps.filter(n=>stage(n)==='judge'&&safe(n))){
    const rating=list(s.output?.ratings).find(r=>r?.id===check.id);
    if(!Number.isFinite(rating?.score))continue;
    const {quote,why}=s.output;
    const evidence=analysis.ratings.find(v=>v.spanId===s.spanId);
    if(!evidence?.scored)continue;
    const supported=evidence.quoted;
    votes.push({spanId:s.spanId,score:rating.score,quote:supported?quote.slice(0,512):null,
      reason:supported&&typeof why==='string'?why.slice(0,512):null});
  }
  if(!check.rule&&check.passed==null&&votes.length) {
    if(votes.some(v=>!v.quote))special={code:'unverified_quote',level:'observed',spanId:votes.find(v=>!v.quote).spanId};
    else if(new Set(votes.map(v=>v.score)).size>1)special={code:'judge_disagreement',level:'observed',spanId:check.spanId};
  }
  const lead=(special&&(!finding||finding.level==='insufficient'))?special:finding;
  return {checkId:check.id,label:check.label,dimension:check.dimension,expected:check.rule,
    code:lead?.code??(check.passed==null?'unresolved_check':'unresolved'),
    votes:votes.slice(0,6),level:lead?.level??'insufficient',spanId:lead?.spanId??null,chain,
    refs:finding?.refs??[check.spanId],gaps:finding?.gaps??[]};
}

function verifiedProposal(analysis,steps,causes) {
  for(const finding of causes) {
    if(finding.level!=='reproduced')continue;
    const plan=analysis.plans.find(p=>p.spanId===finding.spanId&&!p.reason);
    if(!plan)continue;
    const node=steps.find(n=>n.spanId===plan.spanId);
    const result=replaySpan(node,{spanId:plan.spanId,etag:plan.etag,set:{[plan.field]:plan.suggested}});
    if(!result.changed||!result.verifiedBaseline)continue;
    const assembly=steps.findLast(n=>stage(n)==='assemble');
    const before=message(assembly?.output);
    const old=result.before.text;
    // Only substitute a single verbatim occurrence in the captured assembly.
    // The writer is not executed and this output never becomes a receipt.
    const draft=old&&assembly?.input?.recordId===plan.spanId&&before.split(old).length===2
      ?before.replace(old,()=>result.after.text):null;
    const tests=analysis.checks.filter(c=>c.rule&&c.passed!=null);
    const passes=(text,c)=>text.includes(c.rule.value)===(c.rule.kind==='retain');
    const preview=draft&&tests.length&&!draft.includes('[REDACTED]')?{
      text:draft,total:tests.length,before:tests.filter(c=>passes(before,c)).length,
      after:tests.filter(c=>passes(draft,c)).length,regressions:tests.filter(c=>passes(before,c)&&!passes(draft,c)).map(c=>c.id)
    }:null;
    return {spanId:node.spanId,operator:plan.operator,field:plan.field,from:plan.original,
      to:plan.suggested,before:result.before,after:result.after,preview};
  }
  return null;
}

export function inspectCase(trace,history,policy) {
  const rate=typeof policy==='number'?policy:policy.positiveSampleRate;
  const analysis=diagnoseRequest(trace.spans,trace.metadata);
  const steps=trace.spans.filter(n=>n.parentSpanId).sort((a,b)=>a.attributes.sequence-b.attributes.sequence);
  const delivery=steps.findLast(n=>stage(n)==='delivery');
  const failed=analysis.checks.filter(c=>c.passed===false);
  const unclear=analysis.checks.filter(c=>c.passed===null);
  const request=trace.metadata.requestTrace, ev=request?.evaluation;
  const flags=new Set(),causes=[];
  const selected=steps.findLast(n=>stage(n)==='select'&&safe(n));
  const context=steps.findLast(n=>stage(n)==='context'&&safe(n));
  const writer=steps.findLast(n=>stage(n)==='generate'&&safe(n));
  const citations=list(writer?.output?.citations).filter(id=>typeof id==='string');
  const evidence=list(context?.output?.evidence).map(e=>e?.id).filter(id=>typeof id==='string');
  const missing=citations.filter(id=>!evidence.includes(id));
  const retrieval=context&&Array.isArray(context.output?.evidence)?{
    selected:list(selected?.output?.ids).length,provided:evidence.length,cited:citations.length,
    spanId:context.spanId,missing:missing.slice(0,8),
  }:null;
  if(retrieval&&missing.length&&writer?.input?.context===context.spanId){
    flags.add('citation_gap');
    causes.push({code:'citation_gap',level:'observed',spanId:writer.spanId,refs:[context.spanId,writer.spanId]});
  }
  const blocked=analysis.impact==='withheld';
  const error=analysis.execution==='error'||trace.status==='error';
  const known=error&&isKnownL1Error(trace.errorCode);
  if(error)flags.add(known?'engineering':'execution');
  if(blocked)flags.add('withheld');
  if(analysis.incomplete||trace.truncated||history.incomplete)flags.add('incomplete');
  if(failed.length)flags.add('failure');
  if(unclear.length)flags.add('unresolved_check');
  for(const n of steps.filter(n=>stage(n)==='feedback'&&safe(n))){
    const f=n.output;
    if(f?.rating==='negative'||f?.helpful===false)flags.add('negative');
    const reasons=detectImplicitSignals(null,{...policy,cancelled:f?.cancelled===true,
      reviseCount:Number.isInteger(f?.revisions)?f.revisions:null,editDistance:f?.editDistance<=1?f.editDistance:null});
    for(const reason of reasons)flags.add(reason==='user_cancelled'?'cancelled':reason.includes('revis')?'revised':'edited');
  }
  if(trace.hasBloat)flags.add('bloat');
  // Gates can be repeated on every request of a session.
  const gates=list(trace.metadata.gates).filter(g=>['L1','L2'].includes(g?.layer))
    .map(g=>({layer:g.layer,status:['passed','pass','fail','failed','blocked'].includes(g.status)?g.status:'unknown'}));
  if(analysis.checks.length||(!history.assessed&&(!request?.total||request.position===request.total)&&analysis.impact==='sent')){
    for(const g of gates){
      if(['failed','fail','blocked'].includes(g.status))flags.add(g.layer);
      if(g.status==='unknown'&&ev?.eligible!==false)flags.add('unresolved_check');
    }
    if(failed.length&&['L1','L2'].every(k=>gates.some(g=>g.layer===k&&['pass','passed'].includes(g.status))))flags.add('escaped');
  }
  if(failed.some(c=>['safety','consent'].includes(c.category)))flags.add('safety');
  for(const f of analysis.findings){
    if(f.kind!=='business'||f.checkId)continue;
    flags.add(f.code);
    causes.push({code:f.code,level:f.level,spanId:f.spanId,refs:f.refs});
  }
  if(delivery && analysis.impact==='sent' && message(trace.output)!==message(delivery.output)){
    flags.add('delivery_mismatch');
    causes.push({code:'delivery_mismatch',level:'observed',spanId:delivery.spanId,refs:[delivery.spanId]});
  }
  for(const c of [...failed,...unclear])causes.push(localize(c,steps,analysis,history.messages));
  for(const c of causes)if(['unverified_quote','judge_disagreement'].includes(c.code))flags.add(c.code);
  if(!causes.length&&flags.size)causes.push({code:'unresolved',level:'insufficient',refs:[]});
  causes.sort((a,b)=>weights[b.level]-weights[a.level]||
    steps.findIndex(n=>n.spanId===a.spanId)-steps.findIndex(n=>n.spanId===b.spanId));
  const sampled=!flags.size&&analysis.business==='passed'&&analysis.impact==='sent'&&ev?.eligible!==false&&
    positiveSampleDecision({agent_variant:json([trace.agentId,trace.agentVersion,ev?.topic,ev?.channel]),
      owner_id:trace.ownerId,session_id:trace.sessionId,id:request?.businessTaskId,step_index:request?.position},rate);
  if(sampled)flags.add('sample');
  const tier=known&&!flags.has('safety')?'engineering':sampled?'sample':flags.size?'anomaly':'clear';
  const urgent=flags.has('safety')||flags.has('escaped')||flags.has('delivery_mismatch');
  const rank=defaults.triage.priority;
  const base=tier==='clear'||sampled?rank.sample:urgent?rank.urgent:error||blocked?rank.execution:
    failed.length?rank.failure:rank.other;
  const priority=base+Math.min(rank.maxSignalBoost,Math.max(0,flags.size-1));
  const primary=causes[0];
  const assertions={};
  for(const c of failed)if(c.rule&&!c.rule.value.includes('[REDACTED]')){
    const name=c.rule.kind==='retain'?'mustInclude':'mustExclude';
    (assertions[name]??=[]).push(c.rule.value);
  }
  const group=hash(json([trace.ownerId,trace.source,trace.agentId,trace.environment,ev?.topic,
    primary?.code,primary?.checkId,primary?.expected?.kind,primary?.expected?.value,
    primary?.code==='unresolved'?[...flags]:null,trace.errorCode]));
  return {tier,priority,group,assertions,report:{proof:comparisonProof(trace,history,analysis),flags:[...flags],causes,impact:analysis.impact,
    business:analysis.business,gate:gates.map(g=>[g.layer,g.status]),sample:sampled||null,
    retrieval,proposal:verifiedProposal(analysis,steps,causes),
    focus:steps.find(n=>n.spanId===primary?.spanId)?.attributes.stage??null}};
}
