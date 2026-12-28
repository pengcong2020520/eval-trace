import {completeTrials} from '../eval/stability.mjs';
import {decode} from './contracts.mjs';
import {observeRequest} from './request-observations.mjs';

// Fixed prompts and initial history were checked at ingestion. Earlier replies
// are effects of each trial: do not require the model to have repeated them.
export function trialStability(db,owner,request) {
  const {planId,caseId,repeat,judgeDigest}=request.evaluation;
  const rows=db.prepare(`SELECT t.*,s.trial,s.seed,e.receipt,e.defect,
    (SELECT count(*) FROM trial_executions a WHERE a.session_id=e.session_id) turns,
    EXISTS(SELECT 1 FROM trial_executions x WHERE x.owner_id=e.owner_id AND x.receipt=e.receipt
      AND x.trace_id<>e.trace_id) recycled
    FROM trial_slots s JOIN trial_executions e USING(session_id) JOIN traces t ON t.trace_id=e.trace_id
    WHERE s.plan_id=? AND s.case_id=? AND e.position=? AND e.owner_id=? AND t.owner_id=? AND t.source='http'
    ORDER BY s.trial`).all(planId,caseId,request.position,owner,owner).map(decode);
  const spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid');
  const trials=rows.map(t=>{
    t.spans=spans.all(t.traceId).map(decode);
    const {l1,l2}=observeRequest(db,t);
    const vote=l2.receipt;
    const reason=t.turns!==request.total?'incomplete_session':t.recycled?'duplicate_receipt':t.defect||
      (vote?.capture?.type!=='local-model'||vote.capture.digest!==judgeDigest?'missing_local_judge':
        !l1.measured||!l2.measured?'no_verdict':null);
    const result=reason?'unknown':l1.status==='passed'&&l2.status==='passed'?'passed':'failed';
    return {trial:t.trial,sessionId:t.sessionId,traceId:t.traceId,seed:t.seed,generationReceipt:t.receipt,
      judgeReceipt:vote?.receiptId,l1:l1.status,l2:l2.status,result,reason};
  });
  const reason=!completeTrials(trials,repeat)?'partial_panel':trials.find(r=>r.reason)?.reason??null;
  const failed=trials.filter(r=>r.result==='failed').length;
  return {planId,repeat,trials,reason,failed,
    status:reason?'unknown':failed===0?'all_passed':failed===repeat?'all_failed':'unstable'};
}
