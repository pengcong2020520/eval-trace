import { randomInt, randomUUID } from 'node:crypto';
import { getComparisonTriageContext } from '../server/comparisons.mjs';
import { decode, hash, json, parse, reject, requireValue, textField } from './contracts.mjs';

// Whitelist visible text rather than passing a trace object through to a reviewer.
// Never forward metadata, model names, hidden roles, tool I/O, scores, or gold fields.
function text(value) {
  if (typeof value==='string') return value;
  if (Array.isArray(value)) return value.filter(p=>!p?.type || ['text','input_text','output_text'].includes(p.type))
    .map(p=>typeof p==='string'?p:p?.text).filter(v=>typeof v==='string').join('\n');
  return [value?.text,value?.prompt,value?.content,value?.reply,value?.answer].find(v=>typeof v==='string') ?? '';
}
function visible(payload) {
  const list=Array.isArray(payload)?payload:payload?.messages;
  return Array.isArray(list)?list.filter(m=>['user','assistant'].includes(m?.role))
    .map(m=>({role:m.role,content:text(m.content)})).filter(m=>m.content.trim()):[];
}
export function view(input,output) {
  const transcript=visible(output);
  const messages=transcript.some(m=>m.role==='user')?transcript:visible(input);
  let reply=text(output);
  const responseIndex=transcript.findLastIndex(m=>m.role==='assistant');
  // A conversation often ends with a user acknowledgement. Keep that visible
  // to the reviewer, outside the input that was available to the assistant.
  const followup=responseIndex>=0 ? transcript.slice(responseIndex+1) : [];
  if (responseIndex>=0) {
    reply=transcript[responseIndex].content;
    if (messages===transcript) messages.splice(responseIndex);
  }
  if (!messages.some(m=>m.role==='user') && text(input)) messages.unshift({role:'user',content:text(input)});
  if (input?.revision && typeof input.revision==='string' && !transcript.length) messages.push({role:'user',content:input.revision});
  if (messages!==transcript && messages.at(-1)?.role==='assistant' && messages.at(-1).content===reply) messages.pop();
  return {messages,reply,followup,silent:responseIndex<0 && transcript.length>0 && !reply.trim()};
}
function fromTrace(db,traceId,spanId=null) {
  const row=spanId?db.prepare('SELECT * FROM spans WHERE trace_id=? AND span_id=?').get(traceId,spanId):
    db.prepare('SELECT * FROM traces WHERE trace_id=?').get(traceId);
  if (!row) reject(404,'SOURCE_NOT_FOUND');
  const source=decode(row);
  const material=view(source.input,source.output);
  // A failed runtime turn explicitly records an empty string when no answer
  // was delivered. A partially ingested span with omitted output is different.
  if (source.output==='' && (spanId ? !source.parentSpanId && source.kind==='agent' && source.status==='ERROR' &&
    db.prepare("SELECT 1 FROM traces WHERE trace_id=? AND source='runtime' AND status='error'").get(traceId) :
    source.source==='runtime' && source.status==='error')) material.silent=true;
  const trace=spanId?db.prepare('SELECT environment FROM traces WHERE trace_id=?').get(traceId):source;
  return {...material,truncated:!!source.truncated,spanId,environment:trace.environment};
}

// Use the same evidence boundary for live trials and judge calibration. The
// decision carries its original login mode even if the server is reconfigured.
export function independentReview(db,item) {
  const expected=item.expected;
  if (item.status!=='reviewed' || typeof expected?.decisionId!=='string' || typeof expected.humanPass!=='boolean') return null;
  return db.prepare(`SELECT d.reviewer_id,d.updated_ms FROM review_decisions d
    JOIN review_queue q ON q.id=d.queue_id AND q.status='confirmed' AND q.kind='single'
    JOIN review_decisions s ON s.queue_id=q.id AND s.status='confirmed' AND s.role='independent'
    JOIN traces t ON t.trace_id=q.trace_id AND t.provenance IN ('live-model','external-agent')
    WHERE d.id=? AND d.status='confirmed' AND d.role='primary' AND s.reviewer_id<>d.reviewer_id
      AND d.verdict=s.verdict AND s.updated_ms<=? AND t.trace_id=? AND d.verdict=?
      AND json_extract(d.data_json,'$.demo')=0 AND json_extract(s.data_json,'$.demo')=0
      AND coalesce(json_extract(q.material_json,'$.truncated'),0)=0
      AND lower(t.environment)=lower(json_extract(q.material_json,'$.environment'))
      AND lower(t.environment) NOT IN ('simulation','simulated','replay','native-protocol-fixture','protocol-fixture','fixture','demo')`)
    .get(expected.decisionId,Date.now()-5000,item.sourceTraceId,expected.humanPass?'pass':'fail');
}
export function snapshot(left,right=null) {
  if (!left.messages.some(m=>m.role==='user' && m.content.trim()) || (!left.reply.trim() && !left.silent) ||
      (right && !right.reply.trim() && !right.silent))
    reject(422,'REVIEW_EVIDENCE_INCOMPLETE');
  if (right && json(left.messages)!==json(right.messages)) reject(409,'PAIR_INPUT_MISMATCH');
  const swap=right && randomInt(2)===1;
  return {messages:left.messages,outputs:right?(swap?[right.reply,left.reply]:[left.reply,right.reply]):[left.reply],
    followup:right?[]:left.followup,environment:left.environment,
    swap:!!swap,truncated:left.truncated || !!right?.truncated,spanId:left.spanId ?? null,otherSpanId:right?.spanId ?? null};
}

export function enqueue({db,user,platform},body) {
  if (user.role!=='admin') reject(403,'ADMIN_REQUIRED');
  const traceId=textField(body.traceId),other=body.otherTraceId==null?null:textField(body.otherTraceId);
  const spanId=body.spanId==null?null:textField(body.spanId),otherSpan=body.otherSpanId==null?null:textField(body.otherSpanId);
  requireValue(!other || other!==traceId,'PAIR_REQUIRES_DISTINCT_TRACES');
  const a=fromTrace(db,traceId,spanId),b=other?fromTrace(db,other,otherSpan):null;
  const material=snapshot(a,b);
  const exists=db.prepare(`SELECT id FROM review_queue WHERE
    ((trace_id=? AND other_trace_id IS ? AND json_extract(material_json,'$.spanId') IS ? AND json_extract(material_json,'$.otherSpanId') IS ?)
    OR (trace_id=? AND other_trace_id=? AND json_extract(material_json,'$.spanId') IS ? AND json_extract(material_json,'$.otherSpanId') IS ?))
    AND json_type(material_json,'$.repairPair') IS NULL AND status IN ('pending','second_review')`).get(traceId,other,spanId,otherSpan,other,traceId,otherSpan,spanId);
  if (exists) return {id:exists.id,duplicate:true};
  const id=randomUUID();
  db.prepare(`INSERT INTO review_queue(id,trace_id,other_trace_id,kind,material_json,created_by,created_ms)
    VALUES(?,?,?,?,?,?,?)`).run(id,traceId,other,other?'pairwise':'single',json(material),user.id,Date.now());
  platform.audit(user.id,'review_requested',{id,traceId,other});
  return {id};
}

// Runtime anomalies and positive samples start life in triage. Leave any old
// annotations in place and never re-queue trial accounts from offline jobs.
export function syncQueue(db) {
  db.exec(`INSERT OR IGNORE INTO review_queue(id,trace_id,status,priority,created_by,created_ms)
    SELECT 'triage:'||q.id,t.trace_id,'pending',
      CASE WHEN q.source_bucket IN ('weekly_green_audit','stratified_positive_sample') THEN 0 ELSE 1 END,q.owner_id,q.created_ms
    FROM triage q LEFT JOIN traces t ON t.trace_id=q.trace_id AND t.owner_id=q.owner_id
    LEFT JOIN users u ON u.id=q.owner_id
    WHERE q.status='pending' AND (t.trace_id IS NOT NULL OR q.source_bucket='comparison_review')
      AND (u.username IS NULL OR substr(u.username,1,11)<>'eval_trial_')
      AND NOT EXISTS(SELECT 1 FROM review_queue e WHERE e.trace_id=t.trace_id AND e.kind='single')
    ORDER BY q.created_ms;
    UPDATE review_queue SET status='archived' WHERE id LIKE 'triage:%' AND status='pending'
      AND NOT EXISTS (SELECT 1 FROM triage t WHERE t.id=substr(review_queue.id,8) AND t.status='pending');`);
}

export function materialFor(db,row,redactor) {
  if (row.material.messages) return row.material;
  const source=db.prepare('SELECT * FROM triage WHERE id=?').get(row.id.slice(7));
  const compare=getComparisonTriageContext(db,source);
  let material;
  if (compare) material=snapshot(view(compare.prompt || compare.caseTitle,compare.candidateOutput));
  else material=snapshot(fromTrace(db,row.traceId));
  material=redactor.object(material);
  db.prepare('UPDATE review_queue SET material_json=? WHERE id=?').run(json(material),row.id);
  return material;
}

export function loadReview({db,user,redactor},id) {
  const row=decode(db.prepare('SELECT * FROM review_queue WHERE id=?').get(id));
  if (!row) reject(404,'QUEUE_ITEM_NOT_FOUND');
  const previous=decode(db.prepare("SELECT * FROM review_decisions WHERE queue_id=? AND reviewer_id=?").get(id,user.id));
  const primary=decode(db.prepare("SELECT * FROM review_decisions WHERE queue_id=? AND role='primary' AND status='confirmed'").get(id));
  if (!['pending','second_review'].includes(row.status) || previous?.status==='confirmed' || primary?.updatedMs>Date.now()-5000)
    reject(409,'REVIEW_CLOSED');
  const material=materialFor(db,row,redactor);
  const binding=hash(json([id,user.id,material,primary?.id ?? null]));
  const payload={id,kind:row.kind,messages:material.messages,outputs:material.outputs,truncated:material.truncated,
    followup:material.followup ?? [],noReply:material.outputs.map(output=>!output.trim()),
    independent:!!primary,binding,revision:previous?.data.revision ?? 0,
    draft:previous?.data.binding===binding?previous.data.fields:null};
  return {payload,row,previous,primary,material};
}
