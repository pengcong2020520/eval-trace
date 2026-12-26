import test from 'node:test';
import assert from 'node:assert/strict';
import { make } from './iteration-support.mjs';
import { withJudgeFixture } from './judge-protocol.mjs';
import { independentReview } from '../app/core/review-material.mjs';
import { decode } from '../app/core/contracts.mjs';
import { setTimeout as tick } from 'node:timers/promises';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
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
    const examples=route+'/examples';
    await admin(examples+'?split=test',undefined,400);
    const devPage=await admin(examples);
    assert.equal(devPage.total,1);
    assert.equal(devPage.items[0].blocked,'TEST_LEAKAGE');
    assert.equal(devPage.items[0].output,undefined);
    assert.equal((await admin(examples+'?split=train&q=second')).items[0].id,train.id);
    assert.equal((await admin(examples+'?split=train&q=missing')).total,0);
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
test('bounded server judging binds independent labels to immutable versions and exposes separate L2 prerequisites',async()=>{
  await withJudgeFixture(async({admin,version,db,calls,started,release,env})=>{
    const example=decode(db.prepare('SELECT * FROM dataset_items WHERE version_id=? LIMIT 1').get(version.id));
    assert.ok(independentReview(db,example));
    db.exec('SAVEPOINT evidence');
    for (const change of ["environment='simulation'","provenance='protocol-fixture'","provenance='replay-fixture'"]) {
      db.exec('UPDATE traces SET '+change);
      assert.equal(independentReview(db,example),undefined);
      db.exec('ROLLBACK TO evidence');
    }
    db.exec("UPDATE review_decisions SET data_json=json_set(data_json,'$.demo',1) WHERE role='independent'");
    assert.equal(independentReview(db,example),undefined);
    db.exec('ROLLBACK TO evidence; RELEASE evidence');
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
    // Remove every producer business label. Only the local protocol double
    // knows the expected semantics, and a failed control must never qualify.
    const doc=make('1.0.0','rejected answer');
    doc.spans.pop();
    await admin('/traces',doc);
    const check='/detection/'+doc.traceId+'/judge';
    await admin(check,{reference:'rejected control'},409);
    assert.equal((await admin('/badcases/'+doc.traceId)).report.independent.length,0);
    const verdict=await admin(check,{reference:'accepted control'});
    assert.equal(verdict.passed,false);
    assert.deepEqual(verdict.quotes,['rejected answer']);
    assert.equal(new Set(verdict.receipts).size,2);
    assert.equal(verdict.calibrationId,summary.id);
    assert.ok((await admin('/badcases/'+doc.traceId)).flags.includes('escaped'));
    assert.ok(!JSON.stringify(verdict).includes(env.EVAL_JUDGE_API_KEY));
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
});
