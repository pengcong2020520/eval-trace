import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as tick } from 'node:timers/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { exampleCases } from '../app/eval/examples.mjs';
import { mcnemar, pairedBootstrap, sampleRates } from '../app/eval/paired-statistics.mjs';
import { saveReport } from '../app/core/cli-store.mjs';

const api=(base,token)=>(path,body,status=200)=>request(base,'/api/v1'+path,{token,body,method:body?'POST':'GET',status});
const route='/experiments';

test('paired statistics preserve pairing, combinatorial pass rates and insufficient evidence',()=>{
  const rates=sampleRates(2,4,2);
  assert.ok(Math.abs(rates.passAtK-5/6)<1e-10);
  assert.equal(rates.passHatK,1/6);
  assert.equal(sampleRates(3,3,4).passAtK,null);
  assert.equal(mcnemar([[false,true],[true,false]]).status,'UNDERPOWERED');
  assert.equal(mcnemar(Array(6).fill([false,true])).pValue,0.03125);
  assert.equal(mcnemar(Array(26).fill([false,true])).method,'continuity-corrected-chi-square');
  assert.equal(mcnemar([]).pValue,null);
  const pairs=Array.from({length:24},(_,i)=>[i**2,i**2+3]);
  for(const statistic of ['p95','mean']) {
    const report=pairedBootstrap(pairs,{statistic});
    assert.equal(report.status,'SIGNIFICANT');
    assert.equal(report.low,3); assert.equal(report.high,3);assert.equal(report.delta,3);
  }
  assert.equal(pairedBootstrap([[null,3],[1,1]]).status,'UNDERPOWERED');
});

test('scoped experiment import, comparison and trace drilldown never promote client claims',async()=>{
  await withApplication(async({baseUrl,dataDir})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    await api(baseUrl,(await login(baseUrl)).token)(route,undefined,403);
    const ingestion=api(baseUrl,(await admin('/keys',{name:'ci',scopes:['experiments:write']})).secret);
    await ingestion(route,undefined,403); await ingestion(route,{action:'run'},403);
    const sample=(id,pass=true,input=id)=>({id,input,pass,output:id+' output',elapsedMs:419,totalTokens:100,costAmount:1,costCurrency:'CNY'});
    await admin('/traces',{traceId:'original',spanId:'source',input:'5',output:'5 output'});
    const baseline={cases:[sample('1'),sample('2',false),sample('3'),sample('4',false),
      {...sample('5'),traceId:'original',traceIds:['missing','original']}]};
    const candidate={cases:[sample('1',false),sample('2'),sample('3',true,'changed'),sample('4',false),
      {id:'5',input:'5',trials:[sample('5'),{...sample('5',false),disagreement:true}]}]};
    await ingestion(route,{baseline,candidate:{cases:[{}]}},400);
    assert.equal((await admin(route)).total,0);
    const report=await ingestion(route,{baseline,candidate,provenance:'live-model'});
    assert.equal(report.candidate.provenance,'external-agent');
    const q='?baseline='+report.baseline.id+'&candidate='+report.candidate.id;
    const comparison=await admin(route+'/compare'+q+'&bucket=fixed');
    assert.equal(comparison.items[0].id,'2');
    assert.equal(comparison.buckets.fixed,1);assert.equal(comparison.buckets.regressed,1);
    assert.equal(comparison.buckets.unknown,1);
    assert.ok(comparison.warnings.includes('REPEAT_COUNT_CHANGED'));
    assert.equal(comparison.buckets.highVariance,1);assert.equal(comparison.buckets.disagreement,1);
    assert.equal(comparison.buckets.inputChanged,1);assert.equal(comparison.buckets.stillFailing,1);
    assert.equal(comparison.statistics.binary.pairs,3);
    assert.equal(comparison.statistics.binary.status,'UNDERPOWERED');
    assert.equal(comparison.candidate.summary.samples,6);
    const detail=await admin(route+'/compare/case'+q+'&itemKey=5');
    assert.equal(detail.paired,false);
    assert.ok(detail.reasons.includes('REPEAT_COUNT_CHANGED'));
    assert.deepEqual(detail.baseline[0].sourceTraceIds,['original']);
    const readKey=api(baseUrl,(await admin('/keys',{name:'reports',scopes:['read']})).secret);
    const limited=await readKey(route+'/compare/case'+q+'&itemKey=5');
    assert.equal(limited.baseline[0].sourceTraceIds,undefined);
    assert.equal(detail.candidate.length,2);
    const trace=await admin('/traces/'+detail.candidate[1].traceId);
    assert.equal(trace.output,'5 output');assert.equal(trace.pinned,1);
    assert.equal(trace.scores[0].targetType,'trial');assert.equal(trace.scores[0].source,'reported');
    assert.equal(trace.scores[0].value,0);
    assert.equal((await admin(route+'/gates')).meta.pass,true);
    assert.equal((await admin(route+'/pareto')).live.available,false);
    const saved=saveReport(dataDir,{name:'cli result',provider:'replay',...baseline});
    assert.equal((await admin(route+'/'+saved.id)).total,5);
    assert.equal((await admin(route)).total,3);
  });
});

test('frozen version drives isolated server trials with linked outputs and diagnostic replay evidence',async()=>{
  await withApplication(async({baseUrl,dataDir})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    const ds=await admin('/datasets',{name:'sample',kind:'regression'});
    const fixture=exampleCases[0];
    const sample=await admin('/datasets/'+ds.id+'/items',{itemKey:fixture.id,input:fixture.prompt,assertions:fixture.l1Assertions});
    const version=await admin('/datasets/'+ds.id+'/versions',{});
    const submit={action:'run',name:'repeat',versionId:version.id,repeat:2,k:2};
    await admin(route,{...submit,variant:'unknown'},400);
    await admin(route,{...submit,repeat:40},400);
    const run=await admin(route,submit);assert.equal(run.status,'running');
    await admin(route,submit,409);
    let status=run;
    const deadline=Date.now()+15000;
    while(status.status==='running' && Date.now()<deadline) {
      await tick(40);status=await admin(route+'/'+run.id);
    }
    assert.equal(status.status,'completed',JSON.stringify(status.summary));
    assert.equal(status.provenance,'replay-fixture');
    assert.equal(status.config.admission,'diagnostic_only');
    assert.equal(status.summary.samples,2);assert.equal(status.summary.passed,2);
    assert.equal(status.summary.passAtK,1);assert.equal(status.summary.passHatK,1);
    assert.equal(status.items[0].id,sample.itemKey);
    const t=await admin('/traces/'+status.items[0].traceId);
    assert.equal(t.input,fixture.prompt);assert.ok(t.output);
    assert.equal(t.scores[0].source,'observed');
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    try {
      assert.equal(db.prepare("SELECT count(*) n FROM users WHERE username LIKE 'eval_trial_%'").get().n,0);
      assert.equal(db.prepare('SELECT count(*) n FROM tokens').get().n,1);
    } finally {db.close();}
  });
});
