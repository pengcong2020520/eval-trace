import { independentReview } from './review-material.mjs';
import { replayInput } from './replay-input.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { validateDataset } from '../eval/dataset.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { paretoFrontier } from '../eval/metrics.mjs';
import { hasWalkthrough } from '../eval/walkthrough.mjs';
import { compareCases, runMetrics, summarizeCases } from '../eval/paired-statistics.mjs';
import { decode, hash, integer, json, paging, reject, requireValue, textField } from './contracts.mjs';
import { experiment, loadTrials, storeExperiment, storeReport } from './experiment-store.mjs';
import { transaction } from './sql.mjs';

const kOf = run => run.config.k ?? run.repeatK;
const publicRun = run => {
  const { createdBy, ...rest } = run;
  if (run.status==='completed'&&run.summary?.samples!=null&&run.summary.validSamples==null&&!run.config.evidenceSha256) {
    // Previous summaries counted trials whose actual inputs cannot be
    // recovered. Preserve the reported size without displaying a valid rate.
    rest.summary={...runMetrics([],kOf(run)),samples:run.summary.samples,cases:run.summary.cases};
  }
  return rest;
};
function completed(db,id) {
  const run = experiment(db,id);
  if (run.status !== 'completed') reject(409,'EXPERIMENT_NOT_COMPLETE');
  return publicRun(run);
}
function comparison(db,params,detail,user) {
  const a=completed(db,params.get('baseline')),b=completed(db,params.get('candidate'));
  if (a.id===b.id) reject(400,'SAME_EXPERIMENT');
  if (detail) {
    const itemKey=textField(params.get('itemKey') ?? params.get('caseId'),160);
    const baseline=loadTrials(db,a.id,itemKey,true),candidate=loadTrials(db,b.id,itemKey,true);
    if (!baseline.length && !candidate.length) reject(404,'ITEM_NOT_FOUND');
    // Imported IDs are claims, not necessarily addressable in this installation.
    // Resolve links only for admins. Read keys cannot use this endpoint to probe runtime traces.
    if (user?.role==='admin') {
      const trials=[...baseline,...candidate];
      const refs=trial=>[...new Set([trial.result?.reportedTraceId??trial.result?.traceId,
        ...(Array.isArray(trial.result?.traceIds)?trial.result.traceIds:[])])]
        .filter(id=>typeof id==='string' && id && id!==trial.traceId);
      const ids=new Set(db.prepare('SELECT trace_id FROM traces WHERE trace_id IN (SELECT value FROM json_each(?))')
        .all(json(trials.flatMap(refs))).map(row=>row.trace_id));
      for (const trial of trials) trial.sourceTraceIds=refs(trial).filter(id=>ids.has(id));
    }
    const {cases:[item]}=compareCases(summarizeCases(baseline,1),summarizeCases(candidate,1));
    return {itemKey,baseline,candidate,paired:item.paired,reasons:item.reasons};
  }
  const left=loadTrials(db,a.id),right=loadTrials(db,b.id);
  const k=integer(params.get('k'),Math.min(kOf(a),kOf(b)),1,Math.min(a.repeatK,b.repeatK));
  const {cases,statistics}=compareCases(summarizeCases(left,k),summarizeCases(right,k));
  const buckets={all:cases.length,highVariance:0,disagreement:0};
  for (const c of cases) {
    buckets[c.bucket]=(buckets[c.bucket] ?? 0)+1;
    if (c.highVariance) buckets.highVariance++;
    if (c.disagreement) buckets.disagreement++;
  }
  const bucket=params.get('bucket') || 'all';
  const filtered=cases.filter(c=>bucket==='all' || c.bucket===bucket ||
    (bucket==='highVariance' && c.highVariance) || (bucket==='disagreement' && c.disagreement));
  const {limit,offset}=paging(params);
  const warnings=[...new Set([
    ...(a.provenance!==b.provenance?['PROVENANCE_MISMATCH']:[]),
    ...(a.datasetSha256!==b.datasetSha256?['DATASET_CHANGED']:[]),
    ...(a.repeatK!==b.repeatK?['REPEAT_COUNT_CHANGED']:[]),
    ...(cases.some(c=>!c.paired)?['UNPAIRED_ITEMS_EXCLUDED']:[]),
    ...cases.flatMap(c=>c.reasons),
  ])];
  const matched=new Set(cases.filter(c=>c.paired).map(c=>c.id));
  const arm=(run,rows)=>({...run,summary:runMetrics(rows,k),pairedSummary:runMetrics(rows.filter(t=>matched.has(t.itemKey)),k)});
  return {baseline:arm(a,left),candidate:arm(b,right),k,
    statistics,buckets,warnings,admission:'diagnostic_only',items:filtered.slice(offset,offset+limit),limit,offset,total:filtered.length};
}

// Calibration and release evidence stays in the gate driver. Uploaded reports
// never become live Pareto evidence, even if they claim a live provider.
function diagnosticFrontiers(db) {
  const groups=new Map();
  const recent=db.prepare("SELECT * FROM experiments WHERE status='completed' ORDER BY created_ms DESC LIMIT 200").all();
  for(const row of recent) {
    const e=decode(row), m=e.summary;
    if (!['replay-fixture','external-agent'].includes(e.provenance) || !e.datasetSha256 ||
      !m?.passed || m.validSamples!==m.samples || !m.currency || ![m.cost,m.p95Ms,m.l1?.rate].every(Number.isFinite)) continue;
    if (!e.config.evidenceSha256) continue;
    const key=json([e.datasetSha256,e.config.evidenceSha256,e.provenance,m.currency,e.repeatK,m.samples]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push({id:e.id,name:e.name,source:e.provenance,accuracy:m.l1.rate,coverage:1,sampleCount:m.samples,
      p95LatencyMs:m.p95Ms,costPerValid:m.cost*m.samples/m.passed,currency:m.currency});
  }
  return [...groups.values()].filter(items=>items.length>1).map(items=>paretoFrontier(items));
}

function prepareDataset(db,versionId,mode,repeat,provider,variant) {
  const version=decode(db.prepare('SELECT * FROM dataset_versions WHERE id=? AND frozen=1').get(versionId));
  if (!version) reject(404,'VERSION_NOT_FOUND');
  requireValue(version.itemCount*repeat<=200,'TRIAL_LIMIT');
  const items=db.prepare('SELECT * FROM dataset_items WHERE version_id=? ORDER BY item_key').all(versionId).map(decode);
  const catalogue=provider.catalogue??provider.catalog;
  const steps=catalogue?.variants?.[variant??catalogue.stable]?.steps??provider.workflow?.steps;
  const cases=items.map((item,i)=>{
    const scenario=replayInput(item.input);
    requireValue(scenario && (!scenario.initialHistory||provider.supportsHistory===true),'INPUT_NOT_REPLAYABLE');
    if (scenario.revision||scenario.revisions?.length)
      requireValue(steps?.some(step=>step.confirm===true),'INPUT_NOT_REPLAYABLE');
    requireValue(Object.keys(item.assertions).length,'ASSERTION_REQUIRED');
    const entry={id:'case-'+i,...scenario,l1Assertions:item.assertions};
    if (mode==='live') {
      const decision=independentReview(db,item);
      if (!decision) reject(409,'HUMAN_REVIEW_REQUIRED');
      entry.source='human-reviewed';
      entry.review={source:'human-review',reviewerId:decision.reviewer_id,reviewedAt:new Date(decision.updated_ms).toISOString()};
    }
    return entry;
  });
  try { validateDataset(cases,{mode:mode==='live'?'live':'fixture'}); }
  catch (error) { reject(400,error.code || 'INVALID_DATASET'); }
  return {version,items,cases};
}

export function createExperiments({db,provider,baseUrl,rollout,jobs,redactor,evaluators}) {
  const mode=provider.mode ?? 'replay';
  const runtime={mode,agentId:provider.agentId ?? provider.catalogue?.agentId ?? 'default-agent',
    variants:provider.availableVariants ?? [],versions:rollout.versions()};
  let active=null,closing=false;
  db.prepare("UPDATE experiments SET status='failed',summary_json=?,updated_ms=? WHERE status='running' AND json_extract(config_json,'$.origin')='server'")
    .run(json({failureCode:'RUNTIME_RESTARTED'}),Date.now());

  function start(body,user) {
    if (closing || active) reject(409,'EXPERIMENT_BUSY');
    const variant=body.variant ?? runtime.variants[0] ?? null;
    requireValue(variant===null || runtime.variants.includes(variant),'INVALID_VARIANT');
    const variantInfo=runtime.versions.find(v=>v.variant===variant);
    const repeat=integer(body.repeat,1,1,20), k=integer(body.k,repeat,1,repeat);
    const versionId=textField(body.versionId);
    const evalMode=mode==='replay'?'fixture':mode==='native'?'live':'pack';
    const {version,items,cases}=prepareDataset(db,versionId,evalMode,repeat,provider,variant);
    const id=randomUUID(), now=Date.now(), controller=new AbortController();
    const name=redactor.text(textField(body.name ?? variant ?? 'L1',120));
    const agentHash=variantInfo?.hash ?? null;
    const agentVersion=variant ?? variantInfo?.version ?? 'default';
    // Dedicated, short-lived session for isolated trial creation and cleanup.
    // The operator may close or log out of the browser while this job runs.
    const sessionToken=randomBytes(32).toString('base64url');
    const sessionHash=hash(sessionToken);
    transaction(db,()=>{
      db.prepare(`INSERT INTO experiments(id,name,version_id,dataset_sha256,agent_id,agent_version,agent_hash,
        provider,provenance,repeat_k,status,config_json,created_by,created_ms,updated_ms)
        VALUES(?,?,?,?,?,?,?,?,'pending',?,'running',?,?,?,?)`)
        .run(id,name,versionId,version.contentSha256,runtime.agentId,agentVersion,agentHash,mode,repeat,
          json({origin:'server',k,admission:'diagnostic_only'}),user.id,now,now);
      db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(sessionHash,user.id,now+35*60_000);
    });
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30*60_000)]);
    const done=runEvaluation({baseUrl:baseUrl(),dataset:cases,mode:evalMode,variant,repeat,k,sessionToken,signal})
      .then(result=>{
        signal.throwIfAborted();
        const results=result.results.map((row,i)=>({...row,id:items[i].itemKey}));
        transaction(db,()=>storeExperiment(db,{...result,provider:mode,results,repeat,k,name,versionId,agentVersion,agentHash,
          agentId:runtime.agentId},{id,userId:user.id,existing:true,trusted:true,redactor}));
      }).catch(error=>{
        const failureCode=signal.aborted?'EVAL_CANCELLED':/^[A-Z_]{1,80}$/.test(error.code)?error.code:'EXPERIMENT_FAILED';
        db.prepare("UPDATE experiments SET status='failed',summary_json=?,updated_ms=? WHERE id=?")
          .run(json({failureCode}),Date.now(),id);
      }).finally(()=>{
        db.prepare('DELETE FROM tokens WHERE digest=?').run(sessionHash);
        active=null;
      });
    active={done,controller};
    return publicRun(experiment(db,id));
  }

  async function handle({url,route,read,user,platform}) {
    const params=url.searchParams;
    if (route==='GET /api/v1/experiments') {
      const {limit,offset}=paging(params);
      const total=db.prepare('SELECT count(*) n FROM experiments').get().n;
      const items=db.prepare('SELECT * FROM experiments ORDER BY created_ms DESC,rowid DESC LIMIT ? OFFSET ?')
        .all(limit,offset).map(r=>publicRun(decode(r)));
      return {items,total,limit,offset,runtime,busy:!!active};
    }
    if (route==='POST /api/v1/experiments') {
      const input=await read();
      if (input.action==='run') {
        if (user.role!=='admin') reject(403,'ADMIN_REQUIRED');
        const result=start(input,user);
        platform.audit(user.id,'experiment_started',{id:result.id});
        return result;
      }
      requireValue(!input.action || input.action==='import','INVALID_ACTION');
      const result=transaction(db,()=>storeReport(db,input,{userId:user.id,redactor}));
      platform.audit(user.id,'experiment_imported',{id:result.id ?? result.groupId});
      return result;
    }
    if (route==='GET /api/v1/experiments/compare') return comparison(db,params,false);
    if (route==='GET /api/v1/experiments/compare/case') return comparison(db,params,true,user);
    if (route==='GET /api/v1/experiments/pareto') {
      return {live:jobs?.list().pareto ?? {available:false},diagnostic:diagnosticFrontiers(db)};
    }
    if (route==='GET /api/v1/experiments/gates') {
      const owner=user.role==='key'?db.prepare("SELECT created_by FROM api_keys WHERE 'key:'||id=?").get(user.id)?.created_by:user.id;
      const gates=jobs?.list(owner??user.id) ?? {runs:[],capabilities:{},pareto:{available:false}};
      // The packaged mutation suite checks the example's document rules.
      // Its results are never evidence about another agent's assertions.
      let meta = null;
      if (gates.capabilities.L1?.scope === 'bundled-example' && hasWalkthrough()) {
        const { runMetaEvaluation } = await import('../eval/meta-eval.mjs');
        const report = await runMetaEvaluation({ reportFile: null });
        meta = {scope:'bundled-example',source:report.source,pass:report.pass,caught:report.mutations.caught,
          escaped:report.mutations.escaped,total:report.mutations.total,baselines:report.baselines.total};
      }
      const calibration=evaluators.state();
      if (calibration.available && !gates.capabilities.L2?.available) {
        const remaining=(gates.capabilities.L2?.reasonCodes ?? []).filter(code=>code!=='HUMAN_CALIBRATION_REQUIRED');
        gates.capabilities.L2={...gates.capabilities.L2,available:false,reasonCodes:remaining.length?remaining:['LIVE_RUNTIME_REQUIRED']};
      }
      const runs=user.role==='key'?gates.runs.map(({details, ...summary})=>summary):gates.runs;
      return {...gates,runs,calibration,meta};
    }
    if (route==='POST /api/v1/experiments/gates') {
      if (!jobs) reject(409,'EVALUATION_DRIVER_NOT_CONFIGURED');
      const {stage}=await read();
      requireValue(['L1','security','L2','L3'].includes(stage),'INVALID_STAGE');
      const run=await jobs.start(stage,user.id);
      platform.audit(user.id,'evaluation_started',{id:run.id,stage});
      return run;
    }
    if (route.startsWith('GET /api/v1/experiments/')) {
      const run=publicRun(experiment(db,url.pathname.split('/')[4]));
      const {limit,offset}=paging(params);
      const trials=loadTrials(db,run.id);
      if (!trials.length) return {...run,items:[],total:0};
      const items=summarizeCases(trials,kOf(run));
      return {...run,summary:runMetrics(trials,kOf(run)),items:items.slice(offset,offset+limit),total:items.length,limit,offset};
    }
    reject(404,'ROUTE_NOT_FOUND');
  }
  return {handle,async close(){ closing=true;active?.controller.abort();await active?.done; }};
}
