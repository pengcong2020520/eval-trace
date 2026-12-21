import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { setTimeout as tick } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { agreementStats, calibrateJudge, validateCalibrationArtifact } from '../app/eval/calibration.mjs';
import { exampleRubric, exampleJudge, calibrationFixtureRecords } from '../app/eval/examples.mjs';
import { digest } from '../app/eval/validation.mjs';
import { saveReport } from '../app/core/cli-store.mjs';

const api=(base,token)=>(path,body,status=200,method=body?'POST':'GET')=>request(base,'/api/v1'+path,{token,body,method,status});
const route='/evaluators';
const spec={name:'Clarity',rubric:'Answer the stated question.'};
const label={humanPass:true,candidateOutput:'A direct answer'};

test('Cohen kappa is checked on new artifacts, older hashes remain valid and fixtures never publish',async()=>{
  assert.equal(agreementStats({tp:15,tn:15,fp:5,fn:5}).cohenKappa,0.5);
  assert.equal(agreementStats({tp:1,tn:0,fp:0,fn:0}).cohenKappa,null);
  const config={rubric:exampleRubric,...exampleJudge,requireLive:false};
  const artifact=calibrateJudge(calibrationFixtureRecords(),{...config,mode:'fixture'});
  const {cohenKappa,artifactSha256,...previous}=artifact;
  assert.equal(cohenKappa,1);
  assert.ok(validateCalibrationArtifact({...previous,artifactSha256:digest(previous)},config));
  const tampered={...previous,cohenKappa:0.6};
  assert.throws(()=>validateCalibrationArtifact({...tampered,artifactSha256:digest(tampered)},config),{code:'CALIBRATION_COUNTS_INVALID'});
  await withApplication(async({baseUrl,dataDir})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    const saved=saveReport(dataDir,artifact);
    const response=await admin(route+'/'+saved.evaluatorId);
    assert.equal(response.calibrations[0].cohenKappa,1);
    assert.equal(response.calibrations[0].passed,0);
    const imported=await admin(route,{artifact});
    assert.deepEqual(imported.reasons,['FIXTURE_ONLY']);
    await admin(route+'/'+imported.evaluatorId+'/publish',{revision:1,calibrationId:imported.id},409);
  });
});

test('server recomputes disagreement cells, forbids test aliases and rejects browser judge credentials',async()=>{
  await withApplication(async({baseUrl})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    await api(baseUrl,(await login(baseUrl)).token)(route,undefined,403);
    const ds=await admin('/datasets',{name:'labeled',kind:'calibration'});
    const items='/datasets/'+ds.id+'/items';
    const held=await admin(items,{input:{text:'  First   question  '},split:'test',expected:label});
    const alias=await admin(items,{input:'first question',split:'dev',expected:label});
    const train=await admin(items,{input:'second question',split:'train',expected:label});
    await admin(route,{...spec,fewShotIds:[held.id]},400);
    await admin(route,{...spec,fewShotIds:[alias.id]},409);
    await admin(route,{...spec,apiKey:'forbidden'},400);
    const item=await admin(route,{...spec,fewShotIds:[train.id]});
    const path=route+'/'+item.id;
    await admin(path+'/calibrate',{revision:1,baseUrl:'https://example.invalid'},400);
    await admin(path+'/calibrate',{revision:1,apiKey:'forbidden'},400);
    const observations=Array.from({length:50},(_,i)=>({id:String(i),humanPass:i<25,judgePass:i>0 && i<=25,
      note:'reviewed',candidateOutput:'observed answer',evidenceQuotes:['answer']}));
    const report=await admin(path+'/calibrate',{revision:1,observations});
    assert.equal(report.tp,24);assert.equal(report.tn,24);assert.equal(report.fp,1);assert.equal(report.fn,1);
    assert.equal(report.tpr,0.96);assert.equal(report.cohenKappa,0.92);
    const detail=await admin(path+'/calibrations/'+report.id);
    assert.equal(detail.cases.filter(c=>c.cell==='fn')[0].id,'0');
    assert.equal(detail.cases.filter(c=>c.cell==='fp')[0].id,'25');
    assert.equal(detail.passed,0);
    await admin(path+'/publish',{revision:1,calibrationId:report.id},409);
    await admin(path+'/calibrate',{revision:1,observations:[{...observations[0],evidenceQuotes:['invented']}]},400);
    const updated=await admin(path,{revision:1,rubric:'Updated'},200,'PATCH');
    assert.equal(updated.revision,2);
    await admin(path+'/calibrate',{revision:1,observations},409);
  });
});

// Protocol-only double, isolated database and fake credentials. No actual
// model, human labels or production admission evidence are created here.
test('bounded server judging binds independent labels to immutable versions and exposes separate L2 prerequisites',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'alignment-protocol-'));
  const calls=[];
  let first,release;
  const blocked=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{first=resolve;});
  const server=createServer(async(req,res)=>{
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    const prompt=JSON.parse(JSON.parse(bytes).messages[0].content);
    const number=calls.push({prompt,authorization:req.headers.authorization});
    if (number===1) { first();await blocked; }
    const verdict=output=>({pass:output.startsWith('accepted'),evidenceQuotes:[output]});
    const content=JSON.stringify({A:verdict(prompt.A),B:verdict(prompt.B)});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:'protocol-'+number,model:'fixture',system_fingerprint:'r1',choices:[{message:{content}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const env={EVAL_JUDGE_URL:'http://127.0.0.1:'+server.address().port,EVAL_JUDGE_MODEL:'fixture',
    EVAL_JUDGE_MODEL_REVISION:'r1',EVAL_JUDGE_API_KEY:'ephemeral-judge-test-value'};
  const previous={...process.env};
  Object.assign(process.env,env);
  let app,db;
  t.after(async()=>{
    release();await app?.close();db?.close();
    await new Promise(resolve=>server.close(resolve));
    for (const key of Object.keys(env)) { if (previous[key]==null) delete process.env[key];else process.env[key]=previous[key]; }
    await rm(dataDir,{recursive:true,force:true});
  });
  const accounts=['admin','reviewer'].map(role=>({role,username:role,password:'ephemeral-password-'+role}));
  app=createApplication({dataDir,provider:createReplayProvider(),accounts,allowDemoAccounts:false});
  await app.listen(0);
  db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
  const [admin,review]=await Promise.all(accounts.map(async({username,password})=>{
    const auth=await request(app.baseUrl,'/auth/login',{method:'POST',body:{username,password}});
    return api(app.baseUrl,auth.token);
  }));
  const submit=async(client,id,fields)=>{
    const path='/review/queue/'+id;
    const {binding,revision}=await client(path);
    await client(path+'/submit',{binding,revision,fields});
  };
  const expire=db.prepare('UPDATE review_decisions SET updated_ms=updated_ms-5100 WHERE queue_id=?');
  for(let i=0;i<50;i++) {
    const traceId='judged-'+i;
    await admin('/traces',{traceId,spanId:'s',input:'question '+i,output:(i<25?'accepted':'rejected')+' '+i});
    const {id}=await admin('/review/queue',{traceId});
    const fields={verdict:i<25?'pass':'fail',note:'private-label-note'};
    await submit(admin,id,i<25?fields:{...fields,check:'include',phrase:'accepted',correctedOutput:'accepted '+i,failureId:'F1'});
    expire.run(id);await submit(review,id,fields);expire.run(id);
  }
  const d=(await admin('/datasets')).items.find(i=>i.kind==='calibration');
  const ds='/datasets/'+d.id;
  for (const i of (await admin(ds+'/items')).items) await admin(ds+'/items/'+i.id,{split:'test'},200,'PATCH');
  const version=await admin(ds+'/versions',{});
  const item=await admin(route,spec);
  const path=route+'/'+item.id;
  const body={revision:1,versionId:version.id,split:'test'};
  const run=await admin(path+'/calibrate',body);
  assert.equal(run.status,'running');
  await Promise.race([started,tick(2000,undefined,{ref:false})]);
  await admin(path+'/calibrate',body,409);
  release();
  let result;
  const deadline=Date.now()+15000;
  do { await tick(25);result=await admin(path); } while(result.task.status==='running' && Date.now()<deadline);
  assert.equal(result.task.status,'completed',JSON.stringify(result.task));
  assert.equal(calls.length,100);
  assert.ok(calls.every(call=>call.authorization==='Bearer '+env.EVAL_JUDGE_API_KEY));
  assert.ok(!JSON.stringify(calls.map(c=>c.prompt)).includes('private-label-note'));
  const summary=result.calibrations[0];
  assert.equal(summary.cohenKappa,1);assert.equal(summary.passed,1);
  const cleared=await admin(path+'/publish',{revision:1,calibrationId:summary.id});
  assert.equal(cleared.available,true);
  const gates=await admin('/experiments/gates');
  assert.equal(gates.calibration.available,true);
  assert.equal(gates.capabilities.L2.available,false);
  assert.ok(!gates.capabilities.L2.reasonCodes.includes('HUMAN_CALIBRATION_REQUIRED'));
  assert.ok(gates.capabilities.L2.reasonCodes.includes('LIVE_BASELINE_REQUIRED'));
  assert.equal(db.prepare("SELECT count(*) n FROM scores WHERE source='judge'").get().n,50);
  assert.equal(db.prepare('SELECT count(*) n FROM calibrations WHERE instr(report_json,?)>0').get(env.EVAL_JUDGE_API_KEY).n,0);
  await admin(path,{revision:1,rubric:'Changed'},200,'PATCH');
  assert.equal((await admin('/experiments/gates')).calibration.available,false);
});
