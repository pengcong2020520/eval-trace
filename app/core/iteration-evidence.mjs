import {decode,hash,json} from './contracts.mjs';
import {completeTrials,plannedRepeat} from '../eval/stability.mjs';
import {completeSession} from './regression-evidence.mjs';
import {evidencePath} from './cause-evidence.mjs';
import {fixedSetting,replayPlan} from './trace-replay.mjs';
import {sourceForStudy} from './cause-studies.mjs';
import {readRuns} from './badcase-runs.mjs';
import {releasePath} from '../eval/release-readiness.mjs';
import {independentReview} from './review-material.mjs';

// A change-log entry alone cannot show that the observed agent actually
// applied a proposed patch. Verify the step used to produce this delivery.
function applied(db,row,patch){
  const path=evidencePath(sourceForStudy(db,row.traceId).spans);
  const n=patch.operator==='tail'?path.record:path.selection;
  if(!path.delivered||!n||n.attributes.operator!==patch.operator||
      (n.attributes.component??null)!==patch.component||n.input?.[patch.field]!==patch.to||
      fixedSetting(n,patch.field)!==patch.fixedSetting)return false;
  const p=replayPlan(n);
  return !!p&&(!p.reason||p.reason==='nothing_dropped');
}

const query=`SELECT b.trace_id,b.match_key,b.report_json,b.eligible,b.trusted,b.regression_id,b.tier,b.started,
   r.case_id,r.cohort,r.trial,r.session_id,json_extract(r.result_json,'$.repeat') repeat,
   q.status review_status,d.verdict,second.updated_ms approved_ms
   FROM badcase_index b JOIN traces t USING(trace_id) JOIN trace_requests r USING(trace_id)
   JOIN triage_scopes s USING(trace_id) LEFT JOIN review_queue q ON q.id=b.queue_id
   LEFT JOIN review_decisions d ON d.queue_id=q.id AND d.role='primary' AND d.status='confirmed'
   LEFT JOIN review_decisions second ON second.queue_id=q.id AND second.role='independent' AND second.status='confirmed' `;
const pairKey=r=>json([r.matchKey,r.trial]);
const failed=r=>r.report.business==='failed'||r.reviewStatus==='confirmed'&&r.verdict==='fail'||
  r.report.flags.some(k=>['safety','negative','citation_gap','cancelled','L1','L2','independent_failure'].includes(k));
const reviewed=r=>r.reviewStatus==='confirmed'&&r.approvedMs!=null&&r.approvedMs<=Date.now()-5000;
function business(r){
  if(failed(r))return 'failed';
  if(!r.eligible||!r.trusted||r.report.business!=='passed'||
      ['disputed','second_review'].includes(r.reviewStatus)||r.report.flags.includes('unresolved_check')||
      (r.tier==='anomaly'&&!reviewed(r)))return 'unknown';
  return 'passed';
}

function comparable(db,a,b,receipts,patch){
  const p=a.report.proof,q=b.report.proof;
  if(!a.matchKey||a.started>=b.started||!a.trusted||!a.eligible||!b.trusted||!b.eligible||
      !completeSession(db,a.traceId)||!completeSession(db,b.traceId))return 'evidence';
  if(!p?.context||p.context!==q?.context)return 'context_changed';
  if(p.rubric!==q.rubric)return 'rubric_changed';
  if(!q.receipt)return 'missing_receipt';
  if(receipts.get(q.receipt)!==1)return 'duplicate_receipt';
  if(!q.judgeValid)return 'judge_evidence';
  if(a.repeat!==b.repeat)return 'plan_mismatch';
  if(!applied(db,b,patch))return 'patch_not_observed';
  if(!['L1','L2'].every(layer=>{
    const gates=b.report.gate.filter(([k])=>k===layer);
    return gates.length===1&&['pass','passed'].includes(gates[0][1]);
  })||q.stability!==true)return 'gates';
  return null;
}

const stats=(pairs,k)=>{
  const rows=pairs.map(p=>p[k]);
  return {passed:rows.filter(v=>v==='passed').length,failed:rows.filter(v=>v==='failed').length,
    unknown:rows.filter(v=>v==='unknown').length,total:rows.length};
};
const panelComplete=rows=>rows.length>0&&rows.every(r=>r.cohort===rows[0].cohort)&&
  [...Map.groupBy(rows,r=>r.caseId).values()].every(group=>
  group.every(r=>r.cohort===group[0].cohort&&r.repeat===group[0].repeat)&&
    completeTrials(group,plannedRepeat(group[0].repeat??undefined)));

// Use the approved source cohort as a fixed denominator. Missing, ambiguous,
// incompatible or duplicate observations never shrink the comparison.
export function compareBuild(db,current,trial,target){
  const id=current.trace.traceId;
  const sources=db.prepare(query+' WHERE b.trace_id IN (SELECT trace_id FROM repair_members WHERE binding=?) ORDER BY b.trace_id=? DESC,b.trace_id')
    .all(current.binding,id).map(decode);
  const rows=db.prepare(query+` WHERE s.topic=(SELECT topic FROM triage_scopes WHERE trace_id=?)
    AND t.agent_version=? AND t.agent_hash=? ORDER BY b.started,b.trace_id`).all(id,target.version,target.agentHash).map(decode);
  const groups=Map.groupBy(rows,pairKey);
  const receipts=new Map();
  for(const r of [...sources,...rows]){
    const key=r.report.proof?.receipt;
    if(key)receipts.set(key,(receipts.get(key)??0)+1);
  }
  const runs=readRuns(db,id),seen=runs.filter(r=>r.version===target.version&&r.revision===target.agentHash);
  const matched=[],inScope=new Set(sources.map(pairKey));
  const pairs=sources.map(a=>{
    const before=business(a),same=groups.get(pairKey(a))??[];
    const row={source:a.traceId,caseId:a.caseId,trial:a.trial,before,after:'unknown'};
    if(!same.length)return {...row,reason:'missing_target'};
    if(same.length!==1)return {...row,reason:'ambiguous_target'};
    const [b]=same;
    matched.push(b);
    const problem=comparable(db,a,b,receipts,trial.patch);
    const run=a.traceId===id?seen.find(r=>r.candidateId===b.traceId):null;
    let after=business(b);
    const reason=problem||(a.traceId===id&&run?.status!=='passed'?(run?.reason??'evidence'):null);
    if(run?.status==='failed')after='failed';
    else if(reason&&!(reason==='gates'&&after==='failed'))after='unknown';
    return {...row,target:b.traceId,after,reason};
  });
  const missing=pairs.filter(p=>p.after==='unknown').length;
  const risks=rows.filter(r=>r.report.flags.includes('safety'));
  const regressions=pairs.filter(p=>p.before==='passed'&&p.after==='failed');
  const recurrence=seen.some(r=>r.status==='failed')||runs.some(r=>r.latest&&r.status==='failed')||
    rows.some(r=>failed(r)&&inScope.has(pairKey(r)))||risks.length>0;
  const additional=rows.filter(r=>!inScope.has(pairKey(r)));
  const failures=additional.filter(failed).length;
  const blockers=new Set(pairs.map(p=>p.reason).filter(Boolean));
  if(!panelComplete(sources)||!panelComplete(matched))blockers.add('incomplete_trials');
  if(!seen.length||seen.some(r=>r.status!=='passed')||current.trace.state!=='verified')blockers.add('unverified_target');
  if(failures)blockers.add('additional_failures');
  if(missing||pairs.some(p=>p.before==='unknown'||p.after!=='passed'))blockers.add('incomplete_comparison');
  if(recurrence)blockers.add('recurrence');
  return {before:stats(pairs,'before'),after:stats(pairs,'after'),regressions:regressions.length,risks:risks.map(r=>r.traceId),
    observed:rows.length,additional:additional.length,additionalFailures:failures,blockers:[...blockers],
    verified:!blockers.size,recurrence,pairs,
    fingerprint:hash(json(rows.map(r=>[r.traceId,r.report.proof,r.report.business,r.reviewStatus])))};
}

function fullRelease(db,trace,matching,mode){
  const route=matching.slice(1-releasePath.length);
  if(route.length!==releasePath.length-1||!route.every(({receipt:r,managed,action},i)=>
    managed&&action==='advance'&&r.source===mode&&r.from===releasePath[i]&&r.to===releasePath[i+1]&&
    r.drill===(mode==='fixture-drill')))return false;
  if(mode!=='live')return true;
  const item=decode(db.prepare('SELECT * FROM dataset_items WHERE id=?').get(trace.regressionId));
  if(!item||!independentReview(db,item))return false;
  for(const {receipt:r} of route.slice(1)){
    if(!Array.isArray(r.stages)||!['L1','L2','L3','security'].every(layer=>{
      const entries=r.stages.filter(g=>g?.stage===layer);
      return entries.length===1&&entries[0].passed===true&&entries[0].runId&&entries[0].sampleCount>0;
    }))return false;
    if(r.bypassedForDrill?.length)return false;
  }
  const last=route.at(-1).receipt;
  return last.experiment?.canPromote===true&&last.safety?.status==='measured'&&last.safety?.report?.breached===false;
}

// Only server-created release receipts are eligible. An imported trace, an
// experiment label and a client-provided revision cannot stand in for one.
export function releaseEvidence(db,trace,target){
  if(!trace.agentHash)return {state:'unlinked',history:[]};
  const logs=db.prepare(`SELECT revision,action,at,managed,receipt AS receipt_json FROM release_log
    WHERE agent=? AND revision>? ORDER BY revision`).all(trace.agentId,target.releaseSeq).map(decode);
  const matching=logs.filter(({receipt:r})=>r?.canaryVersion===target.version&&r.canaryHash===target.agentHash&&
    r.stableVersion===trace.agentVersion&&r.stableHash===trace.agentHash);
  const history=matching.filter(e=>e.action==='advance'&&e.managed||e.action.endsWith('rollback')).map(e=>({
    revision:e.revision,at:e.at,stage:e.receipt.to,action:e.action,
    mode:e.receipt.drill?'fixture-drill':e.receipt.source==='live'?'live':'local'}));
  const last=history.at(-1);
  if(!last||!history.some(e=>e.action==='advance'))return {state:'unlinked',history:[]};
  const state=last.action.endsWith('rollback')?'rolled_back':
    last.revision!==logs.at(-1).revision?'superseded':last.stage==='full'?'full':'observing';
  if(state==='full'&&!fullRelease(db,trace,matching,last.mode))return {state:'incomplete_release',mode:last.mode,history};
  return {state,mode:last.mode,history};
}
