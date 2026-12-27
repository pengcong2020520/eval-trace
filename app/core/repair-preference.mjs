import {randomUUID} from 'node:crypto';
import {decode,hash,json,reject} from './contracts.mjs';
import {message} from './badcase-analysis.mjs';
import {snapshot} from './review-material.mjs';

// Bind a blind comparison to the delivered reply and the exact unsent
// alternative. Repeated patches producing the same text share one vote pair.
// Reviewers see neither the variant's origin nor the patch or its rule scores.
function pair(db,trace,trial){
  const target=trial.rows[0],reply=message(trace.output);
  if(!trace.trusted||!target?.changed||!target.variant?.trim()||target.variant.trim()===reply.trim())return;
  const source=trace.reviewMaterial??decode(db.prepare(`SELECT material_json FROM review_queue
    WHERE id=? AND trace_id=? AND kind='single' AND status<>'archived'`).get(trace.queueId,trace.traceId))?.material;
  if(!source||source.truncated||source.outputs?.[0]!==reply||!source.messages?.length||
    json([source.messages,reply,target.variant]).includes('[REDACTED]'))return;
  const key=hash(json([trace.evidenceHash,source.messages,reply,target.variant]));
  const row=decode(db.prepare(`SELECT * FROM review_queue WHERE trace_id=? AND kind='pairwise'
    AND other_trace_id IS NULL AND json_extract(material_json,'$.repairPair')=?`).get(trace.traceId,key));
  return {key,row,left:{...source,reply},right:{...source,reply:target.variant}};
}

export function requestComparison(db,context,trialId,user){
  const {trace,job}=context;
  const trial=job?.output.trials.find(t=>t.id===trialId);
  const item=trial&&pair(db,trace,trial);
  if(!item)reject(409,'MISSING_VARIANT');
  if(item.row)return item.row.id;
  if(trial.status==='ready_for_review')reject(409,'ALREADY_VERIFIED');
  const material={...snapshot(item.left,item.right),repairPair:item.key};
  const id=randomUUID();
  db.prepare(`INSERT INTO review_queue(id,trace_id,kind,material_json,created_by,created_ms)
    VALUES(?,?,'pairwise',?,?,?)`).run(id,trace.traceId,json(material),user.id,Date.now());
  return id;
}

function preference(db,{row,left,right}){
  if(!row)return 'available';
  if(row.status==='disputed')return 'split';
  if(row.status!=='confirmed')return 'pending';
  const votes=db.prepare(`SELECT reviewer_id,role,updated_ms,verdict FROM review_decisions
    WHERE queue_id=? AND status='confirmed'`).all(row.id);
  if(votes.length!==2||new Set(votes.map(v=>v.reviewer_id)).size!==2||
    !['primary','independent'].every(role=>votes.some(v=>v.role===role))||
    votes.some(v=>v.updated_ms>Date.now()-5000))return 'pending';
  const {swap,outputs,messages}=row.material;
  if(json(messages)!==json(left.messages)||outputs[Number(swap)]!==left.reply||
      outputs[Number(!swap)]!==right.reply||votes[0].verdict!==votes[1].verdict)return 'split';
  const choice=votes[0].verdict;
  if(choice==='tie')return 'tie';
  return choice===(swap?'A':'B')?'variant':'delivered';
}

export function comparisonStatus(db,trace,variant){
  const item=pair(db,trace,{rows:[{changed:true,variant}]});
  return item?preference(db,item):null;
}

export function withComparisons(db,trace,job){
  for(const trial of job.output.trials){
    const variant=trial.rows[0]?.variant;
    const evalRow=trial.rows[0]?.changed&&variant&&db.prepare('SELECT result_json FROM semantic_rechecks WHERE trace_id=? AND target=?')
      .get(trace.traceId,hash(variant));
    if(evalRow){
      const result=JSON.parse(evalRow.result_json);
      trial.semantic=result.status;
      if(!['recovered','clear_pair'].includes(result.status)||!['recovered','clear_pair'].includes(result.rules.candidate.status)){
        trial.blockers.push('semantic_unresolved');
        if(trial.status==='ready_for_review')trial.status='blocked';
      }else if(result.judgeOverlap&&comparisonStatus(db,trace,variant)!=='variant'){
        trial.blockers.push('independent_review_needed');
        if(trial.status==='ready_for_review')trial.status='blocked';
      }
    }
    const item=pair(db,trace,trial);
    if(!item||!item.row&&trial.status==='ready_for_review')continue;
    const status=preference(db,item);
    trial.preference=status;
    // A preference cannot clear missing semantic checks, controls or gates.
    if(item.row&&status!=='variant'){
      trial.blockers.push('preference_unresolved');
      if(trial.status==='ready_for_review')trial.status='blocked';
    }
  }
  return job;
}
