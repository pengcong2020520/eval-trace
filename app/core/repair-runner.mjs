import {decode,hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {transaction} from './sql.mjs';
import {sourceForStudy} from './cause-studies.mjs';
import {loadStudy} from './counterfactual.mjs';
import {completeSession} from './regression-evidence.mjs';
import {requestComparison,withComparisons} from './repair-preference.mjs';
import {candidates,comparePatch} from './repair-trials.mjs';

// A synchronous, bounded offline queue. The submission and its receipts commit
// with the triggering review. No model, shell, URL, or production tool can run.
const limit=256;
export const repairEngine='repair-v2';
export function initRepairs(db){
  db.exec(`CREATE TABLE IF NOT EXISTS repair_batches(
    binding TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES badcase_index ON DELETE CASCADE,
    regression_id TEXT,actor TEXT NOT NULL,created_ms INTEGER NOT NULL,output_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS repair_source ON repair_batches(source_id,created_ms);
    CREATE TABLE IF NOT EXISTS repair_members(
      binding TEXT NOT NULL REFERENCES repair_batches ON DELETE CASCADE,
      trace_id TEXT NOT NULL REFERENCES badcase_index ON DELETE CASCADE,
      PRIMARY KEY(binding,trace_id));
    CREATE INDEX IF NOT EXISTS repair_member ON repair_members(trace_id);
    CREATE TRIGGER IF NOT EXISTS repair_forget BEFORE DELETE ON badcase_index BEGIN
      DELETE FROM repair_batches WHERE binding IN (SELECT binding FROM repair_members WHERE trace_id=old.trace_id);
    END;
    CREATE TRIGGER IF NOT EXISTS repair_retract AFTER UPDATE OF regression_id ON badcase_index
      WHEN old.regression_id IS NOT NULL AND old.regression_id IS NOT new.regression_id BEGIN
      DELETE FROM repair_batches WHERE regression_id=old.regression_id;
    END;`);
}

// The scope already includes owner, agent, source, environment, series,
// topic, channel and position. Separate versions, packs and batches as well.
function panel(db,trace){
  const scope=db.prepare('SELECT * FROM triage_scopes WHERE trace_id=?').get(trace.traceId);
  if(!scope)reject(409,'MISSING_SCOPE');
  const rows=db.prepare(`SELECT count(*) OVER() total,s.trace_id,s.example,r.evidence_hash,b.trusted,b.eligible,
    b.active_json,b.regression_id,b.report_json,b.tier,q.status review_status,
    json_extract(i.expected_json,'$.correctedOutput') reference,i.tdd_status,
    (SELECT count(*) FROM trace_requests z WHERE z.owner_id=r.owner_id AND z.source=r.source AND z.session_id=r.session_id) turns
    FROM triage_scopes s JOIN badcase_index b USING(trace_id) JOIN trace_requests r USING(trace_id) JOIN traces t USING(trace_id)
    LEFT JOIN review_queue q ON b.queue_id=q.id LEFT JOIN dataset_items i ON i.id=b.regression_id
    WHERE s.topic=? AND (s.example=? OR ?) AND r.cohort IS ? AND t.agent_version IS ? AND t.agent_hash IS ?
    ORDER BY s.trace_id=? DESC,s.trace_id LIMIT ?`).all(scope.topic,scope.example,
      Number(!!trace.metadata.requestTrace.evaluation?.topic),trace.cohort,trace.agentVersion,trace.agentHash,trace.traceId,limit).map(decode);
  if(rows[0]?.traceId!==trace.traceId)reject(409,'MISSING_SCOPE');
  const binding=hash(json([repairEngine,trace.traceId,rows.map(r=>[r.traceId,r.total,r.evidenceHash,r.active,r.regressionId,
    r.reviewStatus,r.reference,r.tddStatus,r.trusted,r.eligible,r.turns,r.report.independent,r.report.flags])]));
  return {trace,rows,binding};
}

function materialize(db,row,trace){
  const item=trace??sourceForStudy(db,row.traceId);
  return {study:loadStudy(item),example:row.example,complete:completeSession(db,row.traceId),
    reference:row.reference,pendingReview:['disputed','second_review'].includes(row.reviewStatus)};
}
function execute(db,context){
  const {trace,binding,rows}=context;
  const source=materialize(db,rows[0],trace);
  const approved=Boolean(trace.regressionId&&rows[0].tddStatus==='verified_red_green'&&rows[0].reviewStatus==='confirmed');
  const plans=candidates(source.study),total=rows[0].total;
  const batch=[source];
  if(plans.length)for(const row of rows.slice(1))batch.push(materialize(db,row));
  const trials=plans.map(p=>comparePatch(batch,p,binding,total,approved));
  const failure=trace.report.causes[0];
  return {engine:repairEngine,mode:'isolated',externalCalls:0,approved,regressionId:trace.regressionId,
    topic:trace.metadata.requestTrace.evaluation?.topic,version:trace.agentVersion,total,
    source:{traceId:trace.traceId,evidence:trace.evidenceHash,rule:hash(json(trace.active)),
      failed:source.study.analysis.checks.filter(c=>c.passed===false).map(c=>c.id)},
    trials,request:!plans.length?{reason:'no_transform',stage:trace.report.focus,spanId:failure?.spanId,
      check:failure?.checkId}:null};
}
const fetchBatch=(db,binding)=>decode(db.prepare('SELECT * FROM repair_batches WHERE binding=?').get(binding));
function schedule(db,context,actor){
  const {binding,trace,rows}=context;
  if(fetchBatch(db,binding))return;
  const result=execute(db,context);
  db.prepare('INSERT INTO repair_batches VALUES(?,?,?,?,?,?)')
    .run(binding,trace.traceId,trace.regressionId,actor,Date.now(),json(result));
  const insert=db.prepare('INSERT INTO repair_members VALUES(?,?)');
  for(const row of rows)insert.run(binding,row.traceId);
}

export function autoRepair(db,id){
  const active=db.prepare('SELECT 1 FROM badcase_index WHERE trace_id=? AND active_json IS NOT NULL').get(id);
  if(active)schedule(db,panel(db,sourceForStudy(db,id)),'system');
}
export function refreshRepairs(db,id){
  // A later control can invalidate an existing green result. Only rerun
  // armed regressions automatically. Machine previews can be refreshed on demand.
  const armed=db.prepare(`SELECT b.trace_id FROM triage_scopes s JOIN badcase_index b USING(trace_id)
    JOIN traces t USING(trace_id) JOIN trace_requests r USING(trace_id)
    JOIN triage_scopes origin ON origin.topic=s.topic AND origin.trace_id=?
    JOIN traces a ON a.trace_id=origin.trace_id JOIN trace_requests v ON v.trace_id=a.trace_id
    WHERE b.regression_id IS NOT NULL AND b.active_json IS NOT NULL AND t.agent_version IS a.agent_version
    AND t.agent_hash IS a.agent_hash AND r.cohort IS v.cohort AND b.trace_id<>origin.trace_id`).all(id);
  for(const row of armed)autoRepair(db,row.trace_id);
}

export function currentRepair(db,id){
  const trace=sourceForStudy(db,id);
  if(!trace.active)return {trace,available:false};
  const context=panel(db,trace),job=fetchBatch(db,context.binding);
  return {...context,available:true,job:job&&withComparisons(db,trace,job)};
}
function describe(db,id){
  const {available,binding,job,trace}=currentRepair(db,id);
  if(!available){
    const reason=!trace.trusted?'missing_evidence':'no_rule';
    const request=trace.report.business==='failed'&&['pending','investigate'].includes(trace.state)?
      {reason,stage:trace.report.focus,spanId:trace.report.causes[0]?.spanId}:null;
    return {available:false,request};
  }
  const history=db.prepare('SELECT count(*) n FROM repair_batches WHERE source_id=?').get(id).n;
  return {available,binding,history,stale:!job,
    ...(job?{createdMs:job.createdMs,automatic:job.actor==='system',...job.output}:{})};
}

export async function repairRoute(context){
  const {db,user,route,platform}=context;
  const m=/^(GET|POST) \/api\/v1\/repairs\/([\w.:@-]+)$/.exec(route);
  if(!m)reject(404,'ROUTE_NOT_FOUND');
  const id=m[2];
  if(m[1]==='GET')return describe(db,id);
  const body=await context.read();
  const compare=isObject(body)&&typeof body.compare==='string';
  requireValue(isObject(body)&&Object.keys(body).length===(compare?2:1)&&typeof body.binding==='string','INVALID_REPAIR');
  return transaction(db,()=>{
    const current=currentRepair(db,id);
    if(!current.available||current.binding!==body.binding)reject(409,'STALE_REPAIR');
    if(compare){
      const queueId=requestComparison(db,current,body.compare,user);
      platform.audit(user.id,'repair_comparison',{traceId:id,binding:current.binding,trial:body.compare,queueId});
      return describe(db,id);
    }
    schedule(db,current,user.id);
    platform.audit(user.id,'isolated_repair',{traceId:id,binding:current.binding});
    return describe(db,id);
  });
}
