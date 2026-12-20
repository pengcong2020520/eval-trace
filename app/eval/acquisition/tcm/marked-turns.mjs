import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { digest } from '../campaign/ledger.mjs';
import { visible,reviewPolicy,reviewRequest } from './review.mjs';
import { validateDiagnostic } from '../diagnose.mjs';

// A conversational annotation is evidence on one reply. It is not approval
// of the trajectory, a second blind rating, or a release calibration set.
export function compareMarkedTurns(sourceBytes,labels,batch){
  const source=JSON.parse(sourceBytes);
  const rubric=JSON.parse(readFileSync(new URL('./rubric.json',import.meta.url)));
  if(!Array.isArray(labels) || !labels.length || batch.status!=='completed' ||
    batch.runId!==source.runId || batch.sourceRunSha256!==digest(sourceBytes) ||
    digest(rubric)!==batch.rubricSha256 || batch.instructionSha256!==digest(reviewPolicy))
    throw Error('MARKED_VERSION_MISMATCH');
  const seen=new Set(),rows=[];
  for(const label of labels){
    const {id,ref,sha,score,criterion='helpfulness'}=label;
    const c=source.cases.find(x=>x.id===id);
    const key=digest([id,ref,criterion]);
    if(!c || seen.has(key) || !rubric.scale.includes(score) || !rubric.criteria.some(r=>r.id===criterion)) throw Error('MARKED_LABEL_INVALID');
    seen.add(key);
    const candidate=JSON.stringify(c.artifact.decision,null,2);
    const answer=visible(candidate).refs.get(ref);
    if(!answer || digest(answer)!==sha) throw Error('MARKED_REF_MISMATCH');
    const attempts=batch.items.filter(x=>x.id===id);
    const item=attempts[0];
    const row={id,ref,criterion,human:score,judge:null,status:'unavailable'};
    if(attempts.length===1 && item.status==='diagnostic_only' && item.receipt?.model===batch.model &&
      item.receipt.status==='passed' && item.candidateSha256===digest(candidate) && item.instructionSha256===digest(reviewPolicy) &&
      item.inputSha256===digest(reviewRequest(rubric,c.input,candidate).prompt)){
      const result=validateDiagnostic(item.judgment,candidate,rubric).criteria.find(r=>r.id===criterion);
      if(result.ref!==ref) row.status='different_turn';
      else {
        row.judge=result.score;
        row.status=score===result.score?'matched':'disagreed';
      }
    }
    rows.push(row);
  }
  const count=status=>rows.filter(r=>r.status===status).length;
  return {model:batch.model,rubricSha256:batch.rubricSha256,admission:'diagnostic_only',eligibleForLive:false,
    total:rows.length,compared:count('matched')+count('disagreed'),matched:count('matched'),disagreed:count('disagreed'),
    differentTurn:count('different_turn'),unavailable:count('unavailable'),rows};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [file,labels,...batches]=process.argv.slice(2);
  if(!batches.length) throw Error('MARKED_BATCH_REQUIRED');
  const read=f=>JSON.parse(readFileSync(f));
  console.log(JSON.stringify(batches.map(f=>compareMarkedTurns(readFileSync(file,'utf8'),read(labels),read(f))),null,2));
}
