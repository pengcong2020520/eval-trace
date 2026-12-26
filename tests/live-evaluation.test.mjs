import { liveEvaluationConfig } from '../app/server/live-evaluation-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createLiveEvaluationRunner, validateLiveReport } from '../app/server/live-evaluation.mjs';
import { createEvaluationJobs } from '../app/server/evaluation-jobs.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { validateDataset } from '../app/eval/dataset.mjs';
import { calibrateJudge, judgeFingerprint } from '../app/eval/calibration.mjs';
import { digest } from '../app/eval/validation.mjs';

// These identities, labels, receipts and HTTP responses are synthetic protocol data.
// No artifact from this test is human gold, a live model result, or release acceptance evidence.
const rubric={id:'synthetic-text-scope',version:'protocol-v1',instruction:'Require an answer in this synthetic protocol response.'};
const judge={baseUrl:'http://synthetic-judge.invalid/v1',apiKey:'synthetic-judge-password',model:'synthetic-judge',modelRevision:'synthetic-revision'};
const appConfig={baseUrl:'http://synthetic-runtime.invalid',adminPassword:'synthetic-admin-password'};
const cases=Array.from({length:2},(_,i)=>({id:`synthetic-case-${i}`,prompt:`Synthetic protocol question ${i}`,source:'human-reviewed',
  review:{source:'human-review',reviewerId:'synthetic-review-metadata-not-human-gold',reviewedAt:'2026-12-01T00:00:00Z'},
  rubricIds:[rubric.id],l1Assertions:{expectedStatus:'completed',mustInclude:['answer']}}));
function syntheticCalibration(){
  const records=Array.from({length:50},(_,i)=>{
    const input=`Synthetic calibration input ${i}`,candidateOutput=`Synthetic calibration output ${i}`,pass=i<25,requestIds=[`synthetic-calibration-${i}-a`,`synthetic-calibration-${i}-b`];
    return{id:`synthetic-gold-${i}`,input,candidateOutput,humanPass:pass,review:cases[0].review,judgment:{source:'live-model',pass,agreement:true,rubricId:rubric.id,
      judgeFingerprint:judgeFingerprint({...judge,rubric}),inputSha256:digest(input),candidateSha256:digest(candidateOutput),requestIds,
      judgments:[{order:'candidate-first',candidate:{pass,evidenceQuotes:[candidateOutput]}},{order:'baseline-first',candidate:{pass,evidenceQuotes:[candidateOutput]}}],
      revisionEvidence:{kind:'response-revision',model:judge.model,modelRevision:judge.modelRevision,responses:requestIds.map(requestId=>({requestId,model:judge.model,modelRevision:judge.modelRevision}))}}};
  });
  return calibrateJudge(records,{...judge,rubric,mode:'live'});
}
function syntheticHttp({multiTurn=false,missingJudgePricing=false,judgeFails=false,fixtureRuntime=false,telemetry=false}={}){
  const sessions=new Map(),calls=[];let judgeCalls=0;
  const fetchImpl=async(url,options={})=>{
    const parsed=new URL(url),route=parsed.pathname,body=options.body?JSON.parse(options.body):{};
    calls.push({route,method:options.method||'GET'});
    let data,status=200;
    if(route==='/health')data={mode:'native',evidenceMode:fixtureRuntime?'protocol-fixture':'live-model',availableVariants:['synthetic-baseline','synthetic-candidate'],capabilities:{isolatedTrials:true}};
    else if(route==='/auth/login')data={token:`synthetic-auth-${randomUUID()}`};
    else if(route==='/admin/eval-trials')data={id:randomUUID(),username:`eval_trial_${randomUUID().replaceAll('-','')}`,password:'synthetic-trial-password'};
    else if(route==='/sessions'){const id=`synthetic-session-${randomUUID()}`;sessions.set(id,{caseId:body.name});data={id};}
    else if(route==='/messages'){const session=sessions.get(body.threadId);session.taskId=body.clientMessageId;session.variant=options.headers['x-eval-agent-variant'];data={accepted:true};}
    else if(route==='/tasks/revise'){
      const session=sessions.get(body.threadId);
      session.round=(session.round||0)+1;
      data={accepted:true};
    }
    else if(route==='/state'){
      const session=sessions.get(parsed.searchParams.get('threadId'));
      data={queue:{jobs:[{id:session.taskId,reviseCount:session.round||0,status:multiTurn && (session.round||0)<2?'waiting':'completed',text:`# ${session.caseId} synthetic answer`,artifacts:[]}]},session:{turns:[{taskId:session.taskId,elapsedMs:10,tools:[],
        usage:{inputTokens:1,outputTokens:1,estimatedCost:.02,currency:'CNY',source:'live-model',priced:true,pricingSource:'configured-model-rates',variant:session.variant,
          ...(telemetry?{cachedInputTokens:0,reasoningTokens:0,generationCount:2,telemetry:{requests:[1,2].map(requestIndex=>({requestIndex,status:'completed',ttftMs:requestIndex*3,elapsedMs:requestIndex*7,
            composition:{instructions:{characters:50,items:1},tools:{characters:80,items:2},input:{'message:user':{characters:100,items:1}}}}))}}:{})}}]}};
    }else if(route==='/v1/chat/completions'){
      judgeCalls++;if(judgeFails){status=502;data={error:'synthetic failure'};}
      else{const prompt=JSON.parse(body.messages[0].content);data={id:`synthetic-judge-receipt-${judgeCalls}`,model:judge.model,system_fingerprint:judge.modelRevision,
        choices:[{message:{content:JSON.stringify({A:{pass:true,evidenceQuotes:[prompt.A]},B:{pass:true,evidenceQuotes:[prompt.B]}})}}],
        ...(missingJudgePricing?{}:{usage:{prompt_tokens:2,completion_tokens:1}})};}
    }else data={accepted:true};
    return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
  };
  return{fetchImpl,calls,get judgeCalls(){return judgeCalls;}};
}
async function configuration(t,http=syntheticHttp(),dataset=cases){
  const dir=await mkdtemp(path.join(os.tmpdir(),'synthetic-live-evaluation-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config={app:appConfig,judge,rubricPath:path.join(dir,'rubric.json'),calibrationPath:path.join(dir,'synthetic-calibration.json'),datasetPath:path.join(dir,'synthetic-dataset.json'),baselinePath:path.join(dir,'synthetic-baseline.json'),
    baselineVariant:'synthetic-baseline',candidateVariant:'synthetic-candidate',timeoutMs:1000,jobTimeoutMs:10000,judgePricing:{currency:'CNY',inputPerMillion:1,cachedInputPerMillion:1,outputPerMillion:1}};
  const report=await runEvaluation({...appConfig,dataset,mode:'live',variant:config.baselineVariant,fetchImpl:http.fetchImpl});
  const baseline={variant:config.baselineVariant,datasetSha256:digest(validateDataset(dataset,{mode:'live'})),report};
  for(const [filename,value]of[[config.rubricPath,rubric],[config.calibrationPath,syntheticCalibration()],[config.datasetPath,dataset],[config.baselinePath,baseline]])await writeFile(filename,JSON.stringify(value));
  http.calls.length=0;
  return{config,dir,http,baseline};
}
test('offline preflight CLI reports missing gold and admits bound protocol artifacts without leaking credentials', async (t) => {
  const fixture = await configuration(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(APP_|EVAL_|AGENT_|CODEX_|MODEL_)/.test(key)));
  const filename = path.join(fixture.dir, 'preflight.json');
  const run = (extra) => spawnSync(process.execPath, ['app/scripts/eval-preflight.mjs', '--report', filename], { env: { ...env, ...extra }, encoding: 'utf8' });
  const missing = run({});
  assert.equal(missing.status, 1);
  const blocked = JSON.parse(missing.stdout);
  assert.equal(blocked.modelApiCalls, 0); assert.equal(blocked.networkCalls, 0);
  assert.deepEqual(blocked.stages.L2.reasonCodes, ['HUMAN_CALIBRATION_REQUIRED']);
  assert.deepEqual(blocked.stages.L3.reasonCodes, ['HUMAN_CALIBRATION_REQUIRED']);
  const { config } = fixture;
  const ready = run({ APP_CALIBRATION_FILE: config.calibrationPath, APP_BASELINE_FILE: config.baselinePath,
    APP_RUBRIC_FILE: config.rubricPath, APP_LIVE_DATASET_FILE: config.datasetPath,
    EVAL_JUDGE_URL: judge.baseUrl, EVAL_JUDGE_API_KEY: judge.apiKey, EVAL_JUDGE_MODEL: judge.model,
    EVAL_JUDGE_MODEL_REVISION: judge.modelRevision, EVAL_APP_URL: appConfig.baseUrl,
    APP_ADMIN_PASSWORD: appConfig.adminPassword,
    EVAL_BASELINE_VARIANT: config.baselineVariant, EVAL_CANDIDATE_VARIANT: config.candidateVariant });
  assert.equal(ready.status, 0, ready.stderr);
  const admitted = JSON.parse(ready.stdout);
  assert.equal(admitted.available, true); assert.equal(admitted.modelApiCalls, 0);
  assert.match(admitted.scope, /Artifact and configuration admission only/);
  assert.equal(admitted.stages.L3.available, true);
  for (const secret of [judge.apiKey, appConfig.adminPassword, config.calibrationPath, cases[0].prompt]) assert.equal(ready.stdout.includes(secret), false);
  assert.deepEqual(JSON.parse(await readFile(filename)), admitted);
});
test('missing artifacts and invalid provenance block jobs before any HTTP/model call',async(t)=>{
  let requests=0;const fetchImpl=async()=>{requests++;assert.fail('preflight must not access the network');};
  const empty=createLiveEvaluationRunner({fetchImpl});
  assert.deepEqual(empty.preflight('L2').reasonCodes,['HUMAN_CALIBRATION_REQUIRED']);
  const dir=await mkdtemp(path.join(os.tmpdir(),'synthetic-preflight-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const jobs=createEvaluationJobs({dataDir:dir,listCases:()=>[],liveRunner:empty});t.after(()=>jobs.close());
  await assert.rejects(jobs.start('L2'),{code:'HUMAN_CALIBRATION_REQUIRED',status:409});assert.equal(jobs.list().runs.length,0);
  const fixture=await configuration(t),calibration=JSON.parse(await readFile(fixture.config.calibrationPath));
  calibration.source='fixture';calibration.eligibleForLive=false;const{artifactSha256,...rest}=calibration;calibration.artifactSha256=digest(rest);
  await writeFile(fixture.config.calibrationPath,JSON.stringify(calibration));
  const invalid=createLiveEvaluationRunner({config:fixture.config,fetchImpl});assert.equal(invalid.preflight('L3').available,false);
  assert.deepEqual(invalid.preflight('L3').reasonCodes,['CALIBRATION_LIVE_EVIDENCE_REQUIRED']);assert.equal(requests,0);
});

test('synthetic HTTP L2/L3 integration reruns both variants and executes two-order judge per trial',async(t)=>{
  const{config,http}=await configuration(t),runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  for(const stage of['L2','L3']){
    http.calls.length=0;const before=http.judgeCalls,capability=runner.preflight(stage);assert.equal(capability.available,true,JSON.stringify(capability));
    const result=await runner.execute(stage,{expectedConfigDigest:capability.configDigest});const repeat=stage==='L3'?3:1;
    assert.equal(result.sampleCount,2*repeat);assert.equal(result.passed,result.sampleCount);assert.equal(result.releaseGate.passed,true,JSON.stringify(result.releaseGate));
    assert.equal(result.judgeApiCalls,4*repeat);assert.equal(http.judgeCalls-before,4*repeat);
    assert.equal(http.calls.filter(c=>c.route==='/messages').length,4*repeat);
    assert.equal(result.modelApiCalls,null);assert.equal(result.nativeModelApiCalls,null);assert.equal(result.pareto.available,true);
    assert.equal(result.pareto.source,'live-model');assert.ok(Array.isArray(result.pareto.candidates));assert.equal(result.pareto.candidates.length,2);
    assert.deepEqual(result.pareto.candidates.map(c=>c.id).sort(),[config.baselineVariant,config.candidateVariant].sort());
    for(const candidate of result.pareto.candidates){assert.equal(typeof candidate.accuracy,'number');assert.equal(typeof candidate.coverage,'number');assert.equal(typeof candidate.p95LatencyMs,'number');assert.equal(typeof candidate.costPerValid,'number');assert.equal(candidate.currency,'CNY');}
    assert.equal('points'in result.pareto,false);
    assert.equal(result.judgments.length,2*repeat);assert.ok(result.totalCost>.04);assert.ok(result.totalEconomicCost>0);
    if(stage==='L3')assert.equal(result.metrics.candidate.passHatK,1);
    assert.equal(JSON.stringify(result).includes(config.judge.apiKey),false);assert.equal(JSON.stringify(result).includes(config.app.adminPassword),false);
  }
});

test('live adapter combines explicit native request receipts with observed judge calls',async(t)=>{
  // Synthetic HTTP receipts verify aggregation only; they are not model samples.
  const http=syntheticHttp({telemetry:true}),{config}=await configuration(t,http),runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  const result=await runner.execute('L2',{expectedConfigDigest:runner.preflight('L2').configDigest});
  assert.equal(result.reports.baseline.nativeModelApiCalls,4);
  assert.equal(result.reports.candidate.nativeModelApiCalls,4);
  assert.equal(result.nativeModelApiCalls,8);
  assert.equal(result.judgeApiCalls,4);
  assert.equal(result.modelApiCalls,12);
  assert.deepEqual(result.nativeModelApiCallsReasonCodes,[]);
  assert.equal(result.latencySummary.ttftMs.p50,3);
  assert.equal(result.latencySummary.ttftMs.p95,6);
  assert.equal(result.tokenEfficiency.cacheHitRate,0);
  assert.equal(result.tokenEfficiency.reasoningShare,0);
  assert.equal(result.tokenEfficiency.firstRequestComposition.instructions.characters,50);
});

test('config changes, reused baseline receipts and protocol runtime fail before new model spending',async(t)=>{
  const{config,http,baseline}=await configuration(t),runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  const capability=runner.preflight('L2');
  await writeFile(config.datasetPath,JSON.stringify(cases.map(c=>({...c,prompt:c.prompt+' altered'}))));
  await assert.rejects(runner.execute('L2',{expectedConfigDigest:capability.configDigest}),{code:'LIVE_BASELINE_BINDING_INVALID'});assert.equal(http.calls.length,0);
  await writeFile(config.datasetPath,JSON.stringify(cases));
  config.minAccuracy=.95;
  await assert.rejects(runner.execute('L2',{expectedConfigDigest:capability.configDigest}),{code:'LIVE_EVALUATION_CONFIG_CHANGED'});assert.equal(http.calls.length,0);
  const copy=structuredClone(baseline.report);copy.results[1].trials[0].taskId=copy.results[0].trials[0].taskId;
  assert.throws(()=>validateLiveReport(copy,validateDataset(cases,{mode:'live'}),config.baselineVariant),{code:'LIVE_BASELINE_RECEIPT_REUSED'});
  const protocol=syntheticHttp({fixtureRuntime:true}),denied=createLiveEvaluationRunner({config,fetchImpl:protocol.fetchImpl});
  await assert.rejects(denied.execute('L2',{expectedConfigDigest:denied.preflight('L2').configDigest}),{code:'EVAL_LIVE_RUNTIME_REQUIRED'});
  assert.equal(protocol.calls.filter(c=>c.route==='/messages'||c.route.endsWith('/chat/completions')).length,0);
});

test('missing judge accounting keeps cost and Pareto unavailable even if synthetic quality passes',async(t)=>{
  const http=syntheticHttp({missingJudgePricing:true}),{config}=await configuration(t,http),runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  const result=await runner.execute('L2',{expectedConfigDigest:runner.preflight('L2').configDigest});
  assert.equal(result.qualityGate.passed,true);assert.equal(result.releaseGate.passed,false);assert.deepEqual(result.releaseGate.reasonCodes,['LIVE_ECONOMIC_COST_UNAVAILABLE']);
  assert.equal(result.totalCost,null);assert.equal(result.totalEconomicCost,null);assert.equal(result.pareto.available,false);
  assert.equal(result.pareto.candidates,undefined);assert.deepEqual(result.pareto.reasonCodes,['LIVE_ECONOMIC_COST_UNAVAILABLE']);
});

test('release cases cannot reuse calibration-targeted inputs',async(t)=>{
  const{config,http}=await configuration(t),runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  await writeFile(config.datasetPath,JSON.stringify(cases.map(c=>({...c,targetDataset:'calibration'}))));
  assert.deepEqual(runner.preflight('L2').reasonCodes,['LIVE_CALIBRATION_DATASET_OVERLAP']);assert.equal(http.calls.length,0);
  await writeFile(config.datasetPath,JSON.stringify(cases));
  const calibration=JSON.parse(await readFile(config.calibrationPath));calibration.reviewManifest[0].inputSha256=digest(cases[0].prompt);
  const{artifactSha256,...content}=calibration;calibration.artifactSha256=digest(content);await writeFile(config.calibrationPath,JSON.stringify(calibration));
  assert.deepEqual(runner.preflight('L3').reasonCodes,['LIVE_CALIBRATION_DATASET_OVERLAP']);assert.equal(http.calls.length,0);
});

test('live jobs persist actual progress and do not publish a copied green report after judge failure',async(t)=>{
  const http=syntheticHttp({judgeFails:true}),{config,dir}=await configuration(t,http);
  const jobs=createEvaluationJobs({dataDir:path.join(dir,'jobs'),listCases:()=>[],liveRunner:createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl})});t.after(()=>jobs.close());
  const started=await jobs.start('L2');let result;
  for(let i=0;i<100;i++){result=jobs.list().runs.find(r=>r.id===started.id);if(!['queued','running'].includes(result.status))break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(result.status,'failed');assert.deepEqual(result.reasonCodes,['JUDGE_HTTP_FAILED']);assert.equal(result.judgeApiCalls,1);
  assert.equal(result.reports.candidate.sampleCount,2);assert.equal(result.reports.baseline.sampleCount,2);assert.equal(result.judgments.length,0);assert.equal(result.modelApiCalls,null);
});

test('L3 accounts for actual multi-turn revisions in each arm and rejects a substituted history', async t => {
  const dataset = [{ ...cases[0], revisions: ['first revision','second revision'], mustRetainAcrossRevisions: ['synthetic answer'] }];
  const { config, http, baseline } = await configuration(t, syntheticHttp({ multiTurn: true }), dataset);
  const runner = createLiveEvaluationRunner({ config, fetchImpl: http.fetchImpl });
  const result = await runner.execute('L3', { expectedConfigDigest: runner.preflight('L3').configDigest });
  assert.equal(http.calls.filter(c => c.route === '/tasks/revise').length, 12);
  assert.deepEqual({ ...result.multiTurn }, { scenarios: 1, trials: 3, retained: 3, passed: true });
  baseline.report.results[0].trials[0].revisionHistory.reverse();
  await writeFile(config.baselinePath, JSON.stringify(baseline));
  assert.deepEqual(runner.preflight('L3').reasonCodes, ['LIVE_REVISION_HISTORY_MISMATCH']);
});

test('live stability runs bind the exact planned repeat count to the config digest and actual trials',async t=>{
  const dataset=[{...cases[0],revisions:['first revision','second revision'],mustRetainAcrossRevisions:['synthetic answer']}];
  const {config,http}=await configuration(t,syntheticHttp({multiTurn:true}),dataset);
  const runner=createLiveEvaluationRunner({config,fetchImpl:http.fetchImpl});
  const old=runner.preflight('L3');
  assert.equal(liveEvaluationConfig({env:{}}).stabilityTrials,undefined);
  config.stabilityTrials=liveEvaluationConfig({env:{APP_EVAL_STABILITY_TRIALS:'4'}}).stabilityTrials;
  const plan=runner.preflight('L3');
  assert.equal(plan.repeat,4);
  assert.notEqual(plan.configDigest,old.configDigest);
  await assert.rejects(runner.execute('L3',{expectedConfigDigest:old.configDigest}),{code:'LIVE_EVALUATION_CONFIG_CHANGED'});
  const report=await runner.execute('L3',{expectedConfigDigest:plan.configDigest});
  assert.equal(report.repeat,4);
  assert.equal(report.k,4);
  assert.equal(report.multiTurn.trials,4);
  assert.equal(report.multiTurn.retained,4);
  config.stabilityTrials=liveEvaluationConfig({env:{APP_EVAL_STABILITY_TRIALS:'-1'}}).stabilityTrials;
  assert.equal(runner.preflight('L3').available,false);
});
