import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { decode, hash, json } from './contracts.mjs';
import { autoRepair,refreshRepairs } from './repair-runner.mjs';
import { autoStudy } from './cause-studies.mjs';
import { message } from './badcase-analysis.mjs';
import { readEvaluations } from './evaluation-receipts.mjs';
import { compareProof, compareVersions, completeSession, orderAttempts } from './regression-evidence.mjs';
import { completeTrials, plannedRepeat } from '../eval/stability.mjs';

const select=`SELECT b.*,r.owner_id,r.source,r.session_id,r.cohort,r.trial,json_extract(r.result_json,'$.repeat') repeat,t.agent_version,t.output_json,q.status review_status,d.verdict,
  json_extract(d.data_json,'$.regressionId') item_id,
  json_extract(d.data_json,'$.fields.correctedOutput') correction
  FROM badcase_index b JOIN traces t USING(trace_id) JOIN trace_requests r USING(trace_id) LEFT JOIN review_queue q ON b.queue_id=q.id
  LEFT JOIN review_decisions d ON d.queue_id=q.id AND d.role='primary' AND d.status='confirmed' `;
const get=(db,id)=>decode(db.prepare(select+' WHERE b.trace_id=?').get(id));
const accepts=(rules,text)=>evaluateL1Assertions(rules,{job:{status:'completed'},replyText:text}).pass;
const green=g=>['passed','pass'].includes(g);
function judge(db,source,candidate) {
  if(source.trial!=null&&plannedRepeat(source.repeat??undefined)!==plannedRepeat(candidate.repeat??undefined))
    return ['unknown','plan_mismatch'];
  if(!candidate.trusted||!candidate.eligible||!source.trusted||!source.eligible)
    return ['unknown','evidence'];
  const reply=message(candidate.output);
  if(!reply.trim())return ['unknown','evidence'];
  if(!completeSession(db,source.traceId)||!completeSession(db,candidate.traceId))return ['unknown','incomplete_session'];
  if(!source.report.proof?.context||source.report.proof.context!==candidate.report.proof?.context)return ['unknown','context_changed'];
  // A reference is an anchor, not a demand for one specific phrasing.
  // Exact repeats still fail. Other variants need the independent verdict
  // in compareProof and all of the ordinary evidence and quality gates.
  if(!accepts(source.active,reply)) {
    const referenceOnly=source.verdict==='fail'&&source.regressionId&&Object.keys(source.active).length===1&&
      source.active.expectedReplies?.length===1&&source.active.expectedReplies[0]===source.correction;
    if(!referenceOnly||reply.trim()===message(source.output).trim())return ['failed','assertion'];
  }
  const {business,gate,flags}=candidate.report;
  if(candidate.reviewStatus==='confirmed'&&candidate.verdict==='fail')return ['failed','human'];
  if(business==='failed'||flags.some(f=>['L1','L2','negative','safety','citation_gap','cancelled'].includes(f)))return ['failed','quality'];
  if(candidate.tier==='anomaly'&&candidate.reviewStatus==='pending')return ['unknown','unresolved'];
  if(candidate.reviewStatus==='disputed'||candidate.reviewStatus==='second_review'||flags.includes('unresolved_check'))
    return ['unknown','unresolved'];
  if(business!=='passed'||!['L1','L2'].every(k=>gate.some(([name])=>name===k))||gate.some(([,v])=>!green(v)))
    return ['unknown','gates'];
  // A bound request grade can contradict a green producer claim. It cannot
  // replace missing evidence, a human decision or a failed assertion.
  if(readEvaluations(db,candidate).judge?.status==='failed')return ['unknown','judge_disagreement'];
  const missing=compareProof(source,candidate,reply);
  return missing?['unknown',missing]:['passed','matched'];
}

// A different cohort or a repeat of the same revision cannot fix a case.
// Reject older semantic versions even when they are uploaded later.
function compare(db,source,candidate) {
  if(!source.active||!source.revision||!candidate.revision||source.revision===candidate.revision||
    candidate.started<=source.started)return;
  if(compareVersions(candidate.agentVersion,source.agentVersion)<0)return;
  const [status,reason]=judge(db,source,candidate);
  db.prepare(`INSERT OR REPLACE INTO badcase_runs(source_id,candidate_id,revision,started,status,reason,version,rule_hash,cohort,trial)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(source.traceId,candidate.traceId,candidate.revision,candidate.started,
      status,reason,candidate.agentVersion,hash(json(source.active)),candidate.cohort,candidate.trial);
}

export function readRuns(db,id) {
  return orderAttempts(db.prepare(`SELECT r.*,json_extract(b.report_json,'$.proof.receipt') receipt
    FROM badcase_runs r LEFT JOIN badcase_index b ON b.trace_id=r.candidate_id
    WHERE r.source_id=? ORDER BY r.started DESC,r.candidate_id`).all(id).map(decode));
}
// Match the existing L3 panel. Single unnumbered production requests have
// no trial contract. Never pool numbered attempts from different cohorts.
function fullPanel(current,source) {
  const groups=new Map();
  for(const r of current) {
    if(r.trial==null)continue;
    if(!groups.has(r.cohort))groups.set(r.cohort,[]);
    groups.get(r.cohort).push(r);
  }
  return [...groups.values()].every(rows=>completeTrials(rows,plannedRepeat(source.repeat??undefined)));
}
function summarize(db,source) {
  let state=source.reviewStatus||source.state;
  if(state==='confirmed'){
    if(source.verdict==='pass')state='dismissed';
    else if(!source.active)state='inconclusive';
    else {
      const runs=readRuns(db,source.traceId);
      const current=runs.filter(r=>r.latest);
      if(current.some(r=>r.status==='failed'))state='reopened';
      else if(current.some(r=>r.status!=='passed'))state='inconclusive';
      else state=current.length&&fullPanel(current,source)?'verified':'waiting';
    }
  }
  db.prepare('UPDATE badcase_index SET state=? WHERE trace_id=?').run(state,source.traceId);
}

export function compareIncoming(db,id) {
  const candidate=get(db,id);
  if(!candidate?.matchKey||!candidate.revision)return;
  const sources=db.prepare(select+` WHERE b.match_key=? AND b.started<? AND b.active_json IS NOT NULL`)
    .all(candidate.matchKey,candidate.started).map(decode);
  for(const source of sources) {
    compare(db,source,candidate);
    summarize(db,source);
  }
}

// Both imported and locally judged receipts commit on the application
// connection. Reuse the full attempt ordering here so a late vote on an
// older revision cannot revoke a newer verified panel.
export function watchRetestVerdicts(db) {
  db.function('recheck_retest', id => { compareIncoming(db,id); return null; });
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS bc_request_verdict AFTER INSERT ON main.evaluation_receipts
    WHEN new.scope='request' AND json_extract(new.grade_json,'$.status')='failed'
    BEGIN SELECT recheck_retest(new.anchor); END`);
  const stale=db.prepare(`SELECT DISTINCT r.candidate_id FROM badcase_runs r
    JOIN evaluation_receipts e ON e.anchor=r.candidate_id AND e.scope='request'
    WHERE r.status='passed' AND json_extract(e.grade_json,'$.status')='failed'`).all();
  for(const row of stale)compareIncoming(db,row.candidate_id);
}

// Rebuild on second review and undo as well as on import. A machine proposal
// cannot silently replace a human's tested correction, or survive a dispute.
export function syncRegression(db,id) {
  const row=get(db,id);
  if(!row)return;
  const item=row.reviewStatus==='confirmed'&&row.verdict==='fail'&&row.itemId?
    decode(db.prepare('SELECT * FROM dataset_items WHERE id=? AND source_trace_id=?').get(row.itemId,id)):null;
  const rules=item?.assertions??(!row.verdict?row.assertions:null);
  const output=message(row.output);
  const active=row.trusted&&row.matchKey&&row.revision&&rules&&Object.keys(rules).length&&
    (!item||item.status==='reviewed'&&item.expected?.failedOutput===output)&&!accepts(rules,output)?rules:null;
  db.prepare('UPDATE badcase_index SET active_json=?,regression_id=? WHERE trace_id=?')
    .run(active?json(active):null,item?.id??null,id);
  db.prepare('DELETE FROM badcase_runs WHERE source_id=? AND reason<>?').run(id,'expired');
  db.prepare('DELETE FROM badcase_runs WHERE source_id=? AND rule_hash<>?').run(id,hash(json(active)));
  if(active) {
    const matches=db.prepare(select+' WHERE b.match_key=? AND b.started>?')
      .all(row.matchKey,row.started).map(decode);
    for(const candidate of matches) compare(db,{...row,active,regressionId:item?.id??null},candidate);
  }
  summarize(db,{...row,active});
  autoStudy(db,id);
  autoRepair(db,id);
  refreshRepairs(db,id);
}

export function reviewChanged(db,queueId) {
  const row=db.prepare('SELECT trace_id FROM badcase_index WHERE queue_id=?').get(queueId);
  if(!row)return;
  syncRegression(db,row.trace_id);
  compareIncoming(db,row.trace_id);
}
