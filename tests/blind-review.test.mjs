import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { login, request, startDemo, withApplication } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { calibrateFromFiles } from '../app/scripts/eval-calibrate.mjs';
import { evaluateL1Assertions } from '../app/eval/l1-assertions.mjs';

async function enqueue(base,token,provider,taskId) {
  const {threadId}=await startDemo(base,token,provider,taskId);
  await request(base,'/tasks/feedback',{token,method:'POST',body:{threadId,taskId,rating:'down',text:'PRIVATE-TRIAGE-SIGNAL'}});
}
const api=(base,token)=>(url,body,status=200)=>request(base,url,{token,body,status,method:body?'POST':'GET'});
const envelope=({id,binding,revision},fields)=>({id,binding,revision,fields,confirmed:true});
const failFields={verdict:0,openNote:'Check the quoted limit',primaryFailure:'F3',correctedOutput:'An example without the problem',check:'exclude',phrase:'500'};

test('blind confirmation validates both examples atomically and supplies two exports with one ID',async()=>{
  await withApplication(async({baseUrl,provider})=>{
    const a=await login(baseUrl,'admin'), op=await login(baseUrl), admin=api(baseUrl,a.token);
    await enqueue(baseUrl,op.token,provider,'blind-example');
    await request(baseUrl,'/reviews/queue',{status:401});
    await api(baseUrl,op.token)('/reviews/queue',undefined,403);
    const queue=await admin('/reviews/queue');
    assert.equal(queue.items.length,1);
    const source='/reviews/items/'+queue.items[0].id;
    let item=await admin(source);
    assert.doesNotMatch(JSON.stringify({queue,item}),/PRIVATE-TRIAGE-SIGNAL|score|attribution|sourceBucket|annotatorId|ownerId|traceId/);
    assert.equal(item.draft,null);
    assert.match(item.output,/500/);
    const payload=envelope(item,failFields);
    const confirm=(p,status)=>admin('/reviews/confirm',p,status);
    await confirm({...payload,confirmed:false},400);
    await confirm({...payload,binding:'other'},409);
    await confirm({...payload,fields:{...failFields,verdict:null}},400);
    await confirm({...payload,fields:{...failFields,openNote:'secret=hidden'}},422);
    assert.equal((await confirm(envelope(item,{...failFields,phrase:'never-observed'}),422)).code,'ASSERTION_TOO_WEAK_PASSED_ON_BADCASE');
    assert.equal((await confirm(envelope(item,{...failFields,correctedOutput:'500'}),422)).code,'ASSERTION_REJECTED_CORRECTED_OUTPUT');
    await admin('/reviews/draft',envelope(item,{openNote:'my text',verdict:null}));
    await admin('/reviews/draft',payload,409);
    await confirm(payload,409);
    assert.equal((await admin('/admin/dataset')).cases.length,0);
    item=await admin(source);
    assert.equal(item.draft.openNote,'my text');
    const final=envelope(item,failFields);
    const result=await confirm(final);
    assert.equal(result.regression,true);
    assert.equal((await confirm(final)).duplicate,true);
    await confirm(envelope(item,{...failFields,openNote:'changed'}),409);
    await admin(source,undefined,409);
    const cases=(await admin('/admin/dataset')).cases;
    assert.equal(cases.length,1);
    assert.equal(cases[0].annotatorId,a.user.id);
    assert.equal(cases[0].tddStatus,'verified_red_green');
    const getExport=target=>admin('/admin/dataset/export',{target});
    const reg=(await getExport('regression')).cases[0];
    assert.equal(reg.id,result.caseId);
    assert.deepEqual(reg.l1Assertions.mustExclude,['500']);
    assert.equal((await admin('/admin/cases/verify-tdd',{caseId:reg.id})).passed,true);
    const c=(await getExport('calibration')).records[0];
    assert.equal(c.id,reg.id);
    assert.equal(c.humanPass,false);
    assert.equal(c.requiresIndependentHumanReview,true);
    assert.equal(c.judgment,null);
    const [set]=(await admin('/admin/review-sets')).sets;
    assert.equal(set.total,0);
    await admin('/admin/review-sets/'+set.id,undefined,409);
    const summary=(await admin('/admin/triage/summary')).review;
    assert.equal(summary.regression,1);
    assert.equal(summary.calibration[0].fail,1);
    await admin('/admin/dataset/export',{target:'optimization'},409);
  });
});

test('second identity cannot read first labels, conflict is quarantined, independent rows bind the rubric before requests',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'two-reviewers-'));
  const replay=await createReplayProvider();
  // Simulated external-provider protocol for testing only. No artifacts leave this temporary database.
  const provider={...replay,mode:'external',async generate(input){
    const fixture=await replay.generate(input);
    return {...fixture,usage:{...fixture.usage,source:'external-agent'}};
  }};
  const accounts=['admin','peer','reviewer'].map(username=>({username,role:username==='reviewer'?'reviewer':'admin',password:'ephemeral-test-account-'+username}));
  const app=createApplication({dataDir,allowDemoAccounts:false,accounts,provider});
  t.after(async()=>{await app.close();await replay.close?.();await rm(dataDir,{recursive:true,force:true});});
  await app.listen(0);
  const auth=await Promise.all(accounts.map(({username,password})=>request(app.baseUrl,'/auth/login',{method:'POST',body:{username,password}})));
  // Only administrators may finish v0.2 drafts. Restricted accounts use the
  // unified V1 queue, including independent review and paired decisions.
  const [admin,reviewer,restricted]=auth.map(a=>api(app.baseUrl,a.token));
  await restricted('/admin/queue',undefined,403);
  await restricted('/admin/review-sets',undefined,403);
  await restricted('/sessions',undefined,403);
  await restricted('/reviews/queue',undefined,403);
  await restricted('/reviews/confirm',{},403);
  for (const id of ['one','two']) await enqueue(app.baseUrl,auth[0].token,provider,id);
  const items=(await admin('/reviews/queue')).items;
  assert.equal(items.length,2);
  for (const [index,{id}] of items.entries()) {
    const path='/reviews/items/'+id;
    const d=await admin(path);
    await admin('/reviews/draft',envelope(d,{openNote:'PRIVATE-DRAFT'}));
    const other=await reviewer(path);
    assert.equal(other.draft,null);
    const initial=envelope(await admin(path),{verdict:1,openNote:'PRIVATE-DECISION'});
    assert.equal((await admin('/reviews/confirm',initial)).regression,false);
    await admin(path,undefined,409);
    await reviewer('/reviews/confirm',envelope(other,{verdict:1,openNote:'stale'}),409);
    const next=await reviewer(path);
    assert.equal(next.independent,true);
    assert.doesNotMatch(JSON.stringify(next),/PRIVATE-|verdict|correctedOutput|primaryFailure/);
    const confirmation=envelope(next,{verdict:index,openNote:'independent opinion'});
    await reviewer('/reviews/confirm',confirmation);
    assert.equal((await reviewer('/reviews/confirm',confirmation)).duplicate,true);
    await reviewer(path,undefined,409);
  }
  const [set]=(await admin('/admin/review-sets')).sets;
  assert.equal(set.disputed,1);
  assert.equal(set.positive,1);
  const exported=await admin('/admin/review-sets/'+set.id);
  assert.equal(exported.records.length,1);
  assert.equal(exported.records[0].review.reviewerId,auth[1].user.id);
  assert.equal(exported.records[0].initialReviewerId,auth[0].user.id);
  const annotationsFile=path.join(dataDir,'test.json');
  await writeFile(annotationsFile,JSON.stringify(exported));
  const check=rubricInput=>calibrateFromFiles({annotationsFile,rubricInput,env:{},fetchImpl:()=>assert.fail('preflight should block')});
  await assert.rejects(check({...set.rubric,version:'changed'}),{code:'CALIBRATION_PROVENANCE_MISMATCH'});
  await assert.rejects(check(set.rubric),{code:'CALIBRATION_SAMPLE_TOO_SMALL'});
});

test('literal repeat assertions count within a single response and do not accept malformed specs',()=>{
  const check=(text,atMostOnce)=>evaluateL1Assertions({layer:'L1',atMostOnce},{job:{status:'completed'},replyText:text}).pass;
  assert.ok(check('key.+',['key.+']));
  assert.ok(!check('key.+\nkey.+',['key.+']));
  assert.ok(!check('text',['']));
});
