import {hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {replayPanel,transcript} from './panel-replay.mjs';
import {requestComparison,comparisonStatus} from './repair-preference.mjs';
import {observe} from './generation-study.mjs';
import {message} from './badcase-analysis.mjs';
import {scoreText} from './counterfactual.mjs';

export function initRechecks(db){
  db.exec(`CREATE TABLE IF NOT EXISTS semantic_rechecks(
    id TEXT PRIMARY KEY,trace_id TEXT NOT NULL REFERENCES archived_panels ON DELETE CASCADE,
    binding TEXT NOT NULL,target TEXT NOT NULL,receipt TEXT UNIQUE,
    result_json TEXT NOT NULL,actor TEXT NOT NULL,created_ms INTEGER NOT NULL,
    UNIQUE(trace_id,target))`);
}

const exact=(obj,keys)=>isObject(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const valid=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n&&!s.includes('[REDACTED]');
const models=p=>p.evidence.map(r=>r.model).sort();
const statuses=p=>p.rows.filter(d=>d.blocking);
function compare(before,after,repeat){
  const rows=statuses(before).map(d=>({name:d.name,before:d.status,after:after.rows.find(r=>r.name===d.name).status}));
  const ids=fn=>rows.filter(fn).map(r=>r.name);
  const fixed=ids(r=>r.before==='flagged'&&r.after==='agree');
  const regressions=ids(r=>r.before==='agree'&&r.after==='flagged');
  const pending=ids(r=>r.before==='split'||r.after==='split');
  const remaining=ids(r=>r.after==='flagged');
  const status=repeat?(rows.some(r=>r.before!==r.after)?'control_drift':'stable'):
    regressions.length?'regressed':remaining.length?'remaining':after.status==='split'?'disputed':
    pending.length?'baseline_split':fixed.length?'recovered':'clear_pair';
  return {status,fixed,regressions,remaining,pending};
}

// Only replace the final delivered assistant turn. The historical transcript,
// including any later silent user turns, is reconstructed on the server.
function candidate(study,source,local,current){
  const {trace}=study;
  if(exact(source,['repeat'])&&source.repeat===true)return {kind:'repeat'};
  if(exact(source,['studyId'])){
    const r=local.find(r=>r.id===source.studyId);
    if(!r||!['local','generation'].includes(r.kind)||r.before?.text!==current.text||!r.after?.text)
      reject(409,'MISSING_VARIANT');
    return {kind:r.kind,studyId:r.id,text:r.after.text,field:r.field,changedChecks:[...r.fixed,...r.regressions]};
  }
  requireValue(exact(source,['archive'])&&exact(source.archive,['input','text','model','receipt']),'INVALID_VARIANT');
  const {input,text,model,receipt}=source.archive;
  requireValue(valid(model,128)&&valid(receipt,256)&&model===model.trim()&&receipt===receipt.trim(),'INVALID_VARIANT');
  if(input!==trace.report.panel.input)reject(409,'STALE_VARIANT');
  return {kind:'archive',text,model:hash(model.normalize('NFKC').toLowerCase()),receipt:hash(receipt)};
}

function material(trace,source){
  const last=source.dialogue.findLastIndex(([role])=>role==='ai');
  return {...trace,reviewMaterial:{environment:trace.environment,outputs:[source.text],truncated:false,
    messages:source.dialogue.slice(0,last).map(([role,content])=>({role:role==='user'?'user':'assistant',content}))}};
}

export function rechecks(db,study){
  const {trace,binding}=study;
  if(!trace.report.panel)return [];
  const rows=db.prepare('SELECT result_json FROM semantic_rechecks WHERE trace_id=? AND binding=? ORDER BY created_ms,id')
    .all(trace.traceId,binding);
  if(!rows.length)return [];
  let subject;
  try{subject=material(trace,transcript(db,trace));}
  catch(error){
    if(error.code==='INCOMPLETE_TRANSCRIPT')return [];
    throw error;
  }
  return rows.map(row=>{
    const r=JSON.parse(row.result_json);
    if(r.kind!=='repeat')r.preference=comparisonStatus(db,subject,r.text);
    return r;
  });
}

// Project an archived answer into the original assembly, keeping all other
// content fixed. This is a text intervention, not a generation-input experiment.
// Never carry a semantic score across even one changed character.
function projection(study,source,before,text){
  const {assembly,writer,record,delivered}=study.path;
  const raw=message(writer?.output),{prefix='',suffix=''}=assembly?.output?.local??{};
  if(source.kind!=='archive'||record||!assembly||!delivered||!raw.trim()||raw.includes('[REDACTED]')||
    typeof prefix!=='string'||typeof suffix!=='string'||prefix+raw+suffix!==before||
    before.indexOf(raw)!==before.lastIndexOf(raw))return;
  // There is no evidence that the alternate model retained the wrapper.
  // Use the supplied text as a literal substitute, never guess word boundaries.
  const result=prefix+text+suffix;
  if(result.length>16384||result===before)return;
  return {text:result,writerId:writer.spanId,assemblyId:assembly.spanId};
}

function assessRules(study,packet,texts){
  if(packet&&!study.path.writer)reject(409,'UNBOUND_GENERATION');
  const external=observe(study,packet,texts);
  const rows=texts.map((t,i)=>{
    const local=scoreText(t,study.checks.rules);
    if(!external)return local;
    const checks=external[i];
    if(local.some(c=>checks.some(d=>d.id===c.id&&d.passed!==c.passed)))reject(409,'SCORER_DISAGREEMENT');
    return [...local,...checks.filter(c=>!local.some(d=>d.id===c.id))];
  });
  const before=rows[0];
  requireValue(new Set(before.map(c=>c.id)).size===before.length,'AMBIGUOUS_CHECKS');
  if(external&&study.analysis.checks.some(c=>!before.some(d=>d.id===c.id&&d.passed===c.passed)))
    reject(409,'SCORER_DISAGREEMENT');
  const summarize=checks=>{
    const changed=fn=>checks.filter((c,i)=>fn(before[i].passed,c.passed)).map(r=>r.id);
    const fixed=changed((a,b)=>a===false&&b===true),loss=changed((a,b)=>a===true&&b!==true);
    const failed=changed((a,b)=>b===false),unknown=changed((a,b)=>b==null||a==null);
    const missing=study.checks.unverified.filter(id=>!checks.some(c=>c.id===id));
    const status=loss.length?'regressed':failed.length?'remaining':
      !checks.length||unknown.length||missing.length?'unknown':fixed.length?'recovered':'clear_pair';
    return {status,fixed,loss,failed,unknown,missing};
  };
  return {version:packet?.version,baseline:summarize(before),candidate:summarize(rows[1]),
    projected:rows[2]?summarize(rows[2]):undefined};
}

export function semanticRecheck(context,study,body,local){
  const {db,user,platform}=context,{trace,binding}=study;
  const before=trace.report.panel,traceId=trace.traceId;
  if(!before||!trace.trusted)reject(409,'BASELINE_PANEL_REQUIRED');
  const original=transcript(db,trace);
  if(exact(body,['binding','compare'])){
    const r=rechecks(db,study).find(x=>x.id===body.compare);
    if(!r||!r.preference)reject(409,'MISSING_VARIANT');
    const subject=material(trace,original);
    const trial={id:r.id,rows:[{changed:true,variant:r.text}]};
    const queueId=requestComparison(db,{trace:subject,job:{output:{trials:[trial]}}},r.id,user);
    platform.audit(user.id,'semantic_comparison',{traceId,queueId,recheck:r.id});
    return {id:r.id,preference:comparisonStatus(db,subject,r.text)};
  }
  requireValue(exact(body,['binding','source','panel',...(body.observations?['observations']:[])])&&isObject(body.panel),'INVALID_RECHECK');
  const src=candidate(study,body.source,local,original);
  const repeat=src.kind==='repeat',text=repeat?original.text:src.text;
  requireValue(valid(text,16384)&&(repeat||text.trim()!==original.text.trim()),'INVALID_VARIANT');
  const dialogue=structuredClone(original.dialogue);
  dialogue[dialogue.findLastIndex(v=>v[0]==='ai')][1]=text;
  const {rubric,task}=body.panel;
  if(before.input!==hash(json([rubric,{task,dialogue:original.dialogue}])))reject(409,'PANEL_INPUT_MISMATCH');
  const after=replayPanel({text,dialogue},body.panel);
  if(before.policy!==after.policy||json(models(before))!==json(models(after)))reject(409,'PANEL_POLICY_CHANGED');
  const target=hash(text),id=hash(json([traceId,binding,target]));
  const writer=study.path.writer;
  const originalModel=writer?.model&&hash(writer.model.trim().normalize('NFKC').toLowerCase());
  const projected=projection(study,src,original.text,text);
  const rules=assessRules(study,body.observations,[original.text,text,...(projected&&projected.text!==text?[projected.text]:[])]);
  const diff=compare(before,after,repeat);
  const result={...src,id,target,...diff,before,after,rules,ruleLoss:rules.candidate.loss,
    jointRecovery:diff.status==='recovered'&&rules.candidate.status==='recovered',
    projection:projected&&{...projected,sameText:projected.text===text,check:rules.projected??rules.candidate},
    localFailures:rules.candidate.failed,unverified:study.checks.unverified,
    judgeOverlap:models(before).some(m=>m===originalModel||m===src.model),
    admission:'diagnostic_only',externalCalls:0};
  const prior=db.prepare('SELECT result_json FROM semantic_rechecks WHERE trace_id=? AND target=?').get(traceId,target);
  if(prior){
    if(prior.result_json!==json(result))reject(409,'RECHECK_CONFLICT');
    return result;
  }
  if(db.prepare('SELECT count(*) n FROM semantic_rechecks WHERE trace_id=?').get(traceId).n>=20)
    reject(409,'RECHECK_LIMIT');
  for(const receipt of [src.receipt,...after.evidence.map(v=>v.receipt)].filter(Boolean)){
    if(db.prepare('SELECT 1 FROM study_receipts WHERE receipt=?').get(receipt)||
      study.path.steps.some(n=>n.attributes.receipt&&hash(String(n.attributes.receipt).trim())===receipt)||
      !db.prepare('INSERT OR IGNORE INTO archived_votes VALUES(?,?)').run(receipt,traceId).changes)
      reject(409,'REUSED_PANEL_RECEIPT');
  }
  db.prepare('INSERT INTO semantic_rechecks VALUES(?,?,?,?,?,?,?,?)')
    .run(id,traceId,binding,target,src.receipt??null,json(result),user.id,Date.now());
  platform.audit(user.id,'semantic_recheck',{traceId,recheck:id,status:result.status});
  return result;
}
