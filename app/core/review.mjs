import { randomUUID } from 'node:crypto';
import { createDataset, saveItem, verifyItem } from './datasets.mjs';
import { activeFailure, taxonomy } from './taxonomy.mjs';
import { decode, isObject, json, paging, reject, requireValue, textField } from './contracts.mjs';
import { transaction } from './sql.mjs';
import { enqueue, loadReview, syncQueue } from './review-material.mjs';
import { reviewedInput } from './replay-input.mjs';
import { reviewUndoMs as undoWindow } from './reviewed-regressions.mjs';

import { syncRecurrences } from './badcases.mjs';
import { reviewChanged } from './badcase-runs.mjs';

function list({db,url,user}) {
  const {limit,offset}=paging(url.searchParams);
  const from=`FROM review_queue q
    LEFT JOIN review_decisions d ON d.queue_id=q.id AND d.reviewer_id=?
    WHERE q.status IN ('pending','second_review') AND coalesce(d.status,'')<>'confirmed'
    AND NOT EXISTS(SELECT 1 FROM review_decisions p WHERE p.queue_id=q.id AND p.status='confirmed' AND p.updated_ms>?)`;
  const args=[user.id,Date.now()-undoWindow];
  const total=db.prepare('SELECT count(*) n '+from).get(...args).n;
  // The selector may show a short excerpt of the same visible user message.
  // Never send a trace preview, a rating, an assistant response or a reason.
  const items=db.prepare(`SELECT q.id,q.kind,d.id IS NOT NULL has_draft,
    (SELECT substr(json_extract(m.value,'$.content'),1,80)
      FROM json_each(q.material_json,'$.messages') m
      WHERE json_extract(m.value,'$.role')='user' ORDER BY m.key DESC LIMIT 1) prompt
    ${from} ORDER BY (q.id=?) DESC,q.priority DESC,q.created_ms,q.id LIMIT ? OFFSET ?`)
    .all(...args,url.searchParams.get('first')||'',limit,offset).map(decode);
  const completed=db.prepare("SELECT count(*) n FROM review_decisions WHERE reviewer_id=? AND status='confirmed'").get(user.id).n;
  const categories=taxonomy(db).items.filter(item=>!item.mergedInto).map(({id,name,description})=>({id,name,description}));
  return {items,limit,offset,total,completed,categories};
}

function checkFields(db,payload,fields,action) {
  requireValue(isObject(fields),'INVALID_REVIEW');
  const final=action==='submit';
  const limits={note:4000,correctedOutput:16000,phrase:2000,failureId:16,check:20,quote:3000};
  for (const [key,value] of Object.entries(fields)) {
    if (key==='verdict') {
      requireValue((!final && value===null) || (payload.kind==='pairwise'?['A','B','tie']:['pass','fail']).includes(value),'INVALID_VERDICT');
    } else requireValue(Object.hasOwn(limits,key) && typeof value==='string' && value.length<=limits[key],'INVALID_REVIEW');
  }
  if (fields.quote && !payload.outputs.some(s=>s.includes(fields.quote))) reject(422,'QUOTE_NOT_FOUND');
  if (action==='draft') return;
  requireValue(!!fields.verdict,'VERDICT_REQUIRED');
  if (final) textField(fields.note,4000);
  if (payload.independent || fields.verdict!=='fail') return;
  if (final) requireValue(activeFailure(db,fields.failureId),'PRIMARY_FAILURE_REQUIRED');
  const key={include:'mustInclude',exclude:'mustExclude',once:'atMostOnce',reference:'expectedReplies'}[fields.check];
  requireValue(typeof key==='string','INVALID_REVIEW_CHECK');
  const correctedOutput=textField(fields.correctedOutput,16000);
  const assertions={[key]:[fields.check==='reference'?correctedOutput:textField(fields.phrase,2000)]};
  const tdd=verifyItem({failedOutput:payload.outputs[0],correctedOutput,assertions});
  if (final && !tdd.passed) reject(422,tdd.reasonCode ?? 'TDD_FAILED');
  return {assertions,tdd};
}

function ensureSet(db,kind) {
  const slug='review-'+kind;
  const found=decode(db.prepare('SELECT * FROM datasets WHERE slug=?').get(slug));
  if (found && found.kind!==kind) reject(409,'REVIEW_DATASET_KIND_MISMATCH');
  return found ?? createDataset(db,{name:kind==='regression'?'Reviewed regressions':'Human labels',slug,kind});
}

function promote(db,row,material,fields,id,verified) {
  const fail=fields.verdict==='fail';
  const input=reviewedInput(material);
  const expected={decisionId:id,humanPass:!fail,candidateOutput:material.outputs[0],
    ...(fail?{failedOutput:material.outputs[0],correctedOutput:fields.correctedOutput.trim()}:{}),note:fields.note};
  const entry={input,expected,itemKey:id,sourceTraceId:row.traceId,sourceSpanId:material.spanId,tags:fail?[fields.failureId]:[]};
  // An explicit no-reply decision is reviewable but cannot supply a verbatim
  // answer quote to a binary judge. Keep it out of the calibration set.
  const calibration=material.outputs[0].trim()?saveItem(db,ensureSet(db,'calibration'),{...entry,split:'dev'},{reviewed:true}):null;
  const regression=fail ? saveItem(db,ensureSet(db,'regression'),{...entry,split:'regression',assertions:verified.assertions},{reviewed:true}) : null;
  return {calibrationId:calibration?.id ?? null,regressionId:regression?.id ?? null,
    ...(regression?{regressionDatasetId:regression.datasetId,agentId:Object.hasOwn(material,'agentId')?material.agentId:db.prepare('SELECT agent_id FROM traces WHERE trace_id=?')
      .get(row.traceId)?.agent_id??null}:{})};
}

function scoreDecision(db,id,row,material,verdict,role,now) {
  if(material.repairPair)return; // An unsent comparison never scores a production trace.
  const score=db.prepare(`INSERT INTO scores(id,target_type,target_id,trace_id,name,value,label,evidence_json,source,created_ms)
    VALUES(?,'trace',?,?,?,?,?,?,'human',?)`);
  if (row.kind==='single') {
    if (row.traceId) score.run(id,row.traceId,row.traceId,'human.'+role,Number(verdict==='pass'),verdict,json({decisionId:id}),now);
  } else {
    const order=material.swap?[row.otherTraceId,row.traceId]:[row.traceId,row.otherTraceId];
    for (const [i,trace] of order.entries()) {
      const value=verdict==='tie'?0.5:Number(verdict===(i===0?'A':'B'));
      score.run(id+':'+i,trace,trace,'preference.'+role,value,value===0.5?'tie':value?'preferred':'other',json({decisionId:id}),now);
    }
  }
}

function decide(context,queueId,body,action) {
  const {db,user,platform}=context;
  const {payload,row,previous,primary,material}=loadReview(context,queueId);
  const {binding,revision,fields}=body;
  if (payload.binding!==binding || payload.revision!==revision) reject(409,'STALE_REVIEW');
  const final=action==='submit';
  const verified=checkFields(db,payload,fields,action);
  if (action==='verify') return {tdd:verified?.tdd ?? null};
  const id=previous?.id ?? randomUUID(), role=primary?'independent':'primary';
  // Switching a draft from fail to pass must not retain a hidden correction
  // or category in confirmed evidence. Independent decisions are blind too.
  const confirmed=final && !verified ? {verdict:fields.verdict,note:fields.note,...(fields.quote?{quote:fields.quote}:{})}:fields;
  const now=Date.now(),data={binding,revision:revision+1,fields:confirmed,demo:context.demo};
  const failureId=fields.verdict==='fail' && !primary && final ? fields.failureId : null;
  // A sealed case contributes no training or regression row until the two
  // independent verdicts agree. Keep the primary decision as the data source.
  if (final && row.kind==='single') {
    const sealed=db.prepare('SELECT 1 FROM badcase_index WHERE queue_id=?').get(queueId);
    if (!sealed && !primary) Object.assign(data,promote(db,row,material,fields,id,verified));
    if (sealed && primary && primary.verdict===fields.verdict &&
        !primary.data.calibrationId && !primary.data.regressionId) {
      const original=primary.data.fields;
      const checked=checkFields(db,{...payload,independent:false},original,'submit');
      const saved=promote(db,row,material,original,primary.id,checked);
      db.prepare('UPDATE review_decisions SET data_json=? WHERE id=?')
        .run(json({...primary.data,...saved,approvedBy:id}),primary.id);
    }
  }
  db.prepare(`INSERT INTO review_decisions(id,queue_id,reviewer_id,role,status,verdict,failure_id,data_json,created_ms,updated_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(queue_id,reviewer_id) DO UPDATE SET role=excluded.role,status=excluded.status,
    verdict=excluded.verdict,failure_id=excluded.failure_id,data_json=excluded.data_json,updated_ms=excluded.updated_ms`)
    .run(id,queueId,user.id,role,final?'confirmed':'draft',fields.verdict ?? null,failureId,json(data),previous?.createdMs ?? now,now);
  if (!final) return {revision:data.revision};
  const status=primary?(primary.verdict===fields.verdict?'confirmed':'disputed'):'second_review';
  db.prepare('UPDATE review_queue SET status=? WHERE id=?').run(status,queueId);
  if (!primary && queueId.startsWith('triage:')) {
    const saved=db.prepare("UPDATE triage SET status='annotated',updated_ms=? WHERE id=? AND status='pending'").run(now,queueId.slice(7));
    if (!saved.changes) reject(409,'STALE_REVIEW');
  }
  if (!primary && row.kind==='single') db.prepare(`INSERT INTO saturation_log(id,reviewer_id,review_mode,verdict,primary_failure,created_ms,decision_id)
    VALUES(?,?,'convergent',?,?,?,?)`).run(randomUUID(),user.id,Number(fields.verdict==='pass'),failureId,now,id);
  scoreDecision(db,id,row,material,fields.verdict,role,now);
  reviewChanged(db,queueId);
  platform.audit(user.id,'review_submitted',{id,queueId,role});
  // Do not leak whether the first reviewer agreed to a second reviewer.
  return {id,saved:true,undoUntil:now+undoWindow,undoMs:undoWindow,tdd:verified?.tdd ?? null,
    ...(user.role==='admin'?{regressionId:data.regressionId,calibrationId:data.calibrationId}:{})};
}

function undo({db,user,platform},queueId,decisionId) {
  const decision=decode(db.prepare("SELECT * FROM review_decisions WHERE id=? AND queue_id=? AND reviewer_id=? AND status='confirmed'")
    .get(textField(decisionId),queueId,user.id));
  if (!decision) reject(404,'DECISION_NOT_FOUND');
  if (decision.updatedMs+undoWindow<=Date.now()) reject(409,'UNDO_EXPIRED');
  const primary=decision.role==='primary';
  const promoted=primary?decision:decode(db.prepare(`SELECT * FROM review_decisions WHERE queue_id=? AND role='primary'
    AND json_extract(data_json,'$.approvedBy')=?`).get(queueId,decisionId));
  if (promoted) {
    for(const id of [promoted.data.calibrationId,promoted.data.regressionId].filter(Boolean)) {
      const item=db.prepare('SELECT * FROM dataset_items WHERE id=? AND version_id IS NULL').get(id);
      if (!item) reject(409,'REVIEW_DEPENDENCY_CHANGED');
      db.prepare('DELETE FROM dataset_items WHERE id=?').run(id);
      db.prepare('UPDATE datasets SET updated_ms=? WHERE id=?').run(Date.now(),item.dataset_id);
    }
    if(!primary) db.prepare(`UPDATE review_decisions SET data_json=json_remove(data_json,
      '$.approvedBy','$.calibrationId','$.regressionId') WHERE id=?`).run(promoted.id);
    if (primary&&queueId.startsWith('triage:')) db.prepare("UPDATE triage SET status='pending',updated_ms=? WHERE id=?").run(Date.now(),queueId.slice(7));
  }
  db.prepare("DELETE FROM scores WHERE source='human' AND id IN (?,?,?)").run(decisionId,decisionId+':0',decisionId+':1');
  db.prepare('DELETE FROM review_decisions WHERE id=?').run(decisionId);
  db.prepare('UPDATE review_queue SET status=? WHERE id=?').run(primary?'pending':'second_review',queueId);
  reviewChanged(db,queueId);
  platform.audit(user.id,'review_undone',{id:decisionId,queueId});
  return {id:queueId,undone:true};
}

function results({db,url}) {
  const {limit,offset}=paging(url.searchParams);
  const filter=" FROM review_decisions d JOIN review_queue q ON q.id=d.queue_id WHERE d.status='confirmed'";
  const total=db.prepare('SELECT count(*) n'+filter).get().n;
  const items=db.prepare(`SELECT d.*,q.trace_id,q.other_trace_id,q.kind,q.status review_status,
    q.material_json,coalesce(f.merged_into,f.id) effective_failure_id,
    r.dataset_id regression_set,c.dataset_id calibration_set FROM review_decisions d
    JOIN review_queue q ON q.id=d.queue_id LEFT JOIN failure_taxonomy f ON f.id=d.failure_id
    LEFT JOIN dataset_items r ON r.id=json_extract(d.data_json,'$.regressionId')
    LEFT JOIN dataset_items c ON c.id=json_extract(d.data_json,'$.calibrationId')
    WHERE d.status='confirmed' ORDER BY d.updated_ms DESC LIMIT ? OFFSET ?`).all(limit,offset).map(decode);
  return {items,total,limit,offset,saturation:taxonomy(db).saturation};
}

export async function reviewRoute(context) {
  const {db,user,read,route,redactor}=context;
  if (!['admin','reviewer'].includes(user.role)) reject(403,'REVIEWER_REQUIRED');
  if (route==='GET /api/v1/review/results' && user.role==='admin') return results(context);
  const match=/^(GET|POST) \/api\/v1\/review\/queue(?:\/([\w:-]+)(?:\/(draft|submit|undo|verify))?)?$/.exec(route);
  if (!match) reject(user.role==='reviewer'?403:404,'REVIEW_ONLY');
  const [,method,id,action]=match;
  const body=method==='POST'?redactor.object(await read()):null;
  return transaction(db,()=>{
    if (!id) {
      syncQueue(db);
      syncRecurrences(db);
      if(!body)return list(context);
      const result=enqueue(context,body);
      if(!body.spanId&&!body.otherTraceId) {
        db.prepare("UPDATE badcase_index SET queue_id=?,tier='anomaly' WHERE trace_id=? AND queue_id IS NULL")
          .run(result.id,body.traceId);
        reviewChanged(db,result.id);
      }
      return result;
    }
    if (method==='GET' && !action) return loadReview(context,id).payload;
    if (method==='POST' && action) return action==='undo'?undo(context,id,body.id):decide(context,id,body,action);
    reject(404,'ROUTE_NOT_FOUND');
  });
}
