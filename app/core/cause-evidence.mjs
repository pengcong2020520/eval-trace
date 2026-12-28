import {knowledgeLink,quoteSources,reproducedFinding,contextSignal} from './path-signals.mjs';
import {decode,json} from './contracts.mjs';
import {trialStability} from './trial-stability.mjs';
import {completeTrials,plannedRepeat} from '../eval/stability.mjs';
import {diagnoseRequest} from './trace-diagnosis.mjs';
import {evidencePath,message,retrieval} from './retrieval-evidence.mjs';
import {completeSession} from './regression-evidence.mjs';
import {stageOf as stage,usable} from '../observability/lineage.mjs';

export {evidencePath};

const array=x=>Array.isArray(x)?x:[];
const visible=s=>typeof s==='string'&&s.trim()&&!s.includes('[REDACTED]');
const yes=x=>['pass','passed'].includes(x);
const no=x=>['fail','failed','blocked'].includes(x);

function gateReview(gates,layer,checks,ratings,impact) {
  const matches=gates.filter(g=>g?.layer===layer),gate=matches[0];
  const provider=matches.length===1?gate.status:'unknown';
  const verdict=yes(provider)?'passed':no(provider)?'failed':'unknown';
  const invalid=layer==='L2'?ratings.filter(r=>!r.scored||!r.quoted).map(r=>r.spanId):[];
  const rows=checks.map(c=>{
    const same=array(gate?.checks).filter(k=>k?.id===c.id);
    const disposition=matched=>{
      if(verdict==='unknown')return 'no_verdict';
      if(impact!=='sent')return 'not_delivered';
      if(verdict==='failed')return 'caught';
      if(!array(gate?.checks).length)return 'no_breakdown';
      if(!matched.length)return 'not_mapped';
      if(matched.length!==1||typeof matched[0].passed!=='boolean')return 'uncertain';
      return matched[0].passed?'opposite_verdict':'aggregation_gap';
    };
    return {id:c.id,label:c.label,spanId:c.spanId,reason:disposition(same)};
  });
  return {layer,verdict,invalid,rows};
}

function earliest(path,report,retrieved) {
  const {steps,delivery,writer,assembly,record,delivered}=path;
  const nodes=new Map(steps.map(s=>[s.spanId,s]));
  const findings=[];
  const add=(s,code,level,origin)=>{
    if(s)findings.push({spanId:s.spanId,stage:stage(s),sequence:s.attributes.sequence,code,level,origin});
  };
  if(!delivered&&usable(delivery)&&usable(assembly)&&delivery.output?.status==='sent'&&
    message(assembly.output)!==message(delivery.output))add(delivery,'delivery_mismatch','observed','receipt');
  if(delivered&&retrieved?.unsupported?.length)add(writer,'citation_gap','observed','citations');
  for(const c of report.causes){
    const n=nodes.get(c.spanId);
    if(!n||!['observed','reproduced'].includes(c.level)||['judge','assessment','contrast','annotation'].includes(stage(n)))continue;
    if(c.code==='execution_error'&&n.status==='ERROR'){add(n,c.code,'observed','execution');continue;}
    if(!usable(n))continue;
    if(['record','generate','assemble','context','select'].includes(stage(n))&&
        (!delivered||![record,writer,assembly,path.context,path.selection].includes(n)))continue;
    // An independent failed check certifies only the symptom at delivery.
    if(c.code!=='independent_failure')add(n,c.code,c.level,'trace');
  }
  return findings.sort((a,b)=>a.sequence-b.sequence)[0]??null;
}

export function explainTrace(trace,report,results=[],reproduction) {
  const path=evidencePath(trace.spans);
  const {steps,delivery,writer,context,record,assembly}=path;
  const analysis=diagnoseRequest(trace.spans,trace.metadata);
  const failed=analysis.checks.filter(c=>c.passed===false);
  for(const c of report.independent??[])if(!c.passed)failed.push(c);
  const retrieved=retrieval(path);
  const experiments=results.filter(r=>r.kind==='generation'&&r.spanId===writer?.spanId);
  // A single imported pair is only a local observation, even if its control matched.
  const verified=reproduction?.series.find(e=>e.status==='replicated'&&e.spanId===writer?.spanId&&
    e.verified.some(id=>failed.some(c=>c.id===id)));
  const effect=verified?{spanId:writer.spanId,stage:'generate',sequence:writer.attributes.sequence,code:'generation_effect',
    level:'reproduced',origin:'isolated_replay',studyId:verified.trials[0].id,series:verified.series}:null;
  const first=[earliest(path,report,retrieved),reproducedFinding(path,report,results),effect]
    .filter(Boolean).sort((a,b)=>a.sequence-b.sequence)[0]??null;
  const alternatives=report.causes.filter(c=>c.level==='hypothesis').map(c=>({
    code:c.code,spanId:c.spanId,checkId:c.checkId,level:c.level
  }));
  const controls=['L1','L2'].map(layer=>gateReview(array(trace.metadata.gates),layer,failed,analysis.ratings,report.impact));
  const byStage=k=>steps.filter(s=>stage(s)===k);
  const referenced=[path.selection,context,record,writer,assembly,delivery].filter(Boolean);
  const checkpoints=steps.filter(n=>referenced.includes(n)||stage(n)==='policy'||n.status==='ERROR'||stage(n)==='judge'||
      stage(n)==='assessment'||report.causes.some(c=>c.spanId===n.spanId))
    .map(n=>({spanId:n.spanId,stage:stage(n),sequence:n.attributes.sequence,
      source:referenced.includes(n),status:n.truncated?'truncated':n.status}));
  const targets=failed.map(c=>{
    const row=array(steps.find(n=>n.spanId===c.spanId)?.output?.checks).find(v=>v?.id===c.id);
    const refs=array(row?.evidence?.refs).filter(visible);
    const linked=steps.filter(s=>usable(s)&&[s.spanId,s.output?.eventId].some(v=>refs.includes(v))).map(s=>s.spanId);
    return {id:c.id,label:c.label,spanId:c.spanId,linked,unbound:refs.some(ref=>!steps.some(s=>
      usable(s)&&(s.spanId===ref||s.output?.eventId===ref)))};
  });
  return {traceId:trace.traceId,sessionId:trace.sessionId,taskId:trace.metadata.requestTrace.businessTaskId,
    experiments:experiments.map(({id,status,spanId,fixed,unstable,regressions})=>({id,status,spanId,fixed,unstable,regressions})),
    knowledge:knowledgeLink(path),quoteSources:quoteSources(path,report.panel),guidance:contextSignal(path),
    impact:report.impact,targets,first,alternatives,checkpoints,missing:path.missing,retrieved,
    generationAttempts:byStage('generate').length,controls,receiptId:delivery?.spanId,
    contrasts:analysis.contrasts.map(p=>({spanId:p.spanId,field:p.field,outcome:p.outcome,reason:p.reason})),
    admission:'diagnostic_only'};
}

export function stabilityEvidence(db,t) {
  const ev=t.metadata.requestTrace.evaluation;
  const gate=array(t.metadata.gates).filter(g=>g?.layer==='L3');
  const reported=gate.length!==1?'unknown':yes(gate[0].status)?'passed':no(gate[0].status)?'failed':'unknown';
  if(!ev)return {reported,status:'not_scheduled',trials:[]};
  if(ev.planId)return {reported,...trialStability(db,t.ownerId,t.metadata.requestTrace)};
  const rows=db.prepare(`SELECT r.trace_id,r.trial,r.session_id,t.agent_id,t.agent_hash,t.agent_version,t.environment,
    json_extract(t.metadata_json,'$.requestTrace.evaluation.topic') topic,
    json_extract(t.metadata_json,'$.requestTrace.evaluation.channel') channel,
    json_extract(b.report_json,'$.proof.context') fixture,
    json_extract(b.report_json,'$.proof.receipt') receipt,json_extract(b.report_json,'$.proof.rubric') rubric,
    json_extract(b.report_json,'$.business') business,b.eligible,b.trusted,
    json_extract(r.result_json,'$.repeat') repeat
    FROM trace_requests r JOIN traces t USING(trace_id) JOIN badcase_index b USING(trace_id)
    WHERE r.owner_id=? AND r.source=? AND r.series=? AND r.case_id=? AND r.cohort=? AND r.position=?
    ORDER BY r.trial`).all(t.ownerId,t.source,ev.series,ev.caseId,ev.cohort,t.metadata.requestTrace.position).map(decode);
  const repeat=plannedRepeat(rows[0]?.repeat??undefined);
  const different=new Set(rows.map(r=>json([r.agentId,r.agentHash,r.agentVersion,r.environment,r.topic,r.channel,r.rubric,r.fixture]))).size!==1;
  const duplicates=new Set(rows.map(r=>r.receipt)).size!==rows.length;
  const trials=rows.map(r=>({trial:r.trial,traceId:r.traceId,business:r.business}));
  const reason=!completeTrials(rows,repeat)?'partial_panel':different?'mixed_conditions':
    rows.some(r=>!r.fixture||!r.eligible||!r.trusted||!completeSession(db,r.traceId))?'incomplete_session':
    rows.some(r=>!r.receipt)?'missing_receipt':duplicates?'duplicate_receipt':
    rows.some(r=>r.business==='unknown')?'no_verdict':null;
  const failed=rows.filter(r=>r.business==='failed').length;
  return {reported,repeat,trials,failed,reason,status:reason?'unknown':!failed?'all_passed':failed===repeat?'all_failed':'unstable'};
}
