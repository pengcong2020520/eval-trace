import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as tick } from 'node:timers/promises';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { DEMO_PROMPT } from '../app/eval/scenario.mjs';
import { request } from '../scripts/test-helpers.mjs';

async function setup(t) {
  const dataDir=await mkdtemp(join(tmpdir(),'reviewed-l1-'));
  const provider=createReplayProvider();
  const accounts=['admin','reviewer','foreign'].map(username=>({
    username,role:username==='reviewer'?'reviewer':'admin',password:randomUUID(),
  }));
  const app=createApplication({dataDir,provider,accounts,allowDemoAccounts:false});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  await app.listen(0);
  const call=token=>(path,body,status=200,method=body?'POST':'GET')=>
    request(app.baseUrl,path==='/admin/evals'?path:'/api/v1'+path,{token,body,status,method});
  const [admin,reviewer,foreign]=await Promise.all(accounts.map(async body=>{
    const {token}=await request(app.baseUrl,'/auth/login',{method:'POST',body});
    return call(token);
  }));
  return {admin,reviewer,foreign,call,agentId:provider.agentId};
}
async function finished(admin,id) {
  const deadline=Date.now()+30000;
  while(Date.now()<deadline) {
    const run=(await admin('/admin/evals')).runs.find(item=>item.id===id);
    if(!['queued','running'].includes(run.status))return run;
    await tick(40);
  }
  assert.fail('L1 did not settle');
}
async function l1(admin) {
  return finished(admin,(await admin('/admin/evals',{stage:'L1'},202)).id);
}
async function submit(call,path,fields) {
  const {binding,revision}=await call(path);
  return call(path+'/submit',{binding,revision,fields});
}
async function afterUndo(receipts) {
  const until=Math.max(...receipts.map(r=>r.undoUntil));
  while(Date.now()<until)await tick(until-Date.now());
}

test('the default L1 job runs only confirmed, authorized frozen regressions and expires the old passing receipt',async t=>{
  const {admin,reviewer,foreign,agentId,call}=await setup(t);
  const cap=async()=>(await admin('/admin/evals')).capabilities.L1;
  const initial=await cap();
  const first=[],second=[],paths={};
  const traceIds=['caught','passes','pending','disputed','otherApp','foreign','noAttachment','personal','unscopedKey','unscopedForeign','noTape'];
  const key=call((await admin('/keys',{name:'this app',scopes:['traces:write']})).secret);
  for(const traceId of traceIds) {
    const send=['foreign','unscopedForeign'].includes(traceId)?foreign:['passes','unscopedKey'].includes(traceId)?key:admin;
    const input=traceId==='noAttachment'?{text:DEMO_PROMPT,attachments:[{path:'inputs/uploads/absent.txt'}]}:
      traceId==='noTape'?{messages:[{role:'user',content:'Use the supplied context'},{role:'assistant',content:'Okay'},
        {role:'user',content:DEMO_PROMPT}]}:DEMO_PROMPT;
    await send('/traces',{traceId,spanId:'root',ownerId:'forged',agentId:['personal','unscopedKey','unscopedForeign'].includes(traceId)?undefined:traceId==='otherApp'?'another-app':agentId,
      input,output:'old answer',environment:'test'});
    const path=paths[traceId]='/review/queue/'+(await admin('/review/queue',{traceId})).id;
    const phrase=traceId==='passes'?'500':'absent-'+traceId;
    const receipt=await submit(admin,path,{verdict:'fail',failureId:'F1',note:'reviewed',check:'include',phrase,correctedOutput:phrase});
    assert.equal(receipt.tdd.passed,true);
    first.push(receipt);
  }
  const sets=(await admin('/datasets')).items;
  const base='/datasets/'+sets.find(d=>d.slug==='review-regression').id;
  const before=await l1(admin);
  assert.equal(before.status,'passed',JSON.stringify(before.details));
  assert.equal(before.regressionCaseCount,0);
  assert.equal(before.configurationSha256,initial.configDigest);
  await afterUndo(first);
  await admin(base+'/versions',{});
  assert.equal((await cap()).configDigest,initial.configDigest);
  for(const id of traceIds.filter(i=>i!=='pending')) {
    second.push(await submit(reviewer,paths[id],{verdict:id==='disputed'?'pass':'fail',note:'independent'}));
  }
  await reviewer('/experiments/gates',{stage:'L1'},403);
  assert.equal((await admin(base+'/versions',{},409)).code,'REVIEW_UNDO_PENDING');
  assert.equal((await cap()).configDigest,initial.configDigest);
  await afterUndo(second);
  assert.equal((await cap()).configDigest,initial.configDigest,'a pending snapshot cannot become confirmed later');
  const unrelated=await admin('/datasets',{name:'unrelated',kind:'regression'});
  await admin('/datasets/'+unrelated.id+'/items',{itemKey:'unrelated',input:DEMO_PROMPT,sourceTraceId:'caught',
    status:'reviewed',assertions:{mustInclude:['absent']},expected:{decisionId:first[0].id,failedOutput:'wrong',correctedOutput:'absent'}});
  await admin('/datasets/'+unrelated.id+'/versions',{});
  await admin('/datasets/'+sets.find(d=>d.kind==='calibration').id+'/versions',{});
  assert.equal((await cap()).configDigest,initial.configDigest);
  const version=await admin(base+'/versions',{});
  assert.equal((await admin('/admin/evals')).runs.find(r=>r.id===before.id).current,false);
  const after=await l1(admin);
  assert.equal(after.current,true);
  assert.equal(after.status,'failed',JSON.stringify(after.details));
  assert.equal(after.modelApiCalls,0);
  assert.equal(after.source,'handwritten-protocol-fixture');
  assert.equal(after.regressionCaseCount,5);
  assert.equal(after.sampleCount,before.sampleCount+5);
  assert.equal(after.planned,after.sampleCount);
  assert.equal(after.evaluatedCaseCount,before.sampleCount+3);
  assert.equal(after.blockedCaseCount,2);
  assert.deepEqual(after.regressionVersions,[{datasetId:version.datasetId,versionId:version.id,version:version.version,
    contentSha256:version.contentSha256,count:5}]);
  assert.notEqual(after.datasetSha256,before.datasetSha256);
  assert.notEqual(after.configurationSha256,before.configurationSha256);
  assert.equal(after.configurationSha256,(await cap()).configDigest);
  const regressions=after.details.filter(item=>item.type==='reviewed-regression');
  assert.deepEqual(regressions.map(r=>r.id).sort(),[first[0].id,first[1].id,first[6].id,first[7].id,first[10].id].sort());
  assert.ok(regressions.every(r=>r.versionId===version.id));
  const caught=regressions.find(r=>r.id===first[0].id);
  assert.equal(caught.passed,false);
  assert.ok(caught.failures.some(f=>f.includes('absent-caught')));
  assert.ok(caught.artifactHashes.length>0);
  assert.equal(regressions.find(r=>r.id===first[1].id).passed,true);
  assert.equal(regressions.find(r=>r.id===first[6].id).status,'blocked');
  const missing=regressions.find(r=>r.id===first[10].id);
  assert.equal(missing.status,'blocked');
  assert.equal(missing.passed,false);
  assert.equal(missing.taskErrorCode,'REPLAY_TAPE_MISSING');
  assert.doesNotMatch(JSON.stringify(after),/absent-foreign|absent-otherApp|absent-pending|absent-disputed|absent-unscoped/);
  const foreignVersion=await foreign(base+'/versions',{});
  assert.equal((await cap()).configDigest,after.configurationSha256,'another owner cannot replace my snapshot');
  const foreignRuns=await foreign('/admin/evals');
  assert.equal(foreignRuns.runs.some(r=>r.id===after.id),false);
  assert.deepEqual(foreignRuns.capabilities.L1.regressionVersions.map(r=>r.versionId),[foreignVersion.id]);
  const foreignRun=await l1(foreign);
  assert.deepEqual(foreignRun.details.filter(r=>r.type==='reviewed-regression').map(r=>r.id).sort(),[first[5].id,first[9].id].sort());
  assert.equal((await admin('/admin/evals')).runs.some(r=>r.id===foreignRun.id),false);
  const during=await admin('/admin/evals',{stage:'L1',ownerId:'forged'},202);
  const next=await admin(base+'/versions',{});
  assert.equal(next.contentSha256,version.contentSha256);
  assert.notEqual((await cap()).configDigest,after.configurationSha256,'even an identical newly selected version expires the old receipt');
  const stale=await finished(admin,during.id);
  assert.equal(stale.status,'failed');
  assert.equal(stale.current,false);
  assert.ok(stale.reasonCodes.includes('EVALUATION_CASES_CHANGED'),JSON.stringify(stale.reasonCodes));
  const read=call((await admin('/keys',{name:'summary',scopes:['read']})).secret);
  const limited=await read('/experiments/gates');
  assert.doesNotMatch(JSON.stringify(limited),/absent-caught|old answer/);
  await read('/experiments/gates',{stage:'L1'},403);
});
