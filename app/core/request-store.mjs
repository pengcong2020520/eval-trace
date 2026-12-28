import {observeStability} from './request-observations.mjs';
import {trialStability} from './trial-stability.mjs';
import {bindTrial,installTrialPlans} from './trial-plans.mjs';
import {validateLineage} from '../observability/lineage.mjs';
import { decode, hash, isObject, json, parse, reject, requireValue } from './contracts.mjs';
import { diagnoseRequest } from './trace-diagnosis.mjs';
import { contrastEvidence, generationKey, linkRepeatedInputs } from './trace-contrasts.mjs';
import { completeTrials, plannedRepeat, validRepeat } from '../eval/stability.mjs';
import defaults from '../eval/defaults.json' with { type: 'json' };

const { relatedLimit, investigationLimit } = defaults.traces;
const summaries=contrasts=>contrasts.map(({spanId,outcome,before,after})=>({
  spanId,outcome,before:before?.status,after:after?.status,baselineChecked:true}));

// Secondary index for sealed requests only. Ordinary incremental OTLP batches
// keep their existing upsert semantics. Removing a trace removes its index.
export function installRequests(db) {
  db.exec('CREATE TABLE IF NOT EXISTS trace_requests (' +
    'trace_id TEXT PRIMARY KEY REFERENCES traces(trace_id) ON DELETE CASCADE,' +
    'owner_id TEXT NOT NULL, source TEXT NOT NULL, session_id TEXT NOT NULL, position INTEGER NOT NULL,' +
    'business_task_id TEXT NOT NULL, trigger TEXT NOT NULL, series TEXT, cohort TEXT, case_id TEXT, trial INTEGER,' +
    'identity_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL, result_json TEXT NOT NULL,' +
    'UNIQUE(owner_id,source,session_id,position));' +
    'CREATE INDEX IF NOT EXISTS idx_request_cases ON trace_requests(series,owner_id,source,case_id,trial);' +
    'CREATE INDEX IF NOT EXISTS idx_request_tasks ON trace_requests(owner_id,source,business_task_id)');
  installTrialPlans(db);
}

const id = value => typeof value === 'string' && /^[\w:.@-]{1,160}$/.test(value);
const label = value => typeof value === 'string' && value.trim().length && value.length <= 96;
const positive = value => Number.isSafeInteger(value) && value >= 1 && value <= 10000;
function validate(root, steps) {
  const request = root.metadata.requestTrace, ev = request?.evaluation;
  requireValue(isObject(request) && request.version === 1 && id(root.sessionId) && id(request.businessTaskId) &&
    ['user','system','callback'].includes(request.trigger) && positive(request.position) &&
    (request.total == null || positive(request.total) && request.total >= request.position) &&
    (request.receiptRequired == null || typeof request.receiptRequired === 'boolean'), 'INVALID_REQUEST_METADATA');
  if (ev != null) {
    requireValue(positive(request.total) && isObject(ev) && [ev.series,ev.cohort,ev.caseId].every(id) && positive(ev.trial) &&
      (ev.repeat === undefined || validRepeat(ev.repeat) && ev.trial <= ev.repeat) &&
      label(ev.topic) && (ev.channel == null || label(ev.channel)) && (ev.eligible == null || typeof ev.eligible==='boolean') &&
      (ev.origin == null || ['reconstructed','observed'].includes(ev.origin)), 'INVALID_EVALUATION_IDENTITY');
  }
  requireValue(steps.length > 0 && steps.length <= 256, 'INVALID_REQUEST_SIZE');
  const seen = new Set([root.spanId]);
  for (const [i,s] of steps.entries()) {
    requireValue(seen.has(s.parentSpanId) && !seen.has(s.spanId) && s.attributes.sequence === i+1 &&
      id(s.attributes.stage) && s.metadata.requestTrace == null,'INVALID_REQUEST_TREE');
    seen.add(s.spanId);
  }
  if(request.lineage!=null)requireValue(request.lineage==='strict'&&validateLineage(steps,root.output),'INVALID_LINEAGE');
  return request;
}

function checkLinks(db, root, request, ownerId, source) {
  let predecessor = false;
  requireValue(root.links.length<=32,'INVALID_REQUEST_LINK');
  for (const link of root.links) {
    requireValue(id(link?.traceId) && id(link.spanId) && link.traceId !== root.traceId,'INVALID_REQUEST_LINK');
    const target = db.prepare('SELECT r.session_id, r.business_task_id, r.position FROM trace_requests r ' +
      'JOIN spans s ON s.trace_id=r.trace_id WHERE r.trace_id=? AND s.span_id=? AND r.owner_id=? AND r.source=?')
      .get(link.traceId,link.spanId,ownerId,source);
    requireValue(target && ((request.trigger !== 'callback' && target.session_id === root.sessionId) ||
      target.business_task_id === request.businessTaskId),
      'INVALID_REQUEST_LINK');
    if (target.session_id === root.sessionId && target.position === request.position-1 &&
        link.traceId === root.parentTraceId) predecessor = true;
  }
  requireValue(request.position === 1 || predecessor, 'MISSING_REQUEST_PREDECESSOR');
  requireValue(!root.parentTraceId || root.links.some(l => l.traceId===root.parentTraceId),'INVALID_REQUEST_LINK');
  requireValue(request.trigger !== 'callback' || root.links.length,'CALLBACK_SOURCE_REQUIRED');
}

// Runs inside the same transaction as the span inserts. A duplicate upload is
// idempotent. It can never append a late child or mutate an accepted receipt.
export function prepareRequest(db, batch, {ownerId,source}, count) {
  const root = batch.find(s => !s.parentSpanId);
  const old = db.prepare('SELECT * FROM trace_requests WHERE trace_id=?').get(batch[0].traceId);
  if (!old && !batch.some(s => s.metadata.requestTrace != null)) return null;
  if (old && (old.owner_id !== ownerId || old.source !== source)) reject(409,'TRACE_ID_CONFLICT');
  if (old && !root?.metadata.requestTrace) reject(409,'SEALED_REQUEST');
  requireValue(root?.metadata.requestTrace && count === batch.length && batch.filter(s=>!s.parentSpanId).length === 1,
    'INVALID_REQUEST_TREE');
  const steps = batch.filter(s=>s!==root).sort((a,b)=>a.attributes.sequence-b.attributes.sequence);
  const request = validate(root,steps);
  const evidenceHash = hash(json([root,...steps]));
  if (old) {
    if (old.evidence_hash !== evidenceHash) reject(409,'SEALED_REQUEST');
    return { duplicate:true };
  }
  if (db.prepare('SELECT 1 FROM traces WHERE trace_id=?').get(root.traceId)) reject(409,'TRACE_ID_CONFLICT');
  const ev = request.evaluation;
  const identity = hash(json([root.agentId,root.agentVersion,root.agentHash,ev,request.total]));
  const conflict = db.prepare('SELECT 1 FROM trace_requests WHERE owner_id=? AND source=? AND session_id=? '+
    'AND (position=? OR identity_hash<>?) LIMIT 1').get(ownerId,source,root.sessionId,request.position,identity);
  if (conflict) reject(409,'REQUEST_SESSION_CONFLICT');
  if (ev && db.prepare('SELECT 1 FROM trace_requests WHERE owner_id=? AND source=? AND series=? '+
    'AND cohort=? AND case_id=? AND trial=? AND session_id<>? LIMIT 1')
    .get(ownerId,source,ev.series,ev.cohort,ev.caseId,ev.trial,root.sessionId)) reject(409,'DUPLICATE_EVALUATION_TRIAL');
  checkLinks(db,root,request,ownerId,source);
  const commitTrial=bindTrial(db,ownerId,source,root,steps);
  // Bind every trial in a cohort to the plan recorded on first ingestion.
  // Older uploads need not include a plan. Do not infer one from max(trial).
  const previousPlan = ev && db.prepare("SELECT json_extract(result_json,'$.repeat') repeat, " +
    "json_extract(result_json,'$.declaredRepeat') declared FROM trace_requests " +
    'WHERE owner_id=? AND source=? AND series=? AND cohort=? AND case_id=? LIMIT 1')
    .get(ownerId,source,ev.series,ev.cohort,ev.caseId);
  const repeat = ev ? plannedRepeat(ev.repeat ?? previousPlan?.repeat ?? undefined) : undefined;
  if (previousPlan && (previousPlan.repeat ?? plannedRepeat()) !== repeat) reject(409,'EVALUATION_PLAN_CONFLICT');
  const declaredRepeat = ev && (ev.repeat !== undefined || !!previousPlan?.declared);
  if (declaredRepeat && ev.trial > repeat) reject(409,'EVALUATION_PLAN_CONFLICT');
  const diagnosis = diagnoseRequest([root,...steps]);
  const result = { repeat, declaredRepeat, business:diagnosis.business, impact:diagnosis.impact, execution:diagnosis.execution,
    incomplete:diagnosis.incomplete, checks:diagnosis.checks.length,
    generation:generationKey(steps),
    contrasts:summaries(diagnosis.contrasts),
    findings:diagnosis.findings.map(({code,level,kind,spanId})=>({code,level,kind,spanId})) };
  return { save() {
    db.prepare('INSERT INTO trace_requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(root.traceId,ownerId,source,root.sessionId,request.position,request.businessTaskId,request.trigger,
        ev?.series??null,ev?.cohort??null,ev?.caseId??null,ev?.trial??null,identity,evidenceHash,json(result));
    commitTrial?.();
  }};
}

export function relatedRequests(db, trace) {
  const values = [trace.ownerId,trace.source,trace.sessionId];
  const base = 'SELECT r.trace_id,r.business_task_id,r.trigger,r.position,r.session_id,r.result_json,t.name,t.start_ms,t.elapsed_ms '+
    'FROM trace_requests r JOIN traces t ON t.trace_id=r.trace_id WHERE r.owner_id=? AND r.source=? ';
  const session = db.prepare(base+'AND r.session_id=? ORDER BY r.position LIMIT ?').all(...values,relatedLimit+1);
  const task = db.prepare(base+'AND r.session_id<>? AND r.business_task_id=? ORDER BY t.start_ms LIMIT ?')
    .all(...values,trace.metadata.requestTrace.businessTaskId,relatedLimit+1);
  const reference=row=>{
    const item=decode(row);
    if (item.result) delete item.result.generation;
    return item;
  };
  return { session:session.slice(0,relatedLimit).map(reference), task:task.slice(0,relatedLimit).map(reference),
    limit:relatedLimit, partial:session.length>relatedLimit || task.length>relatedLimit };
}

// Group within a producer namespace. Two API clients using the same case IDs
// must never contribute to each other's denominator, even in an admin view.
function outcome(items) {
  return items.includes('failed') ? 'failed' : items.length && items.every(s=>s==='passed') ? 'passed' : 'unknown';
}
function gate(metadata, layer) {
  const values = Array.isArray(metadata.gates) ? metadata.gates.filter(g => g?.layer===layer) : [];
  if (values.length !== 1) return 'unknown';
  const state = values[0].status;
  return ['pass','passed'].includes(state) ? 'passed' : ['failed','fail','blocked'].includes(state) ? 'failed' : 'unknown';
}

export function investigation(db,user,params) {
  const scoped = user.role !== 'admin';
  const directory = db.prepare(`SELECT r.series,r.owner_id,r.source,count(*) n,max(t.created_ms) latest
    FROM trace_requests r JOIN traces t ON t.trace_id=r.trace_id
    WHERE r.series IS NOT NULL ${scoped ? 'AND r.owner_id=?' : ''}
    GROUP BY r.series,r.owner_id,r.source ORDER BY latest DESC,r.series,r.owner_id,r.source LIMIT 201`)
    .all(...(scoped ? [user.id] : []));
  const datasets = directory.map(r=>({ id:hash(json([r.owner_id,r.source,r.series])).slice(0,32),
    series:r.series, source:r.source, requests:r.n }));
  const index = params.get('dataset') ? datasets.findIndex(d=>d.id===params.get('dataset')) : 0;
  if (index < 0) reject(404,'INVESTIGATION_NOT_FOUND');
  if (!directory.length) return {datasets:[],sessions:[],partial:false};
  const {owner_id,source,series} = directory[index];
  const rows = db.prepare(`SELECT r.trace_id,r.session_id,r.position,r.business_task_id,r.trigger,r.result_json,t.status,
    t.metadata_json,t.input_preview,t.output_preview,t.start_ms,t.elapsed_ms,t.agent_id,t.agent_version,t.agent_hash
    FROM trace_requests r JOIN traces t ON t.trace_id=r.trace_id
    WHERE r.owner_id=? AND r.source=? AND r.series=?
    ORDER BY r.case_id,r.cohort,r.trial,r.position LIMIT ?`).all(owner_id,source,series,investigationLimit+1);
  // A partial sample cannot become the denominator of a comparison.
  if (rows.length > investigationLimit) reject(413,'INVESTIGATION_TOO_LARGE');
  const grouped = new Map(),measurements=new Map();
  const spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid');
  for (const r of rows) {
    const result=parse(r.result_json);
    if(result.contrasts?.some(c=>!c.baselineChecked))
      result.contrasts=summaries(contrastEvidence(spans.all(r.trace_id).map(decode)));
    const m = parse(r.metadata_json);
    const {evaluation:ev,total} = m.requestTrace;
    if (!grouped.has(r.session_id)) grouped.set(r.session_id,{
      ...Object.fromEntries(['caseId','series','cohort','topic','channel','trial','origin'].map(k=>[k,ev[k]])),
      repeat:parse(r.result_json).repeat ?? plannedRepeat(), eligible:ev.eligible!==false, total, sessionId:r.session_id,
      agentId:r.agent_id, agentVersion:r.agent_version, agentHash:r.agent_hash, requests:[],
    });
    const trace = grouped.get(r.session_id);
    let measured;
    if(ev.planId){
      const key=json([ev.planId,ev.caseId,r.position]);
      if(!measurements.has(key))measurements.set(key,trialStability(db,owner_id,m.requestTrace));
      const panel=measurements.get(key);
      const sample=panel.trials.find(a=>a.traceId===r.trace_id);
      measured={l1:sample?.l1??'unknown',l2:sample?.l2??'unknown',trialResult:sample?.result??'unknown',
        l3:observeStability({metadata:m},panel).status};
      trace.planId=ev.planId;
    }
    trace.requests.push({ traceId:r.trace_id, position:r.position, taskId:r.business_task_id, trigger:r.trigger,
      input:r.input_preview, output:r.output_preview, startMs:r.start_ms, elapsedMs:r.elapsed_ms,
      l1:gate(m,'L1'), l2:gate(m,'L2'), ...result,...measured });
  }
  const sessions = [...grouped.values()];
  for (const s of sessions) {
    s.complete = s.total===s.requests.length && s.requests.every((r,i)=>r.position===i+1);
    const checked = s.requests.filter(r => r.checks || r.business === 'failed' || r.incomplete);
    for (const k of ['l1','l2']) s[k] = s.complete ? outcome(s.requests.map(r=>r[k])) : 'unknown';
    s.business = s.complete ? outcome(checked.map(r=>r.business)) : 'unknown';
    s.execution = s.requests.some(r=>r.execution==='error') ? 'error' : s.complete ? 'ok' : 'unknown';
    s.joint = s.planId
      ? s.complete ? outcome(s.requests.map(r=>r.trialResult)) : 'unknown'
      : outcome([s.l1,s.l2]);
    s.focus = (s.requests.find(r=>r.business==='failed') ??
      s.requests.find(r=>r.findings.some(f=>f.kind==='control')) ??
      s.requests.find(r=>r.findings.length) ?? s.requests[0]).traceId;
  }
  // Compute completeness once on the server. Filters in the browser must
  // not be able to turn a mixed revision or a partial panel into a pass.
  const panels = new Map();
  for (const s of sessions) {
    const key=json([s.cohort,s.caseId]);
    if(!panels.has(key))panels.set(key,[]);
    panels.get(key).push(s);
  }
  for(const panel of panels.values()) {
    const repeat=panel[0].repeat;
    const complete=completeTrials(panel,repeat)&&new Set(panel.map(s=>json([
      s.repeat,s.agentId,s.agentVersion,s.agentHash,s.channel,s.topic]))).size===1;
    for(const s of panel)s.panelComplete=complete;
  }
  linkRepeatedInputs(sessions);
  return { datasets, selected:datasets[index].id, sessions, partial:directory.length>200 };
}


// The native worker independently schedules each continuation. Keep the
// existing turn IDs, including historical turns whose final receipt is unknown.
export function runtimeRequests(db,trace) {
  const rows = db.prepare(`SELECT t.trace_id,t.session_id,t.name,t.start_ms,t.elapsed_ms,
    u.task_id AS business_task_id, CASE WHEN u.previous_trace_id IS NULL THEN 'user' ELSE 'system' END AS trigger
    FROM traces t JOIN turns u ON u.trace_id=t.trace_id AND u.owner_id=t.owner_id
    WHERE t.owner_id=? AND t.session_id=? AND t.source='runtime' ORDER BY u.created_ms,u.rowid LIMIT ?`)
    .all(trace.ownerId,trace.sessionId,relatedLimit+1);
  return { session:rows.slice(0,relatedLimit).map((row,i)=>({...decode(row),position:i+1})),task:[],limit:relatedLimit,partial:rows.length>relatedLimit };
}
