import {evidencePath} from './cause-evidence.mjs';
import {decode,hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {message} from './badcase-analysis.mjs';
import {generationStudy,pairFor} from './generation-study.mjs';

const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const valid=v=>typeof v==='string'&&v.trim()&&!v.includes('[REDACTED]');
const exact=(v,keys)=>isObject(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fingerprint=w=>{
  const {payload,settings,instructions,recipe}=w.attributes;
  if(!valid(w.model)||![payload,instructions,settings].every(digest))return {};
  const sealed=exact(recipe,['revision','sampling','schema','tools'])&&Object.values(recipe).every(digest)&&
    settings===hash(json(recipe));
  return {key:hash(json([w.model,instructions,payload,settings])),sealed};
};

export function attempts(path){
  return path.steps.filter(n=>n.attributes.stage==='generate').map(w=>{
    const attempt=w.attributes.attempt;
    const policies=path.steps.filter(n=>n.attributes.stage==='policy'&&n.attributes.sequence>w.attributes.sequence&&
      Number.isInteger(attempt)&&n.attributes.attempt===attempt);
    const policy=policies.length===1?policies[0]:undefined;
    return {writerId:w.spanId,delivered:w===path.writer&&path.delivered,attempt,
      policyId:policy?.spanId,blocked:policy?.output?.blocked,reason:policy?.output?.rule,
      ...fingerprint(w)};
  });
}

// A receipt belongs to one slot. The fixed intervention, scoring contract and
// planned denominator cannot be changed after the first admitted observation.
export function repetition(study,change,results){
  const {pair,slot,repeat,scope,observations}=change;
  requireValue(exact(change,['pair','slot','repeat','scope',...(observations?['observations']:[])])&&
    ['raw','assembled'].includes(scope)&&Number.isInteger(repeat)&&repeat>=3&&repeat<=10&&
    Number.isInteger(slot)&&slot>=1&&slot<=repeat&&isObject(pair?.input),'INVALID_REPETITION');
  const {path,trace}=study;
  if(!trace.trusted||!path.delivered||!path.writer||message(trace.output)!==message(path.delivery.output)||
    trace.report.flags.includes('incomplete'))reject(409,'UNBOUND_GENERATION');
  const p=pairFor(path,pair,true);
  const {input,output}=pair;
  const other=p.writerId!==path.writer.spanId;
  const supplied=path.steps.find(n=>n.spanId===p.writerId);
  if(other&&supplied.attributes.sequence>=path.writer.attributes.sequence)reject(409,'UNBOUND_GENERATION');
  const series=hash(json([p.writerId,scope,repeat,p.field,output.control.payload,output.variant.payload,
    input.evaluator,input.criteria]));
  const earlier=results.filter(r=>r.kind==='replication'&&r.spanId===p.writerId&&r.field===p.field);
  if(earlier.some(r=>r.series!==series))reject(409,'SERIES_CHANGED');
  const blocked=[p.before,p.after].some(a=>a.status==='blocked');
  if((other||blocked)&&observations)reject(409,'UNSCORABLE_PAIR');
  const trial=other||blocked?null:generationStudy(study,{writerId:p.writerId,scope,pair,
    ...(observations?{observations}:{})},true);
  const describe=a=>({status:a.status,reason:a.reason,failed:a.failed});
  const row={kind:'replication',slot,repeat,series,spanId:p.writerId,field:p.field,value:p.replacement,
    deliveredWriterId:path.writer.spanId,model:supplied.model,scope,key:fingerprint(supplied).key,
    controlArm:describe(p.before),variantArm:describe(p.after),receipts:
      [output.control,output.variant].map(a=>hash(a.receipt.trim())),
    status:other?'retry_mismatch':blocked?'blocked':trial.status,admission:'diagnostic_only',externalCalls:0,
    controlText:trial?.control.text??p.before.text,variantText:trial?.after.text??p.after.text,baselineMatches:trial?.baselineMatches,
    fixed:trial?.fixed,regressions:trial?.regressions,unstable:trial?.unstable,remaining:trial?.remaining,
    localChecks:trial?.localChecks,pending:trial?.pending};
  return row;
}

function group(rows,study,results){
  const {path}=study;
  const [first]=rows,{spanId,field,series,repeat}=first;
  const attached=spanId===path.writer?.spanId;
  const blocked=rows.flatMap(r=>['controlArm','variantArm'].flatMap(k=>r[k].status==='blocked'?
    [{slot:r.slot,arm:k==='controlArm'?'control':'variant',reason:r[k].reason}]:[]));
  const matched=rows.filter(r=>r.baselineMatches).length;
  const missing=Array.from({length:repeat},(_,i)=>i+1).filter(i=>!rows.some(r=>r.slot===i));
  const verified=first.fixed?.filter(id=>rows.every(r=>r.localChecks?.includes(id)&&r.fixed.includes(id)))??[];
  const previous=results.filter(r=>r.kind==='generation'&&r.mode==='field'&&r.spanId===spanId&&
    r.field===field&&r.value===first.value);
  const earlierConflict=previous.some(r=>r.status!=='reproduced_effect'||!r.baselineMatches||
    r.remaining.length||r.pending.length||!verified.every(id=>r.fixed.includes(id)));
  const veto=rows.some(r=>r.status==='regressed'||r.regressions?.length);
  const drift=rows.some(r=>r.status==='control_drift'||r.unstable?.length);
  const sealed=attached&&fingerprint(path.writer).sealed;
  const status=!attached?'retry_mismatch':blocked.length?'blocked':veto?'regressed':drift?'control_drift':
    earlierConflict?'earlier_conflict':matched!==rows.length?'text_drift':missing.length?'incomplete':
    !sealed?'unsealed':!verified.length||rows.some(r=>r.pending.length||r.remaining.length)?'insufficient_checks':
    'replicated';
  return {series,spanId,field,repeat,matched,missing,blocked,status,sealed,verified,
    receiptCount:rows.length*2,variants:new Set(rows.map(r=>r.variantText).filter(Boolean)).size,
    controls:new Set(rows.map(r=>r.controlText).filter(Boolean)).size,
    trials:rows.map(r=>({id:r.id,slot:r.slot,status:r.status,control:r.controlArm,variant:r.variantArm,
      match:r.baselineMatches,controlText:r.controlText,variantText:r.variantText})).sort((a,b)=>a.slot-b.slot)};
}

// Compare only post-delivery projections within one owner's recorded experiment.
// This measures output variance, not the direction of an intervention.
function matchedInputs(db,{trace,path}){
  const ev=trace.metadata?.requestTrace?.evaluation;
  if(!ev||!trace.agentHash||!trace.trusted||!path.writer||!path.delivered)return;
  const query=db.prepare(`SELECT r.trace_id,r.trial,t.output_json FROM trace_requests r
    JOIN traces t USING(trace_id) JOIN badcase_index b USING(trace_id)
    WHERE r.owner_id=? AND r.source=? AND r.series=? AND r.cohort=? AND r.case_id=? AND r.position=?
    AND r.trigger=? AND t.agent_hash=? AND t.agent_id=? AND t.agent_version=? AND t.environment=?
    AND b.trusted=1 AND t.truncated=0 AND NOT EXISTS
    (SELECT 1 FROM json_each(b.report_json,'$.flags') WHERE value='incomplete')
    ORDER BY r.trial LIMIT 51`);
  const rows=query.all(trace.ownerId,trace.source,ev.series,ev.cohort,ev.caseId,trace.position,
    trace.metadata.requestTrace.trigger,trace.agentHash,trace.agentId,trace.agentVersion,trace.environment).map(decode);
  if(rows.length>50||rows.length<2)return;
  const spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid');
  const seen=new Set(),trials=[],outputs=new Set();
  for(const row of rows){
    const p=row.traceId===trace.traceId?path:evidencePath(spans.all(row.traceId).map(decode));
    const w=p.writer;
    if(!w||!p.delivered||!valid(w.attributes.receipt)||!valid(message(w.output))||
      !fingerprint(w).key||fingerprint(w).key!==fingerprint(path.writer).key||
      json(p.assembly.output?.local)!==json(path.assembly.output?.local)||
      message(row.output)!==message(p.delivery.output))continue;
    const {prefix='',suffix=''}=p.assembly.output?.local??{};
    if(prefix+message(w.output)+suffix!==message(row.output))continue;
    const receipt=hash(w.attributes.receipt.trim());
    if(seen.has(receipt)||trials.some(t=>t.trial===row.trial))return;
    seen.add(receipt);
    outputs.add(hash(message(w.output)));
    trials.push({traceId:row.traceId,trial:row.trial,spanId:w.spanId,same:message(w.output)===message(path.writer.output)});
  }
  if(trials.length>1&&trials.some(t=>t.traceId===trace.traceId))return {trials,outputs:outputs.size};
}

export function reproduction(db,study,results){
  const groups=Map.groupBy(results.filter(r=>r.kind==='replication'),r=>r.series);
  const series=[...groups.values()].map(rows=>group(rows,study,results));
  const linked=study.analysis.contrasts.filter(c=>c.reported).map(c=>({
    spanId:c.spanId,writerId:c.writerId,field:c.field,control:c.before.status,variant:c.after.status,
    controlReason:c.before.reason,variantReason:c.after.reason,
    status:c.writerId!==study.path.writer?.spanId?'retry_mismatch':c.reason??c.outcome}));
  for(const batch of series){
    if(batch.status!=='replicated')continue;
    const conflict=linked.some(c=>c.writerId===batch.spanId&&c.field===batch.field&&c.status!=='improved');
    if(conflict)batch.status='earlier_conflict';
  }
  const peers=matchedInputs(db,study);
  if(peers?.outputs>1)for(const batch of series)if(batch.status==='replicated')batch.status='text_drift';
  return {attempts:attempts(study.path),series,peers,linked,admission:'diagnostic_only',externalCalls:0};
}
