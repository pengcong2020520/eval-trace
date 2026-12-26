import { independentReview } from './review-material.mjs';
import { randomUUID } from 'node:crypto';
import { calibrateJudge, validateCalibrationArtifact } from '../eval/calibration.mjs';
import { createBinaryJudge, requireJudgeConfig } from '../eval/judge.mjs';
import { liveEvaluationConfig } from '../server/live-evaluation-config.mjs';
import { digest } from '../eval/validation.mjs';
import { decode, isObject, json, parse, reject, requireValue, textField } from './contracts.mjs';
import { transaction } from './sql.mjs';
import {
  changeEvaluator, evaluator, exampleHashes, examplePage, fewShots, history, calibrationDetail, importArtifact, rubricOf, storeCalibration,
} from './calibration-store.mjs';

function selectedRows(db,body,item,demo) {
  const split=body.split ?? 'test';
  requireValue(['dev','test'].includes(split),'INVALID_EVALUATION_SPLIT');
  const versionId=textField(body.versionId);
  const items=db.prepare(`SELECT i.* FROM dataset_items i JOIN dataset_versions v ON v.id=i.version_id
    WHERE v.id=? AND v.frozen=1 AND i.split=? ORDER BY i.item_key LIMIT 101`).all(versionId,split).map(decode);
  requireValue(items.length && items.length<=100,'CALIBRATION_REQUIRES_1_TO_100_ITEMS');
  const reasons=new Set();
  if (split!=='test') reasons.add('DEV_DIAGNOSTIC_ONLY');
  if (demo) reasons.add('DEMO_ACCOUNTS');
  const shots=new Set();
  for (const id of item.config.fewShotIds ?? []) {
    const row=decode(db.prepare('SELECT * FROM dataset_items WHERE id=?').get(id));
    for (const h of exampleHashes(row.input)) shots.add(h);
    if (row.sourceTraceId) shots.add(row.sourceTraceId);
  }
  const labels=items.map(row=>{
    if (shots.has(row.sourceTraceId) || exampleHashes(row.input).some(h=>shots.has(h))) reject(409,'FEW_SHOT_OVERLAP');
    const exp=row.expected;
    requireValue(isObject(exp) && typeof exp.humanPass==='boolean','HUMAN_LABEL_REQUIRED');
    const input=typeof row.input==='string'?row.input:json(row.input);
    const candidateOutput=textField(exp.candidateOutput ?? exp.failedOutput,32000);
    const review=independentReview(db,row);
    if (!review) reasons.add('INDEPENDENT_REVIEW_REQUIRED');
    return {id:row.id,input,candidateOutput,humanPass:exp.humanPass,note:exp.note,
      baselineOutput:textField(exp.baselineOutput ?? exp.correctedOutput ?? candidateOutput,32000),
      ...(review?{review:{source:'human-review',reviewerId:review.reviewer_id,reviewedAt:new Date(review.updated_ms).toISOString()}}:{})};
  });
  return {labels,reasons:[...reasons],versionId};
}

function protectedConfig(env) {
  const keys=['EVAL_JUDGE_URL','EVAL_JUDGE_API_KEY','EVAL_JUDGE_MODEL'];
  const missing=keys.filter(key=>!env[key]);
  if (missing.length) return {missing};
  try { return {config:requireJudgeConfig(liveEvaluationConfig({env}).judge),missing:[]}; }
  catch { return {missing:['JUDGE_CONFIG_INVALID']}; }
}
function allowed(body,names) {
  requireValue(Object.keys(body).every(key=>names.includes(key)),'UNSUPPORTED_EVALUATOR_FIELD');
}
function errorName(error) {
  return /^(JUDGE|CALIBRATION|EVAL|RUBRIC|FEW_SHOTS|STALE_EVALUATOR|TEST_LEAKAGE)[A-Z_]*$/.test(error?.code ?? '')?
    error.code:'CALIBRATION_FAILED';
}

export function createEvaluators({db,env,redactor,demo}) {
  const {config,missing}=protectedConfig(env);
  const tasks=new Map();
  let active=null,closing=false;

  function binding(id) {
    const row=db.prepare(`SELECT * FROM calibrations WHERE id=? AND passed=1 AND source IN ('server','cli')`).get(id);
    if (!row) reject(409,'CALIBRATION_NOT_ELIGIBLE');
    const item=evaluator(db,row.evaluator_id);
    if (item.revision!==row.revision) reject(409,'STALE_EVALUATOR');
    const artifact=parse(row.report_json).artifact;
    const rubric=rubricOf(db,item);
    if (!config || digest(artifact?.rubric ?? null)!==digest(rubric)) reject(409,'JUDGE_BINDING_MISMATCH');
    try { validateCalibrationArtifact(artifact,{...config,rubric,requireLive:true}); }
    catch { reject(409,'JUDGE_BINDING_MISMATCH'); }
    const hashes=fewShots(db,item.config.fewShotIds ?? []).map(shot=>digest(shot.input));
    return {calibration:artifact,rubric,exampleHashes:hashes};
  }
  function publication() {
    const current=db.prepare('SELECT published_id FROM evaluators WHERE published_id IS NOT NULL').get();
    return current?binding(current.published_id):null;
  }
  function state() {
    const current=db.prepare('SELECT id,published_id FROM evaluators WHERE published_id IS NOT NULL').get();
    if (!current) return {available:false,reasonCodes:['HUMAN_CALIBRATION_REQUIRED']};
    try {
      const bound=binding(current.published_id);
      return {available:true,reasonCodes:[],evaluatorId:current.id,id:current.published_id,total:bound.calibration.total};
    } catch (error) { return {available:false,reasonCodes:[errorName(error)]}; }
  }

  async function run(item,selection,rubric,task,signal,userId) {
    const {labels,reasons,versionId}=selection;
    const judge=createBinaryJudge(config);
    let next=0;
    const observations=[],records=[];
    async function worker() {
      while (next<labels.length) {
        signal.throwIfAborted();
        const i=next++, label=labels[i];
        const judgment=await judge.evaluatePair({...label,rubric,signal});
        const {id,input,candidateOutput,humanPass,review,note}=label;
        observations[i]={id,input,candidateOutput,humanPass,note,judgePass:judgment.pass,
          evidenceQuotes:[...new Set(judgment.judgments.flatMap(j=>j.candidate.evidenceQuotes))]};
        records[i]={id,input,candidateOutput,humanPass,judgment,...(review?{review}:{})};
        task.completed++;
      }
    }
    const workers=await Promise.allSettled(Array.from({length:Math.min(2,labels.length)},async()=>{
      try { await worker(); } catch(error) { active?.controller.abort(error); throw error; }
    }));
    const failed=workers.find(w=>w.status==='rejected');
    if (failed) throw signal.reason ?? failed.reason;
    signal.throwIfAborted();
    let artifact=null;
    if (!reasons.length) {
      try { artifact=calibrateJudge(records,{...config,rubric}); }
      catch(error) { reasons.push(errorName(error)); }
    }
    transaction(db,()=>{
      if (digest(rubricOf(db,item))!==digest(rubric)) reject(409,'RUBRIC_CHANGED');
      const report=storeCalibration(db,item,{rows:observations,source:'server',userId,redactor,versionId,reasons,artifact});
      task.calibrationId=report.id;
    });
  }

  function start(item,body,userId) {
    if (!config) reject(409,'JUDGE_NOT_CONFIGURED');
    if (active || closing) reject(409,'CALIBRATION_BUSY');
    const rubric=rubricOf(db,item);
    const selection=selectedRows(db,body,item,demo);
    const task={id:randomUUID(),status:'running',total:selection.labels.length,completed:0};
    tasks.set(item.id,task);
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15*60_000)]);
    const done=run(item,selection,rubric,task,signal,userId).then(()=>{task.status='completed';})
      .catch(error=>{task.status='failed';task.reasonCode=errorName(error);})
      .finally(()=>{active=null;});
    active={controller,done};
    return task;
  }

  async function handle({url,user,read,route,platform}) {
    const [method]=route.split(' ');
    const [id,action,reportId,...extra]=url.pathname.split('/').slice(4);
    if (extra.length) reject(404,'ROUTE_NOT_FOUND');
    if (route==='GET /api/v1/evaluators/examples') return examplePage(db,url.searchParams);
    if (method==='GET' && !id) {
      const items=db.prepare('SELECT * FROM evaluators ORDER BY updated_ms DESC').all().map(decode);
      return {items,configured:!!config,missing,busy:!!active,publication:state(),demo,limit:100,concurrency:2};
    }
    if (method==='GET' && id) {
      if (action==='calibrations' && reportId) return calibrationDetail(db,id,reportId);
      if (action) reject(404,'ROUTE_NOT_FOUND');
      return {...evaluator(db,id),calibrations:history(db,id),task:tasks.get(id) ?? null};
    }
    const data=await read();
    if (method==='POST' && !id && data.artifact) {
      allowed(data,['artifact']);
      return transaction(db,()=>importArtifact(db,data.artifact,{userId:user.id,redactor}));
    }
    if (!action && ((method==='POST' && !id) || method==='PATCH')) {
      allowed(data,['id','name','rubric','fewShotIds','revision']);
      const target=method==='PATCH'?textField(id ?? data.id):null;
      return transaction(db,()=>{
        const result=changeEvaluator(db,redactor.object(data),target);
        platform.audit(user.id,'evaluator_changed',{id:result.id,revision:result.revision});
        return result;
      });
    }
    if (method!=='POST' || !id || reportId) reject(404,'ROUTE_NOT_FOUND');
    const item=evaluator(db,id);
    if (item.revision!==data.revision) reject(409,'STALE_EVALUATOR');
    if (action==='calibrate') {
      allowed(data,['revision','versionId','split','artifact','observations']);
      if (data.artifact) return transaction(db,()=>importArtifact(db,data.artifact,{item,userId:user.id,redactor}));
      if (data.observations) return transaction(db,()=>storeCalibration(db,item,{rows:redactor.object(data.observations),userId:user.id,
        source:'import',redactor,reasons:['UNVERIFIED_IMPORT']}));
      const task=start(item,data,user.id);
      platform.audit(user.id,'calibration_started',{id,jobId:task.id,total:task.total});
      return task;
    }
    if (action==='publish') {
      allowed(data,['revision','calibrationId']);
      const selected=textField(data.calibrationId);
      return transaction(db,()=>{
        const row=calibrationDetail(db,id,selected);
        if (!row.passed || row.revision!==item.revision) reject(409,'CALIBRATION_NOT_ELIGIBLE');
        binding(selected);
        db.exec('UPDATE evaluators SET published_id=NULL WHERE published_id IS NOT NULL');
        db.prepare('UPDATE evaluators SET published_id=?,updated_ms=? WHERE id=?').run(selected,Date.now(),id);
        platform.audit(user.id,'evaluator_published',{id,calibrationId:selected});
        return state();
      });
    }
    reject(404,'ROUTE_NOT_FOUND');
  }
  // Use only the calibrated revision pinned by the server. The second
  // answer is a positive control, its failure invalidates this comparison.
  const reviewing=new Set();
  async function independent({input,candidateOutput,baselineOutput}) {
    const current=state();
    if(!current.available)reject(409,'HUMAN_CALIBRATION_REQUIRED');
    if(closing||reviewing.size>=2)reject(409,'EVALUATOR_BUSY');
    const {rubric,calibration,exampleHashes}=publication();
    if(exampleHashes.includes(digest(input)))reject(409,'TEST_LEAKAGE');
    const controller=new AbortController();
    reviewing.add(controller);
    try {
      const result=await createBinaryJudge(config).evaluatePair({input,candidateOutput,baselineOutput,
        rubric,calibration,admission:'release',signal:controller.signal});
      if(!result.baselinePass)reject(409,'REFERENCE_FAILED');
      if(state().id!==current.id)reject(409,'STALE_EVALUATOR');
      return {id:digest([current.id,baselineOutput]),rubricId:rubric.id,calibrationId:current.id,
        receipts:result.requestIds.map(r=>digest(r)),passed:result.pass,
        quotes:redactor.object([...new Set(result.judgments.flatMap(j=>j.candidate.evidenceQuotes))])};
    } finally { reviewing.delete(controller); }
  }
  return {handle,state,publication,independent,async close(){closing=true;for(const task of reviewing)task.abort();active?.controller.abort();await active?.done;}};
}
