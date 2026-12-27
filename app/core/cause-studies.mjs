import {decode,hash,isObject,json,reject,requireValue} from './contracts.mjs';
import {initRechecks,rechecks,semanticRecheck} from './semantic-recheck.mjs';
import {answerEvidence} from './answer-evidence.mjs';
import {initCalibration,evaluatorTrust,calibrate} from './evaluator-trust.mjs';
import {repetition,reproduction} from './generation-reproduction.mjs';
import {generationStudy} from './generation-study.mjs';
import {transaction} from './sql.mjs';
import {importedStudies,intervene,loadStudy} from './counterfactual.mjs';

export function initStudies(db) {
  initRechecks(db);
  initCalibration(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cause_studies (
    id TEXT PRIMARY KEY,trace_id TEXT NOT NULL REFERENCES badcase_index ON DELETE CASCADE,
    binding TEXT NOT NULL,result_json TEXT NOT NULL,actor TEXT NOT NULL,created_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS current_studies ON cause_studies(trace_id,binding);
    CREATE TABLE IF NOT EXISTS study_receipts(
      receipt TEXT PRIMARY KEY,study_id TEXT NOT NULL REFERENCES cause_studies ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS study_inputs(
      trace_id TEXT PRIMARY KEY REFERENCES badcase_index ON DELETE CASCADE,binding TEXT NOT NULL);`);
}

export function sourceForStudy(db,id) {
  const trace=decode(db.prepare(`SELECT t.*,b.report_json,b.trusted,b.eligible,b.active_json,b.regression_id,b.tier,
    b.queue_id,b.state,r.evidence_hash,r.trial,r.cohort,r.series,r.case_id,r.position FROM traces t
    JOIN trace_requests r USING(trace_id) JOIN badcase_index b USING(trace_id) WHERE t.trace_id=?`).get(id));
  if(!trace)reject(404,'CASE_NOT_FOUND');
  trace.spans=db.prepare('SELECT * FROM spans WHERE trace_id=? ORDER BY rowid').all(id).map(decode);
  return trace;
}
const bindingOf=t=>hash(json(['study-v1',t.traceId,t.evidenceHash,t.trusted,t.report.flags.includes('incomplete'),t.regressionId,t.active,t.report.independent]));
const required=(db,id)=>{
  const trace=sourceForStudy(db,id);
  return {...loadStudy(trace),binding:bindingOf(trace)};
};
const limits={automatic:12,manual:20};
function save(db,study,result,actor) {
  // One physical result per intervention and sealed evidence revision.
  const id=hash(json([study.binding,result.kind,result.spanId,result.field,result.value,
    ...(result.kind==='generation'?[result.mode,result.original]:[]),
    ...(result.kind==='replication'?[result.series,result.slot]:[])]));
  const snapshot=json(result);
  if(['generation','replication'].includes(result.kind)){
    const prior=db.prepare('SELECT result_json FROM cause_studies WHERE id=?').get(id);
    if(prior&&prior.result_json!==snapshot)reject(409,'STUDY_CONFLICT');
  }
  if(Buffer.byteLength(snapshot)>160000)reject(409,'STUDY_TOO_LARGE');
  db.prepare('INSERT OR IGNORE INTO cause_studies VALUES(?,?,?,?,?,?)')
    .run(id,study.trace.traceId,study.binding,snapshot,actor,Date.now());
  return id;
}
export function autoStudy(db,id) {
  const row=db.prepare(`SELECT b.tier,b.regression_id FROM badcase_index b WHERE b.trace_id=?`).get(id);
  if(!row||(!row.regression_id&&row.tier!=='anomaly'))return;
  const s=required(db,id);
  if(db.prepare('SELECT 1 FROM study_inputs WHERE trace_id=? AND binding=?').get(id,s.binding))return;
  const plans=s.analysis.plans.filter(p=>!p.reason);
  const automatic=plans.slice(0,limits.automatic).map(p=>{
    const step={spanId:p.spanId,etag:p.etag,set:{[p.field]:p.suggested}};
    return intervene(s,step);
  });
  for(const result of [...automatic,...importedStudies(s).slice(0,limits.automatic)]){
    if(Buffer.byteLength(json(result))>160000)continue;
    save(db,s,result,'system');
  }
  db.prepare('INSERT OR REPLACE INTO study_inputs VALUES(?,?)').run(id,s.binding);
}
export function studyResults(db,study) {
  // Recheck older imports against the sealed spans instead of trusting cached outcomes.
  const pairs=new Map(importedStudies(study).map(r=>[r.spanId,r]));
  return db.prepare('SELECT * FROM cause_studies WHERE trace_id=? AND binding=? ORDER BY created_ms,id')
    .all(study.trace.traceId,study.binding).map(row=>({id:row.id,createdMs:row.created_ms,automatic:row.actor==='system',
      ...JSON.parse(row.result_json)})).map(r=>{
        if(r.kind!=='paired_generation')return r;
        return {...r,...(pairs.get(r.spanId)??{status:'unverified',reason:'missing_link',baselineMatches:false})};
      });
}

export function studies(db,id) {
  const s=required(db,id),results=studyResults(db,s),ratings=rechecks(db,s);
  return {binding:s.binding,answer:answerEvidence(s),reproduction:reproduction(db,s,results),plans:s.analysis.plans.map(p=>({...p,max:s.path.steps.find(n=>n.spanId===p.spanId)?.input?.items?.length})),
    results:results.filter(r=>r.kind!=='replication'),rechecks:ratings,trust:evaluatorTrust(db,results,ratings)};
}

export async function studiesRoute(context) {
  const {route,db,user,platform}=context;
  const m=/^(GET|POST) \/api\/v1\/studies\/([\w.:@-]+)(\/generation|\/semantic|\/reproduce|\/calibration)?$/.exec(route);
  if(!m)reject(404,'ROUTE_NOT_FOUND');
  const id=m[2];
  if(m[1]==='GET')return studies(db,id);
  const repeat=m[3]==='/reproduce',generation=repeat||m[3]==='/generation';
  const body=await context.read();
  if(m[3]==='/semantic'||m[3]==='/calibration')return transaction(db,()=>{
    const s=required(db,id);
    if(!isObject(body)||s.binding!==body.binding)reject(409,'STALE_EVIDENCE');
    if(json(context.redactor.object(body))!==json(body))reject(400,'REDACTED_EVIDENCE');
    const results=studyResults(db,s);
    if(m[3]==='/calibration')return calibrate(context,s,body,evaluatorTrust(db,results,rechecks(db,s)));
    return semanticRecheck(context,s,body,results);
  });
  requireValue(isObject(body)&&Object.keys(body).length===2&&isObject(body.change),'SINGLE_VARIABLE_REQUIRED');
  return transaction(db,()=>{
    const s=required(db,id);
    if(s.binding!==body.binding)reject(409,'STALE_EVIDENCE');
    const result=repeat?repetition(s,body.change,studyResults(db,s)):generation?generationStudy(s,body.change):intervene(s,body.change);
    if(generation&&json(context.redactor.object(result))!==json(result))reject(400,'REDACTED_EVIDENCE');
    const saved=save(db,s,result,user.id);
    if(generation&&body.change.pair){
      const {control,variant}=body.change.pair.output;
      if(hash(control.receipt.trim())===hash(variant.receipt.trim()))reject(409,'REUSED_GENERATION');
      for(const run of [control,variant]){
        const receipt=hash(run.receipt.trim());
        if(db.prepare('SELECT 1 FROM archived_votes WHERE receipt=?').get(receipt))reject(409,'REUSED_GENERATION');
        db.prepare('INSERT OR IGNORE INTO study_receipts VALUES(?,?)').run(receipt,saved);
        if(db.prepare('SELECT study_id FROM study_receipts WHERE receipt=?').get(receipt).study_id!==saved)
          reject(409,'REUSED_GENERATION');
      }
    }
    if(studyResults(db,s).filter(r=>!r.automatic).length>limits.manual)reject(409,'STUDY_LIMIT');
    platform.audit(user.id,'local_cause_study',{traceId:id,study:saved,status:result.status});
    return {id:saved,...result};
  });
}
