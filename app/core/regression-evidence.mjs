import { hash, json } from './contracts.mjs';

// Fingerprint the actual test fixture, not the candidate's answer. This keeps
// earlier assistant turns, callbacks and attachments in scope without copying
// them into the comparison table.
export function comparisonProof(trace, history, analysis) {
  const request=trace.metadata.requestTrace, ev=request.evaluation;
  const steps=trace.spans.filter(s=>s.parentSpanId).sort((a,b)=>a.attributes.sequence-b.attributes.sequence);
  const writer=steps.findLast(s=>s.attributes.stage==='generate');
  const receipt=writer ? writer.attributes.receipt : request.executionReceipt;
  const stages=steps.filter(s=>s.attributes.stage==='assessment');
  const rubric=stages.map(s=>[s.attributes.version,(Array.isArray(s.output?.checks)?s.output.checks:[]).filter(Boolean).map(c=>
    [c.id,c.dimension,c.category,c.label,c.rule?.kind,c.rule?.value])]);
  const gates=Array.isArray(trace.metadata.gates)?trace.metadata.gates:[];
  const l3=gates.filter(g=>g?.layer==='L3').map(g=>g.status);
  const context=json([history.fixture??history.messages,ev?.fixtureDigest,request.total]);
  const valid=typeof receipt==='string'&&receipt.trim()&&!receipt.includes('[REDACTED]')&&
    !writer?.truncated&&writer?.status!=='ERROR';
  return {
    context:context.includes('[REDACTED]')?null:hash(context),
    rubric:hash(json([rubric,ev?.rubricDigest])),
    receipt:valid?hash(receipt.trim()):null, generated:!!writer,
    judgeValid:analysis.ratings.every(v=>v.scored&&v.quoted),
    stability:l3.length===0?null:l3.length===1&&['passed','pass'].includes(l3[0])
  };
}

export function completeSession(db,traceId) {
  const row=db.prepare(`SELECT count(*) n,json_extract(t.metadata_json,'$.requestTrace.total') total
    FROM trace_requests r JOIN traces t USING(trace_id) JOIN trace_requests s
    ON s.owner_id=r.owner_id AND s.source=r.source AND s.session_id=r.session_id WHERE r.trace_id=?`).get(traceId);
  return row.n>0 && (row.total==null || row.n===row.total);
}

export function compareProof(source,candidate,reply) {
  const a=source.report.proof,b=candidate.report.proof;
  if(!a||!b||!a.context||a.context!==b.context)return 'context_changed';
  if(a.rubric!==b.rubric)return 'rubric_changed';
  if(!b.judgeValid)return 'judge_evidence';
  if(b.stability===false)return 'stability';
  if(!b.receipt&&(candidate.trial!=null||b.generated))return 'missing_receipt';
  if(b.receipt&&b.receipt===a.receipt)return 'duplicate_receipt';
  // A lexical assertion is a necessary constraint, not a semantic oracle.
  // A paraphrase may be qualified by a separate, independent human decision.
  if(source.verdict==='fail' && reply.trim()!==source.correction?.trim() &&
      !(candidate.reviewStatus==='confirmed'&&candidate.verdict==='pass'))return 'business_review';
  return null;
}

const semantic=v=>/^v?\d+\.\d+\.\d+$/.test(v);
export function compareVersions(a,b) {
  return semantic(a)&&semantic(b)?a.replace(/^v/,'').localeCompare(b.replace(/^v/,''),'en',{numeric:true}):null;
}

export function orderAttempts(rows) {
  const ordered=rows.every(r=>semantic(r.version));
  if(ordered)rows.sort((a,b)=>compareVersions(b.version,a.version));
  const first=rows[0];
  const ambiguous=rows.some(r=>r.revision!==first.revision&&(!ordered||compareVersions(first.version,r.version)===0));
  const receipts=new Set(),duplicates=new Set();
  for(const r of rows)if(r.receipt) {
    if(receipts.has(r.receipt))duplicates.add(r.receipt);
    receipts.add(r.receipt);
  }
  for(const r of rows) {
    r.latest=r.revision===first.revision&&r.version===first.version;
    if(r.status==='passed'&&(duplicates.has(r.receipt)||ambiguous&&r.latest)){
      r.status='unknown';
      r.reason=duplicates.has(r.receipt)?'duplicate_receipt':'ambiguous_version';
    }
    delete r.receipt;
  }
  return rows;
}
