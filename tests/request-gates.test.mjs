import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {make,run} from './iteration-support.mjs';
import {request} from '../scripts/test-helpers.mjs';
import {startRequest} from '../app/observability/request-trace.mjs';

function plain(sessionId=randomUUID(),previous,output='one',sent=output) {
  const req=startRequest({sessionId,previous,position:previous?2:1,businessTaskId:'task',
    name:'example',agentId:'example',agentVersion:'1',input:'item'});
  if(sent)req.record('delivery',{output:{status:'sent',text:sent}});
  else req.record('work',{status:'ERROR'});
  return req.finish({status:sent?'OK':'ERROR',output});
}
const path=d=>'/traces/'+d.traceId;
const post=d=>path(d)+'/evaluation';
const grade=(d,requests,scope='request')=>({
  sessionId:d.spans[0].sessionId,scope,requests,receiptId:randomUUID(),evaluator:'external',rubric:'v2',
  max:4,dimensions:[{id:'shape',score:3,threshold:3},{id:'optional',applicable:false}],
  ...(scope==='session'?{}:{model:'review-model',quote:d.spans[0].output}),
});

test('sealed requests distinguish delivery, late session grades and missing layers without changing triage',()=>run(async(db,api)=>{
  const a=plain(),session=a.spans[0].sessionId,b=plain(session,a.spans[0],'two');
  const {requests:r}=await api('/traces',a);
  const old=await api('/badcases/'+a.traceId);
  assert.deepEqual(old.report.gate,[['L1','passed'],['L2','unknown'],['L3','unknown']]);
  assert.deepEqual(old.report.producerGate,[]);
  const first=(await api(path(a))).evaluation;
  assert.deepEqual(first,old.report.evaluation);
  assert.deepEqual(first.gates.map(g=>g.reason),['rules_checked','missing_judge','not_scheduled']);
  assert.equal(first.evidenceHash,r[0].evidenceHash);
  assert.equal(first.session,null);
  const early=grade(a,r,'session');
  await api(post(a),early);
  const {requests:s}=await api('/traces',b);
  assert.equal((await api(path(a))).evaluation.session,null,'a later turn invalidates that snapshot');
  const body=grade(a,[...r,...s],'session');
  body.dimensions[0].score=2;
  for(const requests of [s,[...s,...r],[...r,...r],[...r,{...s[0],evidenceHash:'wrong'}]])
    await api(post(a),{...body,requests},409);
  await api(post(a),{...body,sessionId:'other'},409);
  assert.equal((await api(post(a),body)).duplicate,false);
  assert.equal((await api(post(a),body)).duplicate,true);
  await api(post(b),body,409);
  await api(post(a),{...body,receiptId:'conflict'},409);
  for(const d of [a,b]) {
    const t=await api(path(d)),e=t.evaluation;
    assert.equal(e.session.focusTraceId,a.traceId);
    assert.equal(e.session.status,'failed');
    assert.equal(e.session.turns,2);
    assert.equal(e.gates[1].status,'unknown');
    assert.equal(e.complete,false);
    assert.equal(t.metadata.gates,undefined);
  }
  assert.deepEqual((await api('/traces',a)).requests,r);
  const now=await api('/badcases/'+a.traceId);
  for(const k of ['flags','state','priority','queueId'])assert.deepEqual(now[k],old[k]);
  assert.equal(now.report.business,old.report.business);
  assert.equal((await api(path(a))).analysis.business,'unknown');
  db.prepare('DELETE FROM traces WHERE trace_id=?').run(a.traceId);
  assert.equal((await api(path(b))).evaluation.session,null);
}));

test('only a bound scored quote can close L2 and an independent complete panel closes L3',()=>run(async(db,api)=>{
  const d=make('1.0.0','River',{gates:[],repeat:2});
  const {requests}=await api('/traces',d);
  const body=grade(d,requests);
  const get=async()=> (await api(path(d))).evaluation;
  for(const fields of [{model:null},{quote:'not in output'},{quote:''},{max:1},{dimensions:[]},{dimensions:[null]},
    {dimensions:body.dimensions.slice(1)},{dimensions:[body.dimensions[0],body.dimensions[0]]},
    {dimensions:[{id:'test',score:null,threshold:1}]},{evaluator:'Bearer sample-credential'},{scope:'unknown'}])
    await api(post(d),{...body,...fields},400);
  await api(post(d),body);
  await api(post(d),{...body,dimensions:[{id:'x',score:0,threshold:1}]},409);
  const pending=await get();
  assert.equal(pending.complete,false);
  assert.deepEqual(pending.gates.map(g=>g.status),['passed','passed','unknown']);
  assert.equal(pending.gates[2].missing,1);
  const next=make('1.0.0','River',{gates:[],repeat:2,trial:2});
  const other=await api('/traces',next);
  await api(post(next),{...grade(next,other.requests),receiptId:body.receiptId},409);
  const result=await get();
  assert.equal(result.complete,true);
  assert.equal(result.admission,'diagnostic_only');
  assert.equal(result.gates[2].trials,2);
  assert.deepEqual(result.gates.map(g=>g.status),['passed','passed','passed']);
  assert.equal((await api(path(next))).evaluation.complete,false,'L2 cannot leak to the next trial');
  const fail=grade(next,other.requests);
  fail.dimensions[0].score=0;
  await api(post(next),fail);
  assert.equal((await api(path(next))).evaluation.gates[1].status,'failed');
  assert.equal((await api('/badcases/'+next.traceId)).report.business,'passed','import is diagnostic only');
}));

test('execution errors and unverified deliveries cannot produce a judge pass',()=>run(async(db,api)=>{
  for(const d of [plain(undefined,null,null,null),plain(undefined,null,'one','other'),plain(undefined,null,'[REDACTED]')]){
    const {requests}=await api('/traces',d);
    await api(post(d),grade(d,requests),400);
    const {evaluation:e}=await api(path(d));
    assert.notEqual(e.gates[0].status,'passed');
    assert.equal(e.gates[1].reason,'unverified_delivery');
    assert.equal(e.complete,false);
  }
}));

test('claims alone, single trials, mixed contexts and recycled executions cannot fill missing evidence',()=>run(async(db,api)=>{
  const d=make('0.9.0','River',{repeat:1,gates:[{layer:'L1',status:'pass'},{layer:'L1',status:'pass'},
    {layer:'L2',status:'pass'},{layer:'L3',status:'pass'}]});
  const {requests}=await api('/traces',d);
  const view=async()=> (await api(path(d))).evaluation;
  assert.deepEqual((await view()).gates.map(g=>g.reason),['duplicate_claim','missing_judge','single_trial']);
  const receipt=grade(d,requests);
  receipt.dimensions[0].score=0;
  await api(post(d),receipt);
  const conflict=(await view()).gates[1];
  assert.equal(conflict.reason,'disagreement');assert.equal(conflict.reported,'passed');
  assert.equal(conflict.status,'unknown');assert.equal(conflict.observed,'failed');
  for(const [version,extra,reason] of [['1.0.0',{generationReceipt:'same'},'duplicate_receipt'],
    ['2.0.0',{input:'changed'},'mixed_conditions']]) {
    const sample=make(version,'River',{repeat:2,generationReceipt:'same'});
    await api('/traces',sample);
    await api('/traces',make(version,'River',{repeat:2,trial:2,...extra}));
    const l3=(await api(path(sample))).evaluation.gates[2];
    assert.equal(l3.reason,reason);assert.equal(l3.measured,false);
  }
}));

test('scoped uploads are owner-bound, redacted and write-only',()=>run(async(db,admin,bob,alice,url)=>{
  const client=async scopes=>{
    const {secret:token}=await admin('/keys',{name:'writer',scopes});
    return (p,body,status)=>request(url,'/api/v1'+p,{token,body,status,method:body?'POST':'GET'});
  };
  const key=await client(['traces:write']),other=await client(['traces:write']),reader=await client(['read']);
  const d=plain(),{requests}=await key('/traces',d);
  const body=grade(d,requests);
  await bob(post(d),body,403);await alice(post(d),body,403);
  await other(post(d),{...body,ownerId:'admin'},404);
  await reader(post(d),body,403);
  await key(path(d),undefined,403);
  assert.equal((await key(post(d),body)).duplicate,false);
  assert.equal((await admin(path(d))).evaluation.gates[1].receipt.receiptId,body.receiptId);
  db.prepare('DELETE FROM traces WHERE trace_id=?').run(d.traceId);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM evaluation_receipts').get().n,0);
}));
