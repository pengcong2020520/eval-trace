import {initPanels,savePanel,panelSummary} from './panel-replay.mjs';
import {randomUUID} from 'node:crypto';
import {decode,hash,isObject,json,reject,requireValue,textField} from './contracts.mjs';
import {transaction} from './sql.mjs';
import {syncQueue} from './review-material.mjs';
import {message} from './badcase-analysis.mjs';

export function initChecks(db) {
  initPanels(db);
  db.exec(`CREATE TABLE IF NOT EXISTS triage_scopes(
    trace_id TEXT PRIMARY KEY REFERENCES traces ON DELETE CASCADE,example TEXT NOT NULL,topic TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_scope_example ON triage_scopes(example);
    CREATE INDEX IF NOT EXISTS ix_scope_topic ON triage_scopes(topic);
    CREATE TABLE IF NOT EXISTS triage_rules(
      id TEXT PRIMARY KEY,scope TEXT NOT NULL,scope_key TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL,
      phrase TEXT NOT NULL,created_by TEXT NOT NULL,created_ms INTEGER NOT NULL,enabled INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS ix_current_rule ON triage_rules(scope_key,kind,phrase) WHERE enabled=1;
    CREATE TABLE IF NOT EXISTS triage_checks(
      trace_id TEXT NOT NULL REFERENCES traces ON DELETE CASCADE,rule_id TEXT NOT NULL,
      result_json TEXT NOT NULL,created_ms INTEGER NOT NULL,PRIMARY KEY(trace_id,rule_id));`);
}

// Scope is derived from the sealed request, never from the operator's client.
// A topic rule is constrained to the same channel, source, environment and turn.
function scopes(trace) {
  const request=trace.metadata.requestTrace, ev=request.evaluation;
  const key=[trace.ownerId,trace.source,trace.environment,trace.agentId,ev?.series,ev?.topic,ev?.channel,request.position];
  return {topic:hash(json(key)),example:hash(json([...key,ev?.caseId??trace.input]))};
}
function delivery(trace) {
  const node=trace.spans.filter(s=>s.attributes.stage==='delivery').sort((a,b)=>b.attributes.sequence-a.attributes.sequence)[0];
  if(!node||node.truncated||node.status==='ERROR'||node.output?.status!=='sent')return;
  const text=message(node.output);
  if(text.trim()&&!text.includes('[REDACTED]')&&text===message(trace.output))return {node,text};
}
const checks=(db,id)=>db.prepare('SELECT result_json FROM triage_checks WHERE trace_id=? ORDER BY created_ms,rule_id')
  .all(id).map(r=>JSON.parse(r.result_json));

export function screen(db,t) {
  const keys=scopes(t);
  db.prepare('INSERT OR IGNORE INTO triage_scopes VALUES(?,?,?)').run(t.traceId,keys.example,keys.topic);
  const receipt=delivery(t);
  if(!receipt||!t.agentId)return [];
  const rules=db.prepare('SELECT * FROM triage_rules WHERE enabled=1 AND scope_key IN (?,?)').all(keys.example,keys.topic);
  for(const r of rules) {
    const passed=receipt.text.includes(r.phrase)===(r.kind==='retain');
    const result={id:r.id,source:'rule',label:r.label,kind:r.kind,phrase:r.phrase,spanId:receipt.node.spanId,passed};
    db.prepare('INSERT OR IGNORE INTO triage_checks VALUES(?,?,?,?)').run(t.traceId,r.id,json(result),Date.now());
  }
  return checks(db,t.traceId);
}

export function applyChecks(inspection,scores,gap) {
  const r=inspection.report;
  r.independent=scores;
  r.producerBusiness=r.business;
  r.coverageGap=gap;
  const failures=scores.filter(s=>!s.passed);
  const flags=new Set(r.flags);
  if(gap)flags.add('missing_assessment');
  if(gap&&scores.some(s=>s.source==='judge'&&s.passed)&&!flags.has('unresolved_check')&&r.business==='unknown')
    r.business='passed';
  if(failures.length) {
    flags.add('independent_failure');flags.add('failure');
    if(['L1','L2'].every(k=>r.gate.some(([name,v])=>name===k&&['pass','passed'].includes(v))))flags.add('escaped');
    r.business='failed';
    for(const f of failures) {
      r.causes.push({checkId:f.id,code:'independent_failure',level:'observed',spanId:f.spanId,
        label:f.label,refs:[f.spanId],expected:f.source==='rule'?{kind:f.kind,value:f.phrase}:undefined});
      if(f.source==='rule') {
        const key=f.kind==='retain'?'mustInclude':'mustExclude';
        inspection.assertions[key]=[...new Set([...(inspection.assertions[key]??[]),f.phrase])];
      }
    }
    inspection.group=hash(json([inspection.group,failures.map(f=>f.id).sort()]));
    inspection.tier='anomaly';
  } else if(gap&&inspection.tier==='clear'&&r.business==='unknown') {
    inspection.tier='coverage';
    r.causes.push({code:'missing_assessment',level:'insufficient',refs:[]});
  }
  if(inspection.tier!=='sample'){flags.delete('sample');r.sample=null;}
  r.flags=[...flags];
}

// Missing checks on intermediate steps are normal. Inspect the last delivered
// answer after the whole session has arrived, even if it ends in a silent turn.
export function coverageTarget(db,id) {
  const row=db.prepare(`SELECT r.owner_id,r.source,r.session_id,
    json_extract(t.metadata_json,'$.requestTrace.total') total,
    json_extract(t.metadata_json,'$.requestTrace.evaluation.eligible') eligible
    FROM trace_requests r JOIN traces t USING(trace_id) WHERE trace_id=?`).get(id);
  if(!row||row.eligible===0)return null;
  const turns=db.prepare(`SELECT r.trace_id,r.trigger,json_extract(result_json,'$.checks') checks,
    json_extract(result_json,'$.impact') impact FROM trace_requests r
    WHERE r.owner_id=? AND r.source=? AND r.session_id=? ORDER BY position`).all(row.owner_id,row.source,row.session_id);
  if(turns.length!==(row.total??1)||turns.some(t=>t.checks>0))return null;
  return turns.findLast(t=>t.trigger==='user'&&t.impact==='sent')?.trace_id;
}

function dashboard(db,evaluators,params) {
  syncQueue(db);
  const totals=db.prepare(`SELECT count(*) requests,
    count(*) FILTER (WHERE json_extract(report_json,'$.coverageGap')) gaps,
    count(*) FILTER (WHERE json_array_length(report_json,'$.independent')>0) checked,
    count(*) FILTER (WHERE EXISTS(SELECT 1 FROM json_each(report_json,'$.independent') s
      WHERE json_extract(s.value,'$.passed')=0)) failed FROM badcase_index`).get();
  const from=` FROM traces t LEFT JOIN trace_requests r USING(trace_id)
    LEFT JOIN review_queue q ON q.trace_id=t.trace_id AND q.kind='single' AND q.status IN ('pending','second_review')
    WHERE r.trace_id IS NULL AND ((t.source='runtime' AND (q.id IS NOT NULL OR t.status='error'))
      OR t.source IN ('http','otlp'))`;
  const offset=Number(params.get('offset')||0);
  requireValue(Number.isSafeInteger(offset)&&offset>=0);
  const external=db.prepare('SELECT DISTINCT t.trace_id,t.source,t.name,t.status,q.id queue_id,t.start_ms'+from+
    ' ORDER BY t.start_ms DESC LIMIT 20 OFFSET ?').all(offset).map(decode);
  const total=db.prepare('SELECT count(DISTINCT t.trace_id) n'+from).get().n;
  const rules=db.prepare('SELECT id,label,kind,scope FROM triage_rules WHERE enabled=1 ORDER BY created_ms DESC').all();
  return {...totals,panels:panelSummary(db),total,external,rules,judge:evaluators.state().available};
}

export async function detectionRoute(context,evaluators,{refresh,material,requestReview}) {
  const {db,user,route,read,redactor,platform,url}=context;
  if(route==='GET /api/v1/detection')return transaction(db,()=>dashboard(db,evaluators,url.searchParams));
  const match=/^POST \/api\/v1\/detection\/([\w.:@-]+)\/(rules|retire|judge|review|panel)$/.exec(route);
  if(!match)reject(404,'ROUTE_NOT_FOUND');
  const [,id,action]=match,body=redactor.object(await read());
  requireValue(isObject(body));
  if(action==='retire')return transaction(db,()=>{
    if(!db.prepare('UPDATE triage_rules SET enabled=0 WHERE id=? AND enabled=1').run(id).changes)reject(404,'RULE_NOT_FOUND');
    platform.audit(user.id,'triage_rule_retired',{id});
    return {id};
  });
  const row=decode(db.prepare(`SELECT t.*,s.topic,s.example FROM triage_scopes s JOIN traces t USING(trace_id)
    WHERE trace_id=?`).get(id));
  if(!row)reject(404,'CASE_NOT_FOUND');
  if(action==='panel')return transaction(db,()=>savePanel(context,row,body,refresh));
  if(action==='review')return transaction(db,()=>requestReview(id));
  if(action==='rules')return transaction(db,()=>{
    const {kind,scope}=body,label=textField(body.label,128),phrase=textField(body.phrase,256);
    requireValue(row.agentId&&['retain','avoid'].includes(kind)&&['topic','example'].includes(scope)&&
      (scope!=='topic'||row.metadata.requestTrace.evaluation?.topic)&&![label,phrase].some(v=>v.includes('[REDACTED]')));
    const key=row[scope],rule=randomUUID();
    if(db.prepare('SELECT 1 FROM triage_rules WHERE enabled=1 AND scope_key=? AND kind=? AND phrase=?').get(key,kind,phrase))
      reject(409,'DUPLICATE_RULE');
    db.prepare('INSERT INTO triage_rules VALUES(?,?,?,?,?,?,?,?,1)').run(rule,scope,key,label,kind,phrase,user.id,Date.now());
    const targets=db.prepare('SELECT trace_id FROM triage_scopes WHERE '+scope+'=? LIMIT 1001').all(key);
    if(targets.length>1000)reject(409,'RULE_SCOPE_TOO_LARGE');
    for(const t of targets)refresh(t.trace_id);
    platform.audit(user.id,'triage_rule_applied',{id,rule,count:targets.length});
    return {rule,count:targets.length};
  });
  const {text,input,spanId}=material(row),baseline=textField(body.reference,8000);
  requireValue(input&&text&&!baseline.includes('[REDACTED]'),'INCOMPLETE_EVIDENCE');
  const result=await evaluators.independent({input,candidateOutput:text,baselineOutput:baseline});
  return transaction(db,()=>{
    if(!db.prepare('SELECT 1 FROM triage_scopes WHERE trace_id=?').get(id))reject(409,'STALE_EVIDENCE');
    const check={...result,spanId,source:'judge',label:result.rubricId};
    const saved=db.prepare('INSERT OR IGNORE INTO triage_checks VALUES(?,?,?,?)').run(id,check.id,json(check),Date.now());
    if(!saved.changes)reject(409,'DUPLICATE_REVIEW');
    refresh(id);platform.audit(user.id,'independent_judgment',{id,check:check.id,passed:check.passed});
    return check;
  });
}

export const deliveredAnswer=delivery;
