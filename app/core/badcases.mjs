import defaults from '../eval/defaults.json' with { type: 'json' };
import { plannedRepeat } from '../eval/stability.mjs';
import { randomUUID } from 'node:crypto';
import { decode, hash, json, paging, reject } from './contracts.mjs';
import { transaction } from './sql.mjs';
import {citationCause,citationReport} from './retrieval-evidence.mjs';
import { inspectCase, message } from './badcase-analysis.mjs';
import {initIterations} from './iterations.mjs';
import {initRepairs,autoRepair,repairEngine} from './repair-runner.mjs';
import {initStudies,autoStudy,studies} from './cause-studies.mjs';
import {installReceipts} from './evaluation-receipts.mjs';
import {requestEvaluation} from './request-gates.mjs';
import {explainTrace,stabilityEvidence} from './cause-evidence.mjs';
import {flagPanel} from './panel-replay.mjs';
import {initIssues,issueFilter,issueKey} from './issues.mjs';
import { initChecks,applyChecks,coverageTarget,deliveredAnswer,detectionRoute,screen } from './independent-checks.mjs';
import { snapshot, view } from './review-material.mjs';
import { syncRegression, compareIncoming, readRuns, reviewChanged } from './badcase-runs.mjs';

// Only sealed requests have immutable receipts, position and a validated
// predecessor chain. Runtime triage and partial OTLP spans keep their own flow.
export function initializeCases(db,rate) {
  transaction(db,()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS badcase_index(
      trace_id TEXT PRIMARY KEY REFERENCES traces ON DELETE CASCADE,
      match_key TEXT, group_key TEXT NOT NULL, tier TEXT NOT NULL, priority INTEGER NOT NULL,
      report_json TEXT NOT NULL, assertions_json TEXT NOT NULL, queue_id TEXT REFERENCES review_queue ON DELETE SET NULL,
      state TEXT NOT NULL, active_json TEXT, regression_id TEXT, revision TEXT,
      started REAL NOT NULL, eligible INTEGER NOT NULL, trusted INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bc_match ON badcase_index(match_key,started);
    CREATE INDEX IF NOT EXISTS bc_queue ON badcase_index(queue_id);
    CREATE INDEX IF NOT EXISTS bc_group ON badcase_index(group_key);
    CREATE TABLE IF NOT EXISTS badcase_runs(
      source_id TEXT NOT NULL REFERENCES badcase_index ON DELETE CASCADE,
      candidate_id TEXT NOT NULL, revision TEXT NOT NULL, started REAL NOT NULL,
      status TEXT NOT NULL, reason TEXT NOT NULL, version TEXT, rule_hash TEXT NOT NULL, cohort TEXT, trial INTEGER,
      PRIMARY KEY(source_id,candidate_id)
    );
    CREATE INDEX IF NOT EXISTS bc_regression ON badcase_index(regression_id);
    CREATE TRIGGER IF NOT EXISTS bc_item_deleted AFTER DELETE ON dataset_items BEGIN
      DELETE FROM badcase_runs WHERE source_id IN (SELECT trace_id FROM badcase_index WHERE regression_id=old.id);
      UPDATE badcase_index SET state='inconclusive',active_json=NULL,regression_id=NULL WHERE regression_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS bc_item_changed AFTER UPDATE ON dataset_items
      WHEN new.status<>'reviewed' OR old.input_json<>new.input_json OR old.assertions_json<>new.assertions_json
        OR old.expected_json IS NOT new.expected_json OR old.source_trace_id IS NOT new.source_trace_id BEGIN
      DELETE FROM badcase_runs WHERE source_id IN (SELECT trace_id FROM badcase_index WHERE regression_id=old.id);
      UPDATE badcase_index SET state='inconclusive',active_json=NULL,regression_id=NULL WHERE regression_id=old.id;
    END;
    CREATE INDEX IF NOT EXISTS bc_reverse ON badcase_runs(candidate_id);
    CREATE TRIGGER IF NOT EXISTS bc_lost AFTER DELETE ON badcase_index BEGIN
      UPDATE badcase_runs SET status='unknown',reason='expired' WHERE candidate_id=old.trace_id;
      UPDATE badcase_index SET state='inconclusive' WHERE state='verified' AND
        trace_id IN (SELECT source_id FROM badcase_runs WHERE candidate_id=old.trace_id);
    END;`);
    installReceipts(db);
    initChecks(db);
    initStudies(db);
    initRepairs(db);
    initIterations(db);
    initIssues(db);
    const missing=db.prepare(`SELECT r.trace_id FROM trace_requests r LEFT JOIN badcase_index b USING(trace_id)
      WHERE b.trace_id IS NULL ORDER BY r.rowid`).all();
    for(const row of missing) observeCases(db,[row.trace_id],rate);
    reconcileCitations(db,rate);
    const legacy=db.prepare("SELECT trace_id FROM badcase_index WHERE json_type(report_json,'$.independent') IS NULL").all();
    for(const {trace_id:id} of legacy)refreshCase(db,id,rate);
    const pending=db.prepare(`SELECT b.trace_id FROM badcase_index b LEFT JOIN study_inputs i USING(trace_id)
      WHERE i.trace_id IS NULL AND (b.tier='anomaly' OR b.regression_id IS NOT NULL)`).all();
    for(const row of pending)autoStudy(db,row.trace_id);
    const backfill=db.prepare(`SELECT b.trace_id FROM badcase_index b WHERE b.active_json IS NOT NULL AND
      NOT EXISTS (SELECT 1 FROM repair_batches p WHERE p.source_id=b.trace_id AND p.regression_id IS b.regression_id
        AND json_extract(p.output_json,'$.engine')=?)`).all(repairEngine);
    for(const row of backfill)autoRepair(db,row.trace_id);
  });
}

function receiptFor(db,id) {
  const row=decode(db.prepare(`SELECT status,output_json FROM spans WHERE trace_id=?
    AND json_extract(attributes_json,'$.stage')='delivery'
    ORDER BY json_extract(attributes_json,'$.sequence') DESC LIMIT 1`).get(id));
  return row?.status!=='ERROR'?row?.output:null;
}

export function conversation(db,t) {
  const request=t.metadata.requestTrace;
  const rows=db.prepare(`SELECT r.trigger,r.position,t.input_json,t.truncated,
      (SELECT output_json FROM spans s WHERE s.trace_id=r.trace_id AND s.status<>'ERROR'
        AND json_extract(s.attributes_json,'$.stage')='delivery'
        ORDER BY json_extract(s.attributes_json,'$.sequence') DESC LIMIT 1) delivered_json,
      EXISTS(SELECT 1 FROM spans s WHERE s.trace_id=r.trace_id AND json_extract(s.attributes_json,'$.stage')='assessment') assessed
    FROM trace_requests r JOIN traces t USING(trace_id)
    WHERE r.owner_id=? AND r.source=? AND r.session_id=? AND r.position<=?
    ORDER BY r.position DESC LIMIT 100`).all(t.ownerId,t.source,t.sessionId,request.position).reverse().map(decode);
  const messages=[],inputs=[],fixture=[];
  let incomplete=rows.length!==request.position,assessed=false,used=0;
  for(const row of rows) {
    const current=row.position===request.position;
    if(!current&&row.trigger==='user'&&!['sent','stopped'].includes(row.delivered?.status))incomplete=true;
    if(!current&&row.assessed)assessed=true;
    fixture.push([row.position,row.trigger,row.input,current?null:row.delivered?.status,
      current?null:message(row.delivered)]);
    if(row.truncated)incomplete=true;
    if(row.trigger==='user') {
      const turns=view(row.input,null).messages;
      const content=turns.findLast(m=>m.role==='user')?.content;
      if(!content||content.includes('[REDACTED]'))incomplete=true;
      if(content){
        inputs.push([row.position,content]);
        messages.push({role:'user',content});
        used+=content.length;
      }
    }
    const answer=row.delivered?.status==='sent'?message(row.delivered):'';
    if(!current&&answer) {
      messages.push({role:'assistant',content:answer});
      used+=answer.length;
    }
  }
  return {messages,inputs,fixture,incomplete:incomplete||used>64000,assessed};
}

export function queueCase(db,id,priority) {
  const prior=db.prepare(`SELECT id FROM review_queue WHERE trace_id=? AND kind='single'
    AND json_extract(material_json,'$.spanId') IS NULL AND status<>'archived' ORDER BY created_ms DESC LIMIT 1`).get(id);
  if(prior) {
    db.prepare('UPDATE review_queue SET priority=max(priority,?) WHERE id=?').run(priority,prior.id);
    return prior.id;
  }
  const t=decode(db.prepare('SELECT * FROM traces WHERE trace_id=?').get(id));
  const history=conversation(db,t);
  const receipt=receiptFor(db,id);
  const reply=receipt?.status==='sent'?message(receipt):'';
  if(history.incomplete||!history.inputs.length||(!reply.trim()&&receipt?.status!=='stopped'))return null;
  const material=snapshot({messages:history.messages,reply,silent:!reply.trim(),followup:[],
    truncated:false,environment:t.environment});
  const standard='case:'+hash(id);
  // An archived automatic candidate remains a historical record. A new,
  // explicit request for review must get a fresh identity.
  const queueId=db.prepare('SELECT 1 FROM review_queue WHERE id=?').get(standard)?randomUUID():standard;
  db.prepare(`INSERT INTO review_queue(id,trace_id,priority,material_json,created_by,created_ms)
    VALUES(?,?,?,?,?,?)`).run(queueId,id,priority,json(material),'system',Date.now());
  return queueId;
}

function assess(db,t,history,rate,prior) {
  const result=inspectCase(t,history,rate), scores=prior?.independent??screen(db,t);
  applyChecks(result,scores,prior?.coverageGap??(coverageTarget(db,t.traceId)===t.traceId));
  flagPanel(db,t.traceId,result);
  const rank=defaults.triage.priority;
  if(result.report.panel?.status==='flagged')result.priority=Math.max(result.priority,rank.failure);
  if(result.report.panel?.status==='split')result.priority=Math.max(result.priority,rank.other);
  if(result.report.flags.includes('independent_failure'))
    result.priority=Math.max(result.priority,result.report.flags.includes('escaped')?rank.urgent:rank.failure);
  if(result.tier==='coverage')result.priority=rank.other;
  return result;
}

// Only the derived index used the old ID decoder. Repair it in the startup
// transaction, without changing the sealed evidence or requesting new reviews
// from a model. Keep user-managed queues, work in progress and review history.
function reconcileCitations(db,rate) {
  const stale=db.prepare(`SELECT b.trace_id FROM badcase_index b
    WHERE json_type(report_json,'$.retrieval')='object'
      AND json_extract(report_json,'$.retrieval.version') IS NULL`).all();
  const load=db.prepare('SELECT * FROM badcase_index WHERE trace_id=?');
  const steps=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid');
  const save=db.prepare('UPDATE badcase_index SET report_json=? WHERE trace_id=?');
  const managed=db.prepare(`SELECT 1 FROM badcase_index b WHERE b.trace_id=? AND (
    b.active_json IS NOT NULL OR b.regression_id IS NOT NULL OR b.state NOT IN ('pending','investigate')
    OR EXISTS(SELECT 1 FROM review_decisions WHERE queue_id=b.queue_id)
    OR EXISTS(SELECT 1 FROM badcase_runs WHERE candidate_id=b.trace_id OR source_id=b.trace_id)
    OR EXISTS(SELECT 1 FROM iteration_events WHERE trace_id=b.trace_id)
    OR EXISTS(SELECT 1 FROM issue_split WHERE trace_id=b.trace_id)
    OR EXISTS(SELECT 1 FROM issue_alias WHERE origin=b.group_key OR target=b.group_key)
    OR EXISTS(SELECT 1 FROM issue_events WHERE issue_id=b.group_key)
    OR (b.queue_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM review_queue q WHERE q.id=b.queue_id
      AND q.trace_id=b.trace_id AND q.created_by='system' AND q.kind='single' AND q.status='pending')))`);
  for(const {trace_id:id} of stale) {
    const {report,queueId}=decode(load.get(id));
    const old=report.flags.includes('citation_gap');
    const r=citationReport(steps.all(id).map(decode));
    report.retrieval=r;
    const gap=!!r?.missing?.length;
    if(old!==gap&&(!queueId||queueId==='case:'+hash(id))&&!managed.get(id)) {
      refreshCase(db,id,rate,true);
      continue;
    }
    if(old&&gap) {
      report.causes=report.causes.map(c=>c.code==='citation_gap'?citationCause(r):c);
    } else if(old) {
      report.flags=report.flags.filter(f=>f!=='citation_gap');
      report.causes=report.causes.filter(c=>c.code!=='citation_gap');
    } else if(gap) {
      report.flags.push('citation_gap');
      report.causes.push(citationCause(r));
    }
    save.run(json(report),id);
  }
}

function refreshCase(db,id,rate,repairCitations=false) {
  const t=decode(db.prepare(`SELECT t.*,b.queue_id,b.tier,b.report_json FROM traces t
    JOIN badcase_index b USING(trace_id) WHERE trace_id=?`).get(id));
  if(!t)return;
  t.spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid').all(id).map(decode);
  const result=assess(db,t,conversation(db,t),rate,repairCitations?t.report:null);
  if(t.report.flags.includes('recurrence')) {
    result.report.flags.push('recurrence');
    result.tier='anomaly';result.priority=defaults.triage.priority.recurrence;
  }
  if(repairCitations&&t.queueId&&t.report.flags.includes('citation_gap')&&
    ['clear','coverage'].includes(result.tier)) {
    db.prepare("UPDATE review_queue SET status='archived' WHERE id=?").run(t.queueId);
    db.prepare("UPDATE badcase_index SET queue_id=NULL,state='investigate' WHERE trace_id=?").run(id);
    t.queueId=null;
  }
  if(t.queueId&&t.tier==='anomaly'&&!repairCitations)result.tier='anomaly';
  const {tier,group,priority,report,assertions}=result;
  const queue=t.queueId??(['sample','anomaly'].includes(tier)?queueCase(db,id,priority):null);
  if(queue)db.prepare('UPDATE review_queue SET priority=max(priority,?) WHERE id=?').run(priority,queue);
  db.prepare(`UPDATE badcase_index SET tier=?,priority=?,group_key=?,report_json=?,assertions_json=?,
    state=CASE WHEN queue_id IS NULL AND ? IS NOT NULL THEN 'pending' ELSE state END,queue_id=? WHERE trace_id=?`)
    .run(tier,priority,group,json(report),json(assertions),queue,queue,id);
  syncRegression(db,id);
  compareIncoming(db,id);
}

export function handleDetection(context,evaluators,rate) {
  const {db}=context;
  return detectionRoute(context,evaluators,{
    refresh:id=>refreshCase(db,id,rate),
    material:t=>{
      t.spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid').all(t.traceId).map(decode);
      const history=conversation(db,t),receipt=deliveredAnswer(t);
      if(history.incomplete||!history.inputs.length||!receipt)return {};
      return {text:receipt.text,spanId:receipt.node.spanId,input:json(history.messages)};
    },
    requestReview:traceId=>{
      const row=db.prepare('SELECT queue_id,priority FROM badcase_index WHERE trace_id=?').get(traceId);
      const id=row.queue_id||queueCase(db,traceId,row.priority);
      if(!id)reject(409,'REVIEW_UNAVAILABLE');
      db.prepare('UPDATE badcase_index SET queue_id=? WHERE trace_id=?').run(id,traceId);
      reviewChanged(db,id);
      context.platform.audit(context.user.id,'coverage_review_requested',{traceId,id});
      return {id};
    }
  });
}

export function observeCases(db,ids,rate) {
  for(const id of ids) {
    const t=decode(db.prepare(`SELECT t.* FROM traces t JOIN trace_requests r USING(trace_id)
      LEFT JOIN badcase_index b USING(trace_id) WHERE t.trace_id=? AND b.trace_id IS NULL`).get(id));
    if(!t)continue;
    t.spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid').all(id).map(decode);
    const history=conversation(db,t);
    const {tier,priority,report,group,assertions}=assess(db,t,history,rate);
    const request=t.metadata.requestTrace,ev=request.evaluation;
    const match=t.agentId&&history.inputs.length&&!history.incomplete&&request.trigger==='user'
      ? hash(json([t.ownerId,t.source,t.environment,t.agentId,ev?.series,ev?.caseId,ev?.topic,ev?.channel,
          request.position,history.inputs])):null;
    const revision=t.agentHash||t.agentVersion||null;
    const timestamped=t.spans.some(span=>span.startMs!=null&&!span.attributes['timing.unavailable']);
    const trusted=report.impact==='sent'&&!['delivery_mismatch','incomplete','execution','engineering','blocked_but_sent']
      .some(f=>report.flags.includes(f))&&!message(t.output).includes('[REDACTED]');
    const queueId=['sample','anomaly'].includes(tier)?queueCase(db,id,priority):null;
    db.prepare(`INSERT INTO badcase_index(trace_id,match_key,group_key,tier,priority,report_json,assertions_json,
      state,queue_id,revision,started,eligible,trusted) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,match,group,tier,priority,json(report),json(assertions),queueId?'pending':'investigate',queueId,
        revision,t.startMs,Number(timestamped&&ev?.eligible!==false&&ev?.origin!=='reconstructed'),Number(trusted));
    syncRegression(db,id);
    compareIncoming(db,id);
    if(request.position>1&&request.position===request.total) {
      const earlier=db.prepare(`SELECT trace_id FROM trace_requests WHERE owner_id=? AND source=? AND session_id=?
        AND position<?`).all(t.ownerId,t.source,t.sessionId,request.position);
      const gap=coverageTarget(db,id);
      for(const prior of earlier) {
        if(gap===prior.trace_id){refreshCase(db,gap,rate);continue;}
        syncRegression(db,prior.trace_id);
        compareIncoming(db,prior.trace_id);
      }
    }
  }
  if(ids.length)syncRecurrences(db);
}

// Called with the queue transaction. Only materialize new review work after
// the independent review can no longer be undone.
export function syncRecurrences(db) {
  const rows=db.prepare(`SELECT DISTINCT b.trace_id FROM badcase_runs r
    JOIN badcase_index a ON a.trace_id=r.source_id JOIN badcase_index b ON b.trace_id=r.candidate_id
    JOIN review_decisions d ON d.queue_id=a.queue_id AND d.role='independent' AND d.status='confirmed'
    WHERE a.regression_id IS NOT NULL AND d.updated_ms<=? AND r.status='failed'
      AND b.tier IN ('clear','sample','coverage')`).all(Date.now()-5000);
  for(const row of rows) {
    const priority=defaults.triage.priority.recurrence;
    const id=row.trace_id,queue=queueCase(db,id,priority);
    db.prepare(`UPDATE badcase_index SET tier='anomaly',priority=?,queue_id=?,
      report_json=json_insert(report_json,'$.flags[#]','recurrence') WHERE trace_id=?`).run(priority,queue,id);
    if(queue)reviewChanged(db,queue);
  }
}

const listFrom=` FROM badcase_index b JOIN traces t USING(trace_id) JOIN trace_requests r USING(trace_id) `;
const columns=`${issueKey} issue_id,b.trace_id,b.state,b.priority,b.tier,b.group_key,b.queue_id,b.regression_id,
   t.agent_version,t.agent_id,t.session_id,r.position,r.case_id,r.trial,r.cohort,
   json_extract(r.result_json,'$.repeat') repeat,
   json_extract(t.metadata_json,'$.requestTrace.evaluation.topic') topic,
   json_extract(b.report_json,'$.flags') flags_json,json_extract(b.report_json,'$.causes[0].code') cause,
   json_extract(b.report_json,'$.causes[0].level') level,t.input_preview,
   (SELECT count(*) FROM badcase_index s WHERE s.group_key=b.group_key AND s.tier<>'clear') frequency,
   (SELECT count(*) FROM badcase_runs u WHERE u.source_id=b.trace_id) runs`;

function list(db,params) {
  const {limit,offset}=paging(params);
  const filters=["b.tier<>'clear'"],args=[];
  for(const [name,column] of [['state','b.state'],['tier','b.tier'],['group','b.group_key'],['case','r.case_id']]) {
    const value=params.get(name);
    if(value){filters.push(column+'=?');args.push(value);}
  }
  const issue=params.get('issue');
  if(issue){filters.push(issueFilter);args.push(issue);}
  const flag=params.get('flag');
  if(flag){filters.push("EXISTS(SELECT 1 FROM json_each(b.report_json,'$.flags') WHERE value=?)");args.push(flag);}
  const where=listFrom+' WHERE '+filters.join(' AND ');
  const total=db.prepare('SELECT count(*) n'+where).get(...args).n;
  const counts=db.prepare(`SELECT state,count(*) n FROM badcase_index WHERE tier<>'clear' GROUP BY state`).all();
  const items=db.prepare('SELECT '+columns+where+` ORDER BY b.state IN ('verified','dismissed'),
    b.state='reopened' DESC,b.priority DESC,frequency DESC,b.started DESC,b.trace_id LIMIT ? OFFSET ?`)
    .all(...args,limit,offset).map(decode);
  for(const row of items)row.urgent=row.priority>=defaults.triage.priority.urgent;
  return {total,items,limit,offset,counts:Object.fromEntries(counts.map(c=>[c.state,c.n]))};
}

function detail(db,id,user) {
  const row=decode(db.prepare('SELECT '+columns+`,b.report_json,b.assertions_json,b.active_json,t.output_json`+
    listFrom+' WHERE b.trace_id=?').get(id));
  if(!row)reject(404,'CASE_NOT_FOUND');
  const t=decode(db.prepare('SELECT * FROM traces WHERE trace_id=?').get(id));
  const history=conversation(db,t);
  const receipt=receiptFor(db,id);
  t.spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid').all(id).map(decode);
  const replay=studies(db,id);
  const diagnosis={...explainTrace(t,row.report,replay.results,replay.reproduction),stability:stabilityEvidence(db,t),
    reproduction:{...replay.reproduction,series:replay.reproduction.series.map(({trials,...s})=>s)},
    answer:replay.answer,evaluator:replay.trust,
    outputEffects:replay.rechecks.filter(r=>r.projection).map(r=>({id:r.id,spanId:r.projection.writerId,
      assemblyId:r.projection.assemblyId,status:r.projection.check.status,fixed:r.projection.check.fixed,
      sameText:r.projection.sameText,semantic:r.projection.sameText?r.status:null,admission:'diagnostic_only'}))};
  // The stored gate tuples remain the producer's original claims. Project
  // late evidence only into the detail response, never into triage inputs.
  row.report.evaluation=requestEvaluation(db,t,{stability:diagnosis.stability,report:row.report});
  row.report.producerGate=row.report.gate;
  row.report.gate=row.report.evaluation.gates.map(g=>[g.layer,g.status]);
  const reviewable=!!row.queueId&&['pending','second_review'].includes(row.state)&&!db.prepare(`SELECT 1
    FROM review_decisions WHERE queue_id=? AND status='confirmed' AND (reviewer_id=? OR updated_ms>?)`)
    .get(row.queueId,user.id,Date.now()-5000);
  const evidence=decode(db.prepare(`SELECT d.failure_id,json_extract(d.data_json,'$.fields.note') note,
    json_extract(i.expected_json,'$.correctedOutput') correction,i.dataset_id FROM review_decisions d
    LEFT JOIN dataset_items i ON i.id=? WHERE d.queue_id=? AND d.status='confirmed' AND d.role='primary'`)
    .get(row.regressionId,row.queueId));
  const results=readRuns(db,id);
  const reply=db.prepare('SELECT output_json FROM traces WHERE trace_id=?');
  const attempts=results.map(r=>({...r,
    reply:message(decode(reply.get(r.candidateId))?.output)}));
  const parents=db.prepare(`SELECT source_id FROM badcase_runs r JOIN badcase_index a ON a.trace_id=r.source_id
    WHERE candidate_id=? AND r.status='failed' AND a.regression_id IS NOT NULL`).all(id).map(v=>v.source_id);
  return {...row,diagnosis,urgent:row.priority>=defaults.triage.priority.urgent,repeat:row.trial==null?null:plannedRepeat(row.repeat??undefined),messages:history.messages,output:receipt?.status==='sent'?message(receipt):message(t.output),
    reviewable,attempts,parents,
    evidence:['pending','second_review'].includes(row.state)?null:evidence};
}

// A dispute never becomes a tie-break vote or overwrites prior decisions.
// A new pair must independently review the same immutable conversation.
function reopenReview({db,user,platform},id,prior) {
  const row=db.prepare(`SELECT b.priority,q.material_json FROM badcase_index b JOIN review_queue q ON b.queue_id=q.id
    WHERE b.trace_id=? AND q.id=? AND b.state IN ('disputed','inconclusive') AND b.regression_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM review_decisions WHERE queue_id=q.id AND updated_ms>?)`)
    .get(id,typeof prior==='string'?prior:'',Date.now()-5000);
  if(!row)reject(409,'REVIEW_CLOSED');
  const next=randomUUID();
  db.prepare(`INSERT INTO review_queue(id,trace_id,priority,material_json,created_by,created_ms)
    VALUES(?,?,?,?,?,?)`).run(next,id,row.priority,row.material_json,user.id,Date.now());
  db.prepare('UPDATE badcase_index SET queue_id=? WHERE trace_id=?').run(next,id);
  reviewChanged(db,next);
  platform.audit(user.id,'badcase_review_reopened',{traceId:id,previous:prior,next});
  return {id:next};
}

export async function badcaseRoute(context) {
  const {db,url,user,route}=context;
  const qualify=/^POST \/api\/v1\/badcases\/([\w.:@-]+)\/qualify$/.exec(route);
  if(qualify){
    const {candidateId}=await context.read()??{};
    return transaction(db,()=>{
      const run=readRuns(db,qualify[1]).find(a=>a.candidateId===candidateId&&a.reason==='business_review');
      if(!run)reject(409,'REVIEW_CLOSED');
      const id=queueCase(db,candidateId,defaults.triage.priority.failure);
      if(!id)reject(409,'REVIEW_UNAVAILABLE');
      db.prepare("UPDATE badcase_index SET tier='anomaly',queue_id=? WHERE trace_id=?").run(id,candidateId);
      reviewChanged(db,id);
      context.platform.audit(user.id,'regression_review_requested',{source:qualify[1],candidateId,id});
      return {id};
    });
  }
  const restart=/^POST \/api\/v1\/badcases\/([\w.:@-]+)\/review$/.exec(route);
  if(restart){
    const body=await context.read();
    return transaction(db,()=>reopenReview(context,restart[1],body?.queueId));
  }
  const match=/^GET \/api\/v1\/badcases(?:\/([\w.:@-]+))?$/.exec(route);
  if(!match)reject(404,'ROUTE_NOT_FOUND');
  return transaction(db,()=>{
    syncRecurrences(db);
    return match[1]?detail(db,match[1],user):list(db,url.searchParams);
  });
}
