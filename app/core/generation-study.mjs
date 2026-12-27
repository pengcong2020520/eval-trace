import {hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {message} from './badcase-analysis.mjs';
import {contrastEvidence} from './trace-contrasts.mjs';
import {scoreText} from './counterfactual.mjs';

const clean=(s,n=8192)=>typeof s==='string'&&s.trim()&&s.length<=n&&!s.includes('[REDACTED]');
const fields=(obj,keys)=>isObject(obj)&&keys.length===Object.keys(obj).length&&keys.every(k=>Object.hasOwn(obj,k));
const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);

// The archive producer can use this helper with its frozen scorer. Never
// execute submitted scoring code on the server. Digests bind, not authenticate.
export function generationObservation(traceId,writerId,version,text,checks){
  return {input:hash(json([traceId,writerId,version,text])),checks};
}

export function observe(study,packet,texts){
  if(!packet)return null;
  const {trace,path}=study,{version,rows}=packet;
  requireValue(fields(packet,['version','rows'])&&digest(version)&&Array.isArray(rows)&&rows.length===texts.length,
    'INVALID_REPLAY_SCORES');
  const versions=path.steps.filter(s=>s.attributes.stage==='assessment').map(s=>s.attributes.version).filter(Boolean);
  if(versions.some(v=>v!==version))reject(409,'SCORER_CHANGED');
  const seen=new Map();
  return rows.map((r,i)=>{
    const checks=r?.checks;
    requireValue(fields(r,['input','checks'])&&Array.isArray(checks)&&checks.length>0&&checks.length<=128&&
      checks.every(c=>fields(c,['id','passed'])&&clean(c.id,96)&&[true,false,null].includes(c.passed))&&
      new Set(checks.map(c=>c.id)).size===checks.length,'INVALID_REPLAY_SCORES');
    const input=generationObservation(trace.traceId,path.writer.spanId,version,texts[i],checks).input;
    if(input!==r.input)reject(409,'REPLAY_TEXT_MISMATCH');
    const score=json(checks.map(c=>[c.id,c.passed]));
    if(seen.has(input)&&seen.get(input)!==score)reject(409,'NONDETERMINISTIC_SCORE');
    seen.set(input,score);
    if(json(checks.map(c=>c.id))!==json(rows[0].checks.map(c=>c.id)))reject(409,'SCORER_CHANGED');
    return checks;
  });
}

export function pairFor(path,probe,allowEarlier=false){
  if(!fields(probe,['input','output'])||!isObject(probe.input)||!isObject(probe.output))reject(400,'INVALID_PAIR');
  const step={...probe,spanId:'external',status:'OK',
    attributes:{stage:'contrast',operator:'paired_generation',sequence:path.steps.at(-1).attributes.sequence+1}};
  const [p]=contrastEvidence([...path.steps.filter(s=>s.attributes.stage!=='contrast'),step]);
  const delivered=p?.writerId===path.writer.spanId;
  if(!p?.reported||(delivered?p.reason==='missing_link':!allowEarlier))reject(409,'UNBOUND_GENERATION');
  const {control,variant}=probe.output;
  if(control.receipt!==control.receipt.trim()||variant.receipt!==variant.receipt.trim())reject(409,'INVALID_RECEIPT');
  for(const n of path.steps.filter(s=>s.attributes.stage==='contrast')){
    if([n.output?.control?.receipt,n.output?.variant?.receipt].some(x=>x&&[control.receipt,variant.receipt].includes(x))&&
      json([n.input,n.output])!==json([probe.input,probe.output]))reject(409,'REUSED_GENERATION');
  }
  return p;
}

function plan(study,change){
  const {trace,path}=study,{writer,delivery,assembly}=path;
  const raw=message(writer?.output),sent=message(delivery?.output);
  if(!trace.trusted||!path.delivered||!writer||writer.spanId!==change.writerId||!clean(raw)||
     !clean(sent,16384)||sent!==message(trace.output)||trace.report.flags.includes('incomplete'))
    reject(409,'UNBOUND_GENERATION');
  const {prefix='',suffix=''}=assembly.output?.local??{};
  if(typeof prefix!=='string'||typeof suffix!=='string'||prefix+raw+suffix!==sent||
     sent.indexOf(raw)!==sent.lastIndexOf(raw))reject(409,'WRAPPER_MISMATCH');
  if(change.edit){
    const {from,to}=change.edit;
    requireValue(fields(change.edit,['from','to'])&&clean(from,512)&&clean(to,512)&&from!==to,'INVALID_EDIT');
    if(!raw.includes(from)||sent.indexOf(from)!==sent.lastIndexOf(from))reject(409,'AMBIGUOUS_EDIT');
    return {field:'wording',original:from,value:to,before:sent,variant:prefix+raw.replace(from,()=>to)+suffix};
  }
  const p=pairFor(path,change.pair);
  if(p.before.status==='blocked'||p.after.status==='blocked')reject(409,'BLOCKED_ARM');
  // A variant recorded after composition must preserve the same wrapper.
  // An archive of raw generations must declare its stage explicitly.
  const wrap=t=>{
    if(change.scope==='raw')return prefix+t+suffix;
    if(!t.startsWith(prefix)||!t.endsWith(suffix)||t.length<=prefix.length+suffix.length)reject(409,'WRAPPER_MISMATCH');
    return t;
  };
  return {field:p.field,original:p.original,value:p.replacement,before:sent,
    control:wrap(p.before.text),variant:wrap(p.after.text),criteria:p.criteria};
}

export function generationStudy(study,change,allowUnchanged=false){
  const {trace,path,checks}=study;
  const paired=!!change.pair;
  const keys=['writerId',...(paired?['pair','scope']:['edit']),...(change.observations?['observations']:[])];
  requireValue(fields(change,keys)&&(!paired||['raw','assembled'].includes(change.scope)),'SINGLE_VARIABLE_REQUIRED');
  const {field,original,value,before,control,variant,criteria}=plan(study,change);
  requireValue(clean(variant,16384)&&(allowUnchanged||variant!==before),'INEFFECTIVE_CHANGE');
  const texts=paired?[before,control,variant]:[before,variant];
  const external=observe(study,change.observations,texts);
  const grades=texts.map(t=>scoreText(t,checks.rules));
  const lookup=(list,c)=>list.find(v=>v.id===c.id);
  if(external){
    if(!study.analysis.checks.every(c=>lookup(external[0],c)?.passed===c.passed)||
       !grades.every((list,i)=>list.every(c=>!lookup(external[i],c)||lookup(external[i],c).passed===c.passed)))
      reject(409,'SCORER_DISAGREEMENT');
    if(paired){
      const {input,output}=change.pair;
      if(input.evaluator!==change.observations.version||
        ![output.control,output.variant].every((r,i)=>r.checks.every(c=>lookup(external[i+1],c)?.passed===c.passed)))
        reject(409,'SCORER_DISAGREEMENT');
    }
  }
  if(paired){
    const {control:repeat,variant:changed}=change.pair.output;
    for(const [i,r] of [repeat,changed].entries())for(const c of r.checks){
      const local=lookup(grades[i+1],c);
      if(local&&local.passed!==c.passed)reject(409,'SCORER_DISAGREEMENT');
    }
    if(study.analysis.checks.some(c=>{
      const span=path.steps.find(s=>s.spanId===c.spanId);
      return criteria.includes(c.id)&&span?.attributes.version&&span.attributes.version!==change.pair.input.evaluator;
    }))reject(409,'SCORER_CHANGED');
  }
  const results=texts.map((text,i)=>({text,checks:[...grades[i],...(external?.[i]??[]).filter(v=>!lookup(grades[i],v))]}));
  const [base]=results,after=results.at(-1),sham=paired?results[1]:base;
  requireValue(base.checks.length>0&&new Set(base.checks.map(c=>c.id)).size===base.checks.length,'NO_UNIQUE_CHECKS');
  const fixed=[],regressions=[],unstable=[],unknown=[];
  for(const [i,c] of base.checks.entries()){
    const next=after.checks[i].passed;
    if(c.passed!==sham.checks[i].passed)unstable.push(c.id);
    if(c.passed==null||next==null)unknown.push(c.id);
    if(c.passed===true&&next!==true)regressions.push(c.id);
    if(c.passed===false&&next===true&&(!criteria||criteria.includes(c.id)))fixed.push(c.id);
  }
  const matched=!paired||control===before;
  const remaining=after.checks.filter(c=>c.passed===false).map(c=>c.id);
  const pending=[...new Set([...unknown,...checks.unverified.filter(id=>!lookup(base.checks,{id}))])];
  const local=fixed.some(id=>grades[0].some(c=>c.id===id));
  const status=regressions.length?'regressed':unstable.length?'control_drift':!fixed.length?'no_effect':
    !paired?'wording_sensitive':!matched?'directional':local?'reproduced_effect':'reported_effect';
  return {kind:'generation',admission:'diagnostic_only',externalCalls:0,status,field,original,value,
    spanId:path.writer.spanId,assemblyId:path.assembly.spanId,deliveryId:path.delivery.spanId,
    mode:paired?'field':'wording',baselineMatches:matched,before:base,after,control:paired?sham:undefined,
    scoreVersion:change.observations?.version,localChecks:grades[0].map(c=>c.id),
    fixed,regressions,unstable,remaining,pending};
}
