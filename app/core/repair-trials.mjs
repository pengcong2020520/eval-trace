import {hash,json} from './contracts.mjs';
import {message} from './badcase-analysis.mjs';
import {intervene,scoreText} from './counterfactual.mjs';
import {fixedSetting,replayPlan} from './trace-replay.mjs';

// Templates change a verified transform, never the oracle, the answer or
// the user's text. A plan can be applied only to the same role and setting.
const roleFor={tail:'record',select:'selection'};
const fieldOf=span=>span.attributes.component??null;
const count=(items,predicate)=>items.filter(predicate).length;
export function candidates(source){
  const plans=[];
  for(const [operator,role] of Object.entries(roleFor)){
    const node=source.path[role];
    if(!node||node.attributes.operator!==operator)continue;
    const p=replayPlan(node);
    if(!p||p.reason)continue;
    const component=fieldOf(node);
    if(component!==null&&(typeof component!=='string'||!component.trim()||component.length>120||component.includes('[REDACTED]')))continue;
    const changes=new Set([p.suggested]);
    // Also test the smallest window that retains all required record facts.
    if(operator==='tail') {
      const items=node.input.items;
      const expected=source.checks.rules.flatMap(c=>c.rule?.kind==='retain'?[c.rule.value]:c.assertions?.mustInclude??[]);
      const distances=expected.map(phrase=>items.findLastIndex(i=>i.text.includes(phrase)))
        .filter(i=>i>=0).map(i=>items.length-i);
      const needed=Math.max(p.suggested,...distances);
      if(needed>p.suggested)changes.add(needed);
    }
    const propose=(field,to)=>plans.push({spanId:p.spanId,operator,component,field,
      from:node.input[field],to,fixedSetting:fixedSetting(node,field)});
    for(const value of changes)propose(p.field,value);
    if(operator==='select'){
      // Keep deduplication fixed. Find the smallest larger window admitting
      // a new eligible item, without consulting the expected answer.
      const {limit,items,existing,deduplicate}=node.input;
      const next=deduplicate==='first'?limit+1:items.findIndex((x,i)=>i>=limit&&!existing.includes(x.key))+1;
      if(next>limit&&next<=items.length&&
        (deduplicate==='last'||items.filter(i=>!existing.includes(i.key)).length>=next))
        propose('limit',next);
    }
  }
  return plans;
}

function execute(study,patch){
  const node=study.path[roleFor[patch.operator]];
  if(!study.trace.trusted||!study.path.delivered)return {reason:'missing_evidence'};
  if(!node||node.attributes.operator!==patch.operator||fieldOf(node)!==patch.component)return {reason:'different_transform'};
  const p=replayPlan(node);
  if(!p||node.input?.[patch.field]!==patch.from||fixedSetting(node,patch.field)!==patch.fixedSetting)return {reason:'different_transform'};
  if(p.reason==='nothing_dropped'&&patch.to>patch.from)return {same:true};
  if(p.reason)return {reason:p.reason};
  // A larger window than the entire record is equivalent to retaining it all.
  if(patch.field==='limit'&&node.input.items.length<=patch.from)return {same:true};
  const value=patch.field==='limit'?Math.min(patch.to,node.input.items.length):patch.to;
  const result=intervene(study,{spanId:node.spanId,etag:p.etag,set:{[patch.field]:value}});
  if(result.reason)return {reason:result.reason};
  if(result.status==='unchanged')return {same:true};
  return result;
}

function runOne(item,patch,source){
  const {study,example,complete,reference,pendingReview}=item;
  const {trace,checks}=study;
  const original=message(trace.output);
  const base={traceId:trace.traceId,caseId:trace.caseId,trial:trace.trial,role:item===source?'source':
    example===source.example?'repeat':trace.report.business==='passed'?'control':'peer'};
  const result=execute(study,patch);
  if(result.reason)return {...base,reason:result.reason,before:null,after:null};
  const text=result.same?original:result.after?.text;
  if(!text)return {...base,reason:'missing_evidence',before:null,after:null};
  const old=scoreText(original,checks.rules),next=scoreText(text,checks.rules);
  const passing=rows=>rows.length?rows.every(c=>c.passed):null;
  const fixed=old.filter((v,i)=>!v.passed&&next[i].passed).map(v=>v.id);
  const regressions=old.filter((v,i)=>v.passed&&!next[i].passed).map(v=>v.id);
  const concerns=new Set();
  if(!complete||!trace.eligible)concerns.add('ineligible');
  if(!next.length||checks.unverified.length||result.skipped?.length)concerns.add('incomplete_checks');
  if(new Set(old.map(c=>c.id)).size!==old.length)concerns.add('ambiguous_checks');
  if(pendingReview)concerns.add('unsettled_review');
  if(reference!=null&&text.trim()!==reference.trim())concerns.add('different_answer');
  if(!trace.regressionId&&(trace.report.business!=='passed'||trace.tier==='anomaly'))concerns.add('needs_review');
  if(trace.report.flags.some(f=>['safety','negative','citation_gap','cancelled','L1','L2','unresolved_check'].includes(f)))
    concerns.add('recheck_required');
  const proof=trace.report.proof;
  if(!proof?.context||!proof?.judgeValid||proof.generated&&!proof.receipt)concerns.add('missing_evidence');
  if(item.duplicate)concerns.add('duplicate_receipt');
  const variant=trace.active?.expectedReplies&&text.trim()!==original.trim()&&reference!=null&&text.trim()!==reference.trim();
  const unknown=variant&&next.every(c=>c.passed||c.id===trace.regressionId);
  return {...base,before:passing(old),after:unknown?null:passing(next),changed:original!==text,
    input:trace.report.proof.context,digest:hash(text),fixed,regressions,concerns:[...concerns],
    ...(item===source?{variant:text,steps:result.steps??[],pending:checks.unverified}:{} )};
}

export function comparePatch(batch,patch,binding,total,approved){
  const receipts=Map.groupBy(batch,item=>item.study.trace.report.proof?.receipt);
  const duplicates=new Set([...receipts].filter(([k,v])=>k&&v.length>1).map(([k])=>k));
  const assessed=batch.map(item=>({...item,duplicate:duplicates.has(item.study.trace.report.proof?.receipt)}));
  const rows=assessed.map(item=>runOne(item,patch,assessed[0]));
  const id=hash(json([binding,patch]));
  const [target]=rows,blockers=new Set();
  const omitted=total-rows.length;
  if(!approved)blockers.add('needs_review');
  if(omitted)blockers.add('batch_limit');
  if(target.before!==false||target.after!==true)blockers.add('not_fixed');
  for(const r of rows){
    if(r.reason)blockers.add(r.reason);
    for(const code of r.concerns??[])blockers.add(code);
    if(r.regressions?.length)blockers.add('regression');
    if(r.after===false&&r.role!=='source')blockers.add('remaining_failures');
  }
  const counts={total:0,unchanged:0,unverified:0,duplicate:0,exposed:0};
  const seen=new Set([target.input]);
  const contract=item=>json([item.study.trace.metadata.requestTrace.evaluation?.rubricDigest,
    item.study.analysis.checks.map(c=>[c.id,c.dimension]),item.study.path.steps
      .filter(s=>s.attributes.stage==='assessment').map(s=>s.attributes.version)]);
  const required=contract(assessed[0]);
  for(const [i,r] of rows.entries()){
    if(r.role!=='control')continue;
    counts.total++;
    const rejected=r.before!==true||!r.input||r.concerns?.length||!target.input||
      contract(assessed[i])!==required;
    r.controlState=rejected?'unverified':seen.has(r.input)?'duplicate':!r.changed?'unchanged':'exposed';
    counts[r.controlState]++;
    if(r.controlState==='exposed')seen.add(r.input);
  }
  const controls=counts.exposed;
  if(!controls)blockers.add('needs_control');
  const stats=key=>({passed:count(rows,r=>r[key]===true),failed:count(rows,r=>r[key]===false),
    unknown:count(rows,r=>r[key]==null)+omitted,total});
  const status=blockers.has('regression')?'regressed':!approved?'preview':
    blockers.size?'blocked':'ready_for_review';
  return {id,patch,status,blockers:[...blockers],controls,controlAudit:counts,omitted,before:stats('before'),after:stats('after'),
    fixed:count(rows,r=>r.before===false&&r.after===true),regressed:count(rows,r=>!!r.regressions?.length),rows};
}
