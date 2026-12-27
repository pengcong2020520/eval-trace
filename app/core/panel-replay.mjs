import {decode,hash,isObject,json,reject,requireValue,textField} from './contracts.mjs';
import {view} from './review-material.mjs';
import {message} from './badcase-analysis.mjs';

export function initPanels(db){
  db.exec(`CREATE TABLE IF NOT EXISTS panel_policies(
    scope TEXT PRIMARY KEY,policy TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archived_panels(
    trace_id TEXT PRIMARY KEY REFERENCES traces ON DELETE CASCADE,
    result_json TEXT NOT NULL,actor TEXT NOT NULL,created_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS archived_votes(
    receipt TEXT PRIMARY KEY,trace_id TEXT NOT NULL REFERENCES archived_panels ON DELETE CASCADE);`);
}

function exact(obj,keys){
  requireValue(isObject(obj)&&keys.length===Object.keys(obj).length&&keys.every(k=>Object.hasOwn(obj,k)),'INVALID_PANEL');
}
function clean(value,max){
  const text=textField(value,max);
  requireValue(text===value&&!text.includes('[REDACTED]'),'INVALID_PANEL');
  return text;
}

// The packet is reconstructed server-side. Include trailing silent user turns,
// but bind each observation to the last actual delivery, never a draft.
export function transcript(db,t){
  const rows=db.prepare(`SELECT r.trace_id,r.trigger,r.position,t.truncated,t.input_json,t.output_json,
    json_extract(t.metadata_json,'$.requestTrace.total') total,
    s.output_json delivered_json,s.status,s.span_id,s.truncated clipped
    FROM trace_requests r JOIN traces t USING(trace_id) LEFT JOIN spans s ON
    s.trace_id=t.trace_id AND json_extract(s.attributes_json,'$.stage')='delivery'
    WHERE r.owner_id=? AND r.source=? AND r.session_id=? ORDER BY r.position LIMIT 101`)
    .all(t.ownerId,t.source,t.sessionId).map(decode);
  const dialogue=[];
  let target;
  const incomplete=()=>reject(409,'INCOMPLETE_TRANSCRIPT');
  if(!rows.length||rows.length>100)incomplete();
  for(const [i,r] of rows.entries()){
    if(r.position!==i+1||(r.total??1)!==rows.length||r.truncated||r.clipped||r.status==='ERROR'||
      !['sent','stopped'].includes(r.delivered?.status))incomplete();
    if(r.trigger==='user'){
      const content=view(r.input,null).messages.findLast(m=>m.role==='user')?.content;
      if(!content?.trim())incomplete();
      dialogue.push(['user',content]);
    }
    if(r.delivered.status==='sent'){
      const text=message(r.delivered);
      if(!text.trim()||text!==message(r.output))incomplete();
      target={traceId:r.traceId,spanId:r.spanId,text};
      dialogue.push(['ai',text]);
    }
  }
  if(!target||target.traceId!==t.traceId||!dialogue.some(([k])=>k==='user')||
    dialogue.some(([,s])=>s.includes('[REDACTED]'))||json(dialogue).length>64000)incomplete();
  return {...target,dialogue};
}

// Imported observations can identify a review candidate, never grant a pass.
// An input digest proves correspondence, not authenticity or calibration.
export function replayPanel(target,body){
  exact(body,['rubric','task','dimensions','maxScore','votes']);
  const {rubric,task,dimensions,maxScore,votes}=body;
  clean(rubric,16000);clean(task,4000);
  requireValue(Number.isSafeInteger(maxScore)&&maxScore>0&&maxScore<=100&&
    Array.isArray(dimensions)&&dimensions.length>0&&dimensions.length<=32&&
    Array.isArray(votes)&&votes.length===2,'INVALID_PANEL');
  const names=new Set();
  for(const d of dimensions){
    exact(d,['name','minimum','blocking']);
    const key=clean(d.name,80).normalize('NFKC').toLowerCase();
    requireValue(!names.has(key)&&typeof d.blocking==='boolean'&&Number.isInteger(d.minimum)&&
      d.minimum>0&&d.minimum<=maxScore,'INVALID_DIMENSION');
    names.add(key);
  }
  requireValue(dimensions.some(d=>d.blocking),'NO_BLOCKING_DIMENSION');
  const input=hash(json([rubric,{task,dialogue:target.dialogue}]));
  const models=new Set(),receipts=new Set();
  const evidence=votes.map(v=>{
    exact(v,['model','receipt','input','quote','scores']);
    const model=clean(v.model,128).normalize('NFKC').toLowerCase(),receipt=hash(clean(v.receipt,256));
    requireValue(!models.has(model)&&!receipts.has(receipt),'DUPLICATE_VOTE');
    models.add(model);receipts.add(receipt);
    requireValue(v.input===input,'PANEL_INPUT_MISMATCH');
    const quote=clean(v.quote,240);
    requireValue(quote.length>=5&&target.text.includes(quote),'PANEL_QUOTE_MISMATCH');
    requireValue(Array.isArray(v.scores)&&v.scores.length===dimensions.length&&
      Array.from(v.scores).every(s=>Number.isInteger(s)&&s>=0&&s<=maxScore),'INVALID_SCORES');
    return {model:hash(model),receipt,quote,scores:v.scores};
  });
  const rows=dimensions.map(({name,minimum,blocking},i)=>{
    const scores=evidence.map(v=>v.scores[i]);
    const failed=scores.filter(s=>s<minimum).length;
    return {name,minimum,blocking,scores,status:['agree','split','flagged'][failed]};
  });
  const critical=rows.filter(r=>r.blocking);
  const status=critical.some(r=>r.status==='flagged')?'flagged':critical.some(r=>r.status==='split')?'split':'clear';
  const policy=hash(json([rubric,task,maxScore,dimensions.map(d=>[d.name,d.minimum,d.blocking])]));
  return {status,input,policy,maxScore,rows,evidence,spanId:target.spanId,admission:'diagnostic_only'};
}

export function savePanel(context,t,body,refresh){
  const {db,user,platform}=context;
  const result=replayPanel(transcript(db,t),body);
  for(const row of result.rows)requireValue(context.redactor.text(row.name)===row.name,'INVALID_DIMENSION');
  const {traceId:id}=t;
  // A fixed rubric cannot silently change the dimensions or thresholds between answers.
  const scope=hash(json([t.ownerId,t.agentId,t.source,t.environment,body.rubric,body.task]));
  db.prepare('INSERT OR IGNORE INTO panel_policies VALUES(?,?)').run(scope,result.policy);
  if(db.prepare('SELECT policy FROM panel_policies WHERE scope=?').get(scope).policy!==result.policy)
    reject(409,'PANEL_POLICY_CHANGED');
  const existing=db.prepare('SELECT result_json FROM archived_panels WHERE trace_id=?').get(id);
  if(existing){
    if(existing.result_json!==json(result))reject(409,'PANEL_ALREADY_BOUND');
    return result;
  }
  db.prepare('INSERT INTO archived_panels VALUES(?,?,?,?)').run(id,json(result),user.id,Date.now());
  for(const v of result.evidence){
    if(db.prepare('SELECT 1 FROM study_receipts WHERE receipt=?').get(v.receipt))reject(409,'REUSED_PANEL_RECEIPT');
    const saved=db.prepare('INSERT OR IGNORE INTO archived_votes VALUES(?,?)').run(v.receipt,id);
    if(!saved.changes)reject(409,'REUSED_PANEL_RECEIPT');
  }
  refresh(id);
  platform.audit(user.id,'archived_panel_checked',{traceId:id,policy:result.policy,status:result.status});
  return result;
}

// Compare against confirmed, independent human decisions only. Keep splits
// and the unreviewed denominator visible. This is not a calibration artifact.
export function panelSummary(db){
  const rows=db.prepare(`SELECT json_extract(a.result_json,'$.policy') policy,
    json_extract(a.result_json,'$.status') signal,
    CASE WHEN q.status='confirmed' AND p.reviewer_id<>s.reviewer_id AND p.verdict=s.verdict
      AND p.updated_ms<=? AND s.updated_ms<=? THEN p.verdict END verdict,count(*) n
    FROM archived_panels a JOIN badcase_index b USING(trace_id)
    LEFT JOIN review_queue q ON q.id=b.queue_id
    LEFT JOIN review_decisions p ON p.queue_id=q.id AND p.role='primary' AND p.status='confirmed'
    LEFT JOIN review_decisions s ON s.queue_id=q.id AND s.role='independent' AND s.status='confirmed'
    GROUP BY 1,2,3 ORDER BY 1,2,3`).all(Date.now()-5000,Date.now()-5000);
  const panels=Map.groupBy(rows,r=>r.policy);
  return [...panels].map(([policy,group])=>{
    const n=(signal,verdict)=>group.reduce((sum,r)=>sum+((!signal||signal===r.signal)&&
      (!verdict||r.verdict===verdict)?r.n:0),0);
    return {policy,total:n(),flagged:n('flagged'),split:n('split'),failed:n(null,'fail'),passed:n(null,'pass'),
      trueAlerts:n('flagged','fail'),falseAlerts:n('flagged','pass')};
  });
}

export function flagPanel(db,id,inspection){
  const row=db.prepare('SELECT result_json FROM archived_panels WHERE trace_id=?').get(id);
  if(!row)return;
  const r=inspection.report,panel=r.panel=JSON.parse(row.result_json);
  if(panel.status==='clear')return;
  const flag=panel.status==='flagged'?'panel_failure':'panel_dispute';
  const findings=panel.rows.filter(v=>v.blocking&&v.status!=='agree');
  const flags=new Set([...r.flags,flag,'unresolved_check']);
  flags.delete('sample');r.sample=null;r.flags=[...flags];
  for(const v of findings)r.causes.push({code:flag,level:'hypothesis',label:v.name,spanId:panel.spanId,refs:[panel.spanId]});
  inspection.group=hash(json([inspection.group,panel.policy,findings.map(v=>v.name)]));
  inspection.tier='anomaly';
}
