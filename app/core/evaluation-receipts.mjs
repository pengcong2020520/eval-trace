import { hash, isObject, json, parse, reject, requireValue } from './contracts.mjs';
import { message } from './badcase-analysis.mjs';
import { assessmentLimit } from './check-dimensions.mjs';
import defaults from '../eval/defaults.json' with { type: 'json' };

// A late evaluation is a separate observation. Never amend sealed spans or
// promote an imported grade to a human decision, calibration or release vote.
export function installReceipts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS evaluation_receipts(
    anchor TEXT NOT NULL REFERENCES trace_requests(trace_id) ON DELETE CASCADE,
    scope TEXT NOT NULL,owner_id TEXT NOT NULL,source TEXT NOT NULL,receipt_id TEXT NOT NULL,
    binding TEXT NOT NULL,grade_json TEXT NOT NULL,created_ms INTEGER NOT NULL,
    PRIMARY KEY(anchor,scope),UNIQUE(owner_id,source,receipt_id))`);
}

export function requestBindings(db,ids) {
  const get=db.prepare('SELECT trace_id AS traceId,evidence_hash AS evidenceHash FROM trace_requests WHERE trace_id=?');
  return ids.map(id=>get.get(id)).filter(Boolean);
}

const limit=defaults.traces.relatedLimit;
const sessionRows=(db,t)=>db.prepare(`SELECT trace_id AS traceId,evidence_hash AS evidenceHash,position
  FROM trace_requests WHERE owner_id=? AND source=? AND session_id=? ORDER BY position LIMIT ?`)
  .all(t.ownerId,t.source,t.sessionId,limit+1);
const fingerprint=rows=>hash(json(rows.map(r=>[r.traceId,r.evidenceHash])));
const clean=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&!v.includes('[REDACTED')&&v.length<=128;
const score=(v,max)=>Number.isFinite(v)&&v>=0&&v<=max;

function gradeOf(input) {
  const {receiptId,evaluator,rubric,dimensions,max}=input;
  requireValue([receiptId,evaluator,rubric].every(clean)&&Number.isFinite(max)&&max>0&&
    Array.isArray(dimensions)&&dimensions.length>0&&dimensions.length<=assessmentLimit,'INVALID_GRADE');
  const seen=new Set();
  const checks=dimensions.map(row=>{
    requireValue(isObject(row)&&clean(row.id)&&!seen.has(row.id),'INVALID_DIMENSION');
    seen.add(row.id);
    if(row.applicable===false) {
      requireValue(row.score==null&&row.threshold==null,'INVALID_DIMENSION');
      return {id:row.id,applicable:false};
    }
    requireValue((row.applicable===undefined||row.applicable===true)&&score(row.score,max)&&
      score(row.threshold,max)&&row.threshold>0,'INVALID_DIMENSION');
    return {id:row.id,score:row.score,threshold:row.threshold,passed:row.score>=row.threshold};
  });
  requireValue(checks.some(c=>c.applicable!==false),'EMPTY_GRADE');
  return {receiptId,evaluator,rubric,max,checks,status:checks.some(c=>c.passed===false)?'failed':'passed'};
}

export function delivered(t) {
  const node=t.spans.filter(s=>s.attributes.stage==='delivery').sort((a,b)=>b.attributes.sequence-a.attributes.sequence)[0];
  const text=message(node?.output);
  const readable=node&&!node.truncated&&node.status!=='ERROR'&&node.output?.status==='sent'&&
    text.trim()&&!text.includes('[REDACTED')&&!t.truncated;
  return {node,text,readable:!!readable,matches:!!readable&&text===message(t.output)};
}

export function recordEvaluation(db,t,input,capture) {
  const {scope,requests,sessionId}=input;
  if(scope==='request'&&t.metadata.requestTrace.evaluation?.planId&&!capture)reject(409,'MANAGED_JUDGE_REQUIRED');
  requireValue(['request','session'].includes(scope)&&Array.isArray(requests)&&requests.length>0&&
    requests.length<=limit&&requests.every(isObject),'INVALID_EVALUATION_RECEIPT');
  const rows=scope==='session'?sessionRows(db,t):requestBindings(db,[t.traceId]);
  const total=t.metadata.requestTrace.total;
  if(t.sessionId!==sessionId||!rows.some(r=>r.traceId===t.traceId)||rows.length!==requests.length||
     scope==='session'&&(total!=null&&rows.length!==total||rows.some((r,i)=>r.position!==i+1))||
     rows.some((r,i)=>requests[i].traceId!==r.traceId||requests[i].evidenceHash!==r.evidenceHash))
    reject(409,'EVALUATION_BINDING_MISMATCH');
  const grade={scope,focusTraceId:t.traceId,turns:rows.length,...gradeOf(input)};
  if(scope==='request') {
    const {node,text,matches}=delivered(t);
    const {quote,model}=input;
    requireValue(clean(model),'JUDGE_MODEL_REQUIRED');
    grade.model=model;
    requireValue(matches&&typeof quote==='string'&&quote.trim()&&quote.length<=1024&&text.includes(quote),
      'UNVERIFIED_JUDGE_QUOTE');
    grade.spanId=node.spanId;
    grade.quote=quote;
    // Only server-executed calls can attach provider provenance. The
    // public receipt import never forwards a client-supplied capture.
    if(capture) {
      grade.capture=capture;
      grade.checks.forEach((c,i)=>{
        const {quote,comment,segment,criterion}=input.dimensions[i];
        requireValue(typeof quote==='string'&&quote.trim()&&text.includes(quote),'UNVERIFIED_JUDGE_QUOTE');
        Object.assign(c,{quote,comment,segment,criterion});
      });
    }
  }
  // A session receipt describes exactly the ordered snapshot ending here.
  // New turns, retention and re-imports cannot silently rebind that grade.
  const anchor=rows.at(-1).traceId,binding=fingerprint(rows);
  const saved=db.prepare('INSERT OR IGNORE INTO evaluation_receipts VALUES(?,?,?,?,?,?,?,?)')
    .run(anchor,scope,t.ownerId,t.source,grade.receiptId,binding,json(grade),Date.now());
  if(!saved.changes) {
    const prior=db.prepare('SELECT * FROM evaluation_receipts WHERE anchor=? AND scope=?').get(anchor,scope);
    if(prior?.binding!==binding||prior.grade_json!==json(grade))reject(409,'EVALUATION_RECEIPT_CONFLICT');
  }
  return {scope,traceId:t.traceId,turns:rows.length,duplicate:!saved.changes};
}

export function readEvaluations(db,t) {
  const [request]=requestBindings(db,[t.traceId]);
  const lookup=db.prepare('SELECT grade_json FROM evaluation_receipts WHERE anchor=? AND scope=? AND binding=?');
  const read=(rows,scope)=>parse(lookup.get(rows.at(-1).traceId,scope,fingerprint(rows))?.grade_json);
  const rows=sessionRows(db,t);
  return {evidenceHash:request.evidenceHash,judge:read([request],'request'),
    session:rows.length&&rows.length<=limit?read(rows,'session'):null};
}
