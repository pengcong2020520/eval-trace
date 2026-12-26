import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { startRequest } from '../app/observability/request-trace.mjs';
import { initializeCases } from '../app/core/badcases.mjs';
import { inspectCase } from '../app/core/badcase-analysis.mjs';

const queue='/review/queue';
const failure={verdict:'fail',failureId:'F1',note:'Lost location',phrase:'River',check:'include',correctedOutput:'River at noon'};
const review=async(api,path,fields)=>{
  const {binding,revision}=await api(path);
  return api(path+'/submit',{binding,revision,fields});
};
const expire=db=>db.exec('UPDATE review_decisions SET updated_ms=updated_ms-6000');
const run=fn=>withApplication(async({baseUrl,dataDir})=>{
  const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
  db.exec("PRAGMA foreign_keys=ON; UPDATE users SET role='reviewer' WHERE username='bob'");
  const connect=async name=>{
    const {token}=await login(baseUrl,name);
    return (path,body,status=200)=>request(baseUrl,'/api/v1'+path,{token,body:body??undefined,method:body?'POST':'GET',status});
  };
  try{await fn(db,await connect('admin'),await connect('bob'),await connect('alice'));}
  finally{db.close();}
});
const gates=['L1','L2'].map(layer=>({layer,status:'passed'}));
function make(version='1.0.0',text='noon',opts={}) {
  const {previous,sessionId=randomUUID(),input='When does River open?',rule=true,receipt=true,trial=1}=opts;
  const r=startRequest({input,name:'Store',agentId:'store',agentVersion:version,agentHash:opts.digest,
    businessTaskId:opts.task??'visit',sessionId,position:previous?2:1,previous,receiptRequired:true,
    startMs:opts.start??Date.now()-10000});
  r.record('profile',{output:{facts:['River','noon']}});
  const rec=r.record('record',{attributes:{operator:'tail'},input:{limit:1,
    items:[{id:'a',text:'River'},{id:'b',text:'noon'}]},output:{ids:['b'],text:'noon'}});
  const writer=r.record('generate',{output:{text:'noon'}});
  r.record('assemble',{input:{recordId:rec.spanId,generationId:writer.spanId},output:{text}});
  if(receipt)r.record('delivery',{output:{text,status:'sent'}});
  if(opts.negative)r.record('feedback',{output:{helpful:false,revisions:3}});
  for(const [score,quote] of opts.judges??[])r.record('judge',{output:{ratings:[{id:'facts',score}],quote}});
  r.record('assessment',{output:{checks:[{id:'facts',label:'Keep location',dimension:'facts',
    passed:opts.judges?null:true,...(rule?{rule:{kind:'retain',value:'River'}}:{})}]}});
  const evaluation={series:'stores',caseId:'S1',topic:'opening',channel:opts.channel??'chat',
    cohort:opts.cohort??'v'+version,trial,repeat:opts.repeat,origin:opts.origin??'observed'};
  return r.finish({output:opts.output??text,metadata:{gates:opts.gates??gates},total:opts.total??(previous?2:1),evaluation});
}

test('many signals share one priority ticket, localized to a replayable operator without leaking to blind review',()=>run(async(db,admin,bob,alice)=>{
  const doc=make(undefined,'noon',{negative:true});
  await admin('/traces',doc);await admin('/traces',doc);
  initializeCases(db,1);
  const {total,items:[item]}=await admin('/badcases?flag=escaped');
  assert.equal(total,1);
  assert.equal(item.cause,'record_truncated');
  assert.ok(item.priority>=90);
  assert.ok(item.flags.includes('negative')&&item.flags.includes('revised'));
  const detail=await admin('/badcases/'+doc.traceId);
  assert.equal(detail.report.proposal.after.text,'River\nnoon');
  assert.deepEqual(detail.report.proposal.preview,{text:'River\nnoon',total:1,before:0,after:1,regressions:[]});
  assert.equal(detail.state,'pending');
  assert.equal((await admin(queue,{traceId:doc.traceId})).duplicate,true);
  await bob('/badcases',null,403);await alice('/badcases/'+doc.traceId,null,403);
  assert.equal((await bob(queue)).total,1);
  const q=await bob(queue+'/'+item.queueId);
  assert.deepEqual(q.outputs,['noon']);
  assert.doesNotMatch(JSON.stringify(q),/record_truncated|escaped|Keep location|negative|1\.0\.0/);
  const first=await review(admin,queue+'/'+item.queueId,failure);
  assert.equal((await admin('/badcases/'+doc.traceId)).state,'second_review');
  await admin(queue+'/'+item.queueId+'/undo',{id:first.id});
  assert.equal((await admin('/badcases/'+doc.traceId)).state,'pending');
  assert.equal(db.prepare('SELECT count(*) n FROM dataset_items').get().n,0);
}));

test('independent agreement activates red/green regression, backfills and reopens on a later repeat even if both gates pass',()=>run(async(db,admin,bob)=>{
  const t=Date.now()-5000,doc=make('1.0.0','noon',{start:t});
  const inspect=()=>admin('/badcases/'+doc.traceId);
  const upload=d=>admin('/traces',d);
  for(const trial of [1,2,3])await upload(make('2.0.0','River at noon',{start:t+100+trial,trial}));
  await upload(doc);
  const preview=await inspect(),path=queue+'/'+preview.queueId;
  assert.equal(preview.attempts[0].status,'passed');
  assert.equal(preview.regressionId,null);
  await review(admin,path,failure);expire(db);
  const disagreement=await review(bob,path,{verdict:'pass',note:'short answer'});
  assert.equal((await inspect()).state,'disputed');
  assert.equal((await inspect()).attempts.length,0);
  await bob(path+'/undo',{id:disagreement.id});
  const confirmed=await review(bob,path,{verdict:'fail',note:'missing location'});
  const verified=await inspect();
  assert.equal(verified.state,'verified');
  assert.ok(verified.regressionId);
  assert.deepEqual(verified.active,{mustInclude:['River']});
  await bob(path+'/undo',{id:confirmed.id});
  assert.equal((await inspect()).state,'second_review');
  assert.equal((await inspect()).regressionId,null);
  await review(bob,path,{verdict:'fail',note:'missing location'});expire(db);
  const repeat=make('3.0.0','noon',{start:t+200,trial:1,rule:false});
  await upload(repeat);await upload(repeat);
  const reopened=await inspect();
  assert.equal(reopened.state,'reopened');
  assert.equal(reopened.attempts.length,4);
  assert.equal((await admin('/badcases/'+repeat.traceId)).parents[0],doc.traceId);
  const item=(await admin('/badcases/'+repeat.traceId)).queueId;
  assert.ok(item);
  assert.equal((await bob(queue)).items[0].id,item);
  for(const trial of [1,2,3]){
    await upload(make('4.0.0','River at noon',{start:t+300+trial,trial}));
    assert.equal((await inspect()).state,trial===3?'verified':'waiting');
  }
  assert.equal((await inspect()).attempts.length,7);
  assert.equal(db.prepare("SELECT count(*) n FROM dataset_items WHERE split='regression'").get().n,1);
}));

test('mismatched inputs, prior versions, missing receipts, reconstructed evidence and unknown gates cannot clear a case',()=>run(async(db,admin)=>{
  const t=Date.now()-5000,doc=make('2.0.0','noon',{start:t});
  await admin('/traces',doc);
  for(const [i,opts] of [{input:'Other street'},{channel:'phone'},{version:'1.0.0'},{version:'2.0.0'},
    {receipt:false},{gates:[gates[0]]},{origin:'reconstructed'},{output:'Different'}].entries())
    await admin('/traces',make(opts.version??'3.0.0','River at noon',{...opts,trial:i+2,start:t+300+i}));
  const detail=await admin('/badcases/'+doc.traceId);
  assert.equal(detail.attempts.length,4);
  assert.ok(detail.attempts.every(a=>a.status==='unknown'));
  assert.equal((await admin('/badcases?state=verified')).total,0);
}));

test('sealed history only includes preceding visible turns, with judge quotes checked against the delivered reply',()=>run(async(db,admin,bob)=>{
  const sessionId=randomUUID(),first=make('1.0.0','River opens at noon',{sessionId,total:2});
  const next=make('1.0.0','noon',{sessionId,previous:first.spans[0],input:'Repeat please',
    rule:false,judges:[[1,'noon'],[2,'invented']]});
  await admin('/traces',first);await admin('/traces',next);
  const detail=await admin('/badcases/'+next.traceId);
  assert.equal(detail.cause,'unverified_quote');
  assert.equal(detail.report.causes[0].votes[1].quote,null);
  const blind=await bob(queue+'/'+detail.queueId);
  assert.deepEqual(blind.messages.map(m=>m.content),['When does River open?','River opens at noon','Repeat please']);
  assert.doesNotMatch(JSON.stringify(blind),/invented|unverified_quote/);
  const doc=make('1.0.0','noon',{trial:2,rule:false,judges:[[1,'noon'],[2,'noon']]});
  await admin('/traces',doc);
  assert.equal((await admin('/badcases/'+doc.traceId)).cause,'judge_disagreement');
}));

test('stratified sampling applies only to actual successes',()=>{
  const doc=make('2.0.0','River at noon'),root=doc.spans[0];
  const trace={...root,spans:doc.spans},history={messages:[]};
  assert.equal(inspectCase(trace,history,1).tier,'sample');
  assert.equal(inspectCase(trace,history,0).tier,'clear');
});

test('a disputed case can start a fresh review after the undo period without replacing the original votes',()=>run(async(db,admin,bob)=>{
  const doc=make();
  await admin('/traces',doc);
  const detail='/badcases/'+doc.traceId;
  const {queueId}=await admin(detail),path=queue+'/'+queueId;
  await review(admin,path,failure);expire(db);
  await review(bob,path,{verdict:'pass',note:'disagree'});
  await admin(detail+'/review',{queueId},409);
  expire(db);
  await bob(detail+'/review',{queueId},403);
  const fresh=await admin(detail+'/review',{queueId});
  assert.notEqual(fresh.id,queueId);
  assert.equal((await admin(detail)).state,'pending');
  await admin(detail+'/review',{queueId},409);
  assert.equal(db.prepare("SELECT count(*) n FROM review_decisions WHERE queue_id=? AND status='confirmed'").get(queueId).n,2);
  assert.equal((await bob(queue+'/'+fresh.id)).independent,false);
}));

test('removing the human rule invalidates the previously verified comparison',()=>run(async(db,admin,bob)=>{
  const doc=make(),detail='/badcases/'+doc.traceId;
  await admin('/traces',doc);
  const path=queue+'/'+(await admin(detail)).queueId;
  await review(admin,path,failure);expire(db);
  await review(bob,path,{verdict:'fail',note:'location missing'});expire(db);
  for(const trial of [1,2,3])await admin('/traces',make('2.0.0','River at noon',{start:Date.now()-50,trial}));
  const verified=await admin(detail);
  assert.equal(verified.state,'verified');
  db.prepare('DELETE FROM dataset_items WHERE id=?').run(verified.regressionId);
  const invalidated=await admin(detail);
  assert.equal(invalidated.state,'inconclusive');
  assert.equal(invalidated.attempts.length,0);
  assert.equal(invalidated.regressionId,null);
}));

test('a declared panel size governs diagnostics and regression without relying on cohort names',()=>run(async(db,admin,bob)=>{
  const t=Date.now()-8000,original=make('1.0.0','noon',{start:t,repeat:2,cohort:'alpha'});
  const detail='/badcases/'+original.traceId;
  await admin('/traces',original);
  const path=queue+'/'+(await admin(detail)).queueId;
  await review(admin,path,failure);expire(db);
  await review(bob,path,{verdict:'fail',note:'missing location'});expire(db);
  const send=(trial,repeat,cohort='violet',status=200)=>admin('/traces',make('2.0.0','River at noon',
    {trial,repeat,cohort,start:t+100+trial}),status);
  await send(2,2);
  assert.equal((await admin('/diagnostics')).sessions.every(s=>!s.panelComplete),true);
  assert.equal((await admin(detail)).state,'waiting');
  await send(1,4,'violet',409);
  await send(3,undefined,'violet',409);
  await send(1,2);
  const violet=(await admin('/diagnostics')).sessions.filter(s=>s.cohort==='violet');
  assert.equal(violet.length,2);
  assert.ok(violet.every(s=>s.panelComplete&&s.repeat===2));
  assert.equal((await admin(detail)).state,'verified');
  await send(1,1,'amber');
  assert.equal((await admin(detail)).state,'inconclusive');
  for (const repeat of [0,false,1.5,'2',101])await send(1,repeat,'wrong',400);
  await send(4,2,'wrong',400);
}));

test('user-defined criteria, scalar scores and rubric validation stay independent of the example',()=>run(async(db,admin)=>{
  const doc=make('2.0.0','River at noon',{rule:false});
  const check=doc.spans.find(n=>n.attributes?.stage==='assessment').output.checks[0];
  Object.assign(check,{id:'address',dimension:'路线覆盖率',category:'safety',passed:false});
  await admin('/traces',doc);
  const result=await admin('/badcases/'+doc.traceId);
  assert.ok(result.flags.includes('safety')&&result.urgent);
  assert.equal(result.report.causes[0].dimension,'路线覆盖率');
  const invalid=make('3.0.0');
  Object.assign(invalid.spans.at(-1).output.checks[0],{dimension:'safety',category:'quality'});
  await admin('/traces',invalid,400);
}));
