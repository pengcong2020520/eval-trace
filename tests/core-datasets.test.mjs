import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { evaluateL1Assertions } from '../app/eval/l1-assertions.mjs';

const api = (base,token) => (path, body, status=200, method=body ? 'POST' : 'GET') => request(base,'/api/v1'+path,{token,body,method,status});
const rule = { type:'object',required:['code'],properties:{code:{type:'integer'}},additionalProperties:false };

test('bounded L1 rules interpret output, tool evidence and hard budgets conservatively', () => {
  const evidence = { replyText:'{"code":42}', job:{ status:'completed',ttftMs:12,usage:{inputTokens:3,outputTokens:4,estimatedCost:0.2} },
    allTools:[{name:'read',status:'completed',args:{code:1}}] };
  const full = { jsonSchema:rule, regexMatch:['code','42'],regexNotMatch:'error',
    toolContract:{requiredTools:['read'],forbiddenTools:['delete'],maxToolCalls:1,toolArgsSchema:{read:rule}},
    budgetLimits:{maxTtftMs:12,maxTotalTokens:7,maxCost:0.2} };
  assert.deepEqual(evaluateL1Assertions(full,evidence).failures,[]);
  for (const change of [{replyText:'oops'},{replyText:'{"code":"42"}'},{allTools:[]},{allTools:[{name:'delete'}]},
    {allTools:[{name:'read',args:{code:false}}]},{job:{status:'completed'}},{job:{...evidence.job,ttftMs:13}}]) {
    assert.equal(evaluateL1Assertions(full,{...evidence,...change}).pass,false);
  }
  for(const spec of [{regexMatch:'(a+)+$'},{regexNotMatch:'[a'},{regexMatch:'a'.repeat(193)},{jsonSchema:{$ref:'https://invalid.invalid'}},
    {toolContract:{unknown:true}},{budgetLimits:{}},{budgetLimits:{maxTtftMs:-1}}]) {
    assert.match(evaluateL1Assertions(spec,evidence).failures[0],/^invalid /);
  }
  assert.equal(evaluateL1Assertions({budgetLimits:{maxCost:1}},{job:{status:'completed',usage:{estimatedCost:0,priced:false}}}).pass,false);
});

test('from trace to immutable version, split filtering, Red/Green and both export formats',async()=>{
  await withApplication(async({baseUrl,dataDir})=>{
    const token=(await login(baseUrl,'admin')).token;
    const call=api(baseUrl,token), own=api(baseUrl,(await login(baseUrl)).token);
    await own('/datasets',undefined,403);
    const ds=await call('/datasets',{slug:'docs',name:'Checklist',kind:'regression'});
    const base='/datasets/'+ds.id;
    await call('/traces',{traceId:'source',spanId:'s',input:'first',output:'not approved'});
    const item=await call(base+'/items/from-trace',{traceId:'source',spanId:'s',itemKey:'doc'});
    assert.equal(item.input,'first');assert.equal(item.expected.failedOutput,'not approved');
    const trace=await call('/traces/source');assert.equal(trace.pinned,1);assert.equal(trace.datasets[0].id,ds.id);
    const fields={expected:{failedOutput:'not approved',correctedOutput:'done'},assertions:{mustInclude:['done']}};
    const updated=await call(base+'/items/'+item.id,fields,200,'PATCH');
    assert.equal(updated.tddStatus,'verified_red_green');
    assert.equal((await call(base+'/items/verify',fields)).passed,true);
    const frozen=await call(base+'/versions',{notes:'test'});
    assert.equal(frozen.itemCount,1);assert.equal(frozen.splitCounts.regression,1);
    const past=(await call(base+'/items?versionId='+frozen.id)).items[0];
    await call(base+'/items/'+past.id,{input:'revised'},409,'PATCH');
    await call(base+'/items/'+past.id,undefined,409,'DELETE');
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    assert.throws(()=>db.prepare('DELETE FROM dataset_items WHERE id=?').run(past.id),/VERSION_FROZEN/);
    db.close();
    await call(base+'/items/'+item.id,{input:'revised'},200,'PATCH');
    assert.equal((await call(base+'/items/'+past.id)).input,'first');
    const next=await call(base+'/versions',{});
    assert.notEqual(frozen.contentSha256,next.contentSha256);
    assert.equal((await call(base+'/versions',{})).contentSha256,next.contentSha256);
    assert.equal((await call(base+'/items?split=train')).total,0);
    assert.equal((await call(base+'/versions/'+frozen.id+'/export')).items[0].input,'first');
    const download=await fetch(baseUrl+'/api/v1'+base+'/export?format=jsonl',{headers:{authorization:'Bearer '+token}});
    assert.equal(download.status,200);assert.equal(JSON.parse(await download.text()).input,'revised');
    await call(base+'/items/'+item.id,undefined,200,'DELETE');
    assert.equal((await call('/traces/source')).pinned,1);
    assert.equal((await call(base)).itemCount,0);
  });
});

test('atomic JSONL import, split identity, private data protection and server-computed status',async()=>{
  await withApplication(async({baseUrl})=>{
    const call=api(baseUrl,(await login(baseUrl,'admin')).token);
    const ds=await call('/datasets',{name:'quality',kind:'calibration'});
    const base='/datasets/'+ds.id;
    const row={itemKey:'q',input:'How do I fix it?',split:'train',tddStatus:'verified_red_green'};
    await call(base+'/import',{items:[row,row]},409);
    assert.equal((await call(base)).itemCount,0);
    await call(base+'/import',{content:'malformed'},400);
    const receipt=await call(base+'/import',{content:[row,{...row,itemKey:'held',split:'test'}].map(i=>JSON.stringify(i)).join('\n')});
    assert.equal(receipt.items[0].tddStatus,'unverified');
    await call(base+'/versions',{},409);
    await call(base+'/items',{itemKey:'third',input:'email user@example.com',split:'dev'});
    assert.doesNotMatch(JSON.stringify(await call(base+'/export')),/user@example/);
    await call(base+'/items',{input:'/Users/private-owner/work/file'});
    await call(base+'/export',undefined,409);
  });
});

test('dynamic F6 edits and merges reset only the clean window, never invent a reviewed case',async()=>{
  await withApplication(async({baseUrl,dataDir})=>{
    const call=api(baseUrl,(await login(baseUrl,'admin')).token);
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    const add=db.prepare("INSERT INTO saturation_log(id,reviewer_id,review_mode,verdict,created_ms) VALUES(?,'admin','convergent',0,1)");
    for(let i=0;i<30;i++)add.run(String(i));
    assert.equal((await call('/taxonomy')).saturation.saturated,true);
    const result=await call('/taxonomy',{name:'Tool latency'});
    assert.equal(result.items.at(-1).id,'F6');
    assert.equal(result.saturation.totalConvergentReviews,30);assert.equal(result.saturation.consecutiveCleanReviews,0);
    await call('/taxonomy/F6',{description:'Blocked execution'},200,'PATCH');
    await call('/taxonomy/F6',{mergeInto:'F6'},400,'PATCH');
    const merged=await call('/taxonomy',{id:'F6',mergeInto:'F2'},200,'PATCH');
    assert.equal(merged.items.at(-1).mergedInto,'F2');
    assert.equal(db.prepare("SELECT count(*) n FROM saturation_log WHERE review_mode='taxonomy'").get().n,3);
    db.close();
  });
});

test('one rollout path exercises all six states and incident recovery with explicit fixture-only evidence',async()=>{
  await withApplication(async({baseUrl})=>{
    const call=api(baseUrl,(await login(baseUrl,'admin')).token);
    const config={stableVersion:'r1',canaryVersion:'r2',thresholds:{maxP95Ms:8000}};
    await call('/rollout/config',{...config,mode:'full'},409,'PATCH');
    let view=await call('/rollout/config',config,200,'PATCH');
    const mode='fixture-drill',reason='dry run';
    assert.equal(view.policy.mode,'off');assert.equal(view.policy.thresholds.maxP95Ms,8000);
    assert.equal(view.history[0].thresholds.maxP95Ms,8000);
    await call('/rollout/simulate',{tasksPerUser:50000},400);
    await call('/rollout/simulate',{stableAdoptionRate:2},400);
    assert.equal((await call('/rollout/simulate',{})).evidence.canPromote,false);
    for(const target of ['shadow','canary_5','canary_20','ab_50_50','full']) {
      const current=view.revision;
      if (target==='canary_5') await call('/rollout/advance',{target,reason,revision:current},409);
      view=await call('/rollout/advance',{mode,target,reason,revision:current});
      assert.equal(view.step.current,target);assert.equal(view.history[0].source,mode);
      await call('/rollout/config',config,409,'PATCH');
      await call('/rollout/advance',{mode,target,reason,revision:current},409);
    }
    view=await call('/rollout/rollback',{revision:view.revision,reason});
    const base='/rollout/incidents/'+view.incidents[0].revision;
    assert.equal(view.policy.mode,'off');assert.equal(view.incidents[0].snapshot.drill,true);
    await call('/rollout/config',{stableVersion:'r3',canaryVersion:'r4'},409,'PATCH');
    const pending=await call('/rollout/config',{stableVersion:'r1',canaryVersion:'r3'},200,'PATCH');
    assert.deepEqual(pending.step.blockers,['RECOVERY_REQUIRED']);
    await call('/rollout/advance',{mode,target:'shadow',reason,revision:pending.revision},409);
    await call(base+'/claim',{});
    await call(base+'/resolve',{reason},409);
    await call(base+'/resolve',{reason,mode});
    assert.equal((await call('/rollout/overview')).incidents[0].recovery.status,'fixture-drill');
    assert.equal((await call('/rollout/overview')).step.ready,true);
  });
});
