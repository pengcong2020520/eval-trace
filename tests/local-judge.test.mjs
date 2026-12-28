import test from 'node:test';
import assert from 'node:assert/strict';
import {startRequest} from '../app/observability/request-trace.mjs';
import {login,request,withApplication} from '../scripts/test-helpers.mjs';
import {localJudgeProfile} from '../app/eval/local-judge.mjs';
import {useJudge,fixture,text} from './local-judge-support.mjs';

test('only a model call bound to a sealed delivery can mint local evidence, once',()=>useJudge(async({api,save,mock,profile})=>{
  const a=await save(),b=await save(fixture({previous:a.doc.spans[0],input:'why?'}));
  const before=await api(b.url);
  const [one,two]=await Promise.all([b.judge(),b.judge()]);
  assert.deepEqual(one.receipt,two.receipt);
  assert.notEqual(one.duplicate,two.duplicate);
  assert.equal((await b.judge()).duplicate,true);
  const {receipt:r}=one;
  assert.equal(mock.calls.length,1);assert.equal(mock.calls[0].auth,undefined);
  assert.equal(r.model,profile.model);assert.equal(r.capture.digest,localJudgeProfile(profile).digest);
  assert.equal(r.capture.revision,profile.revision);assert.equal(r.status,'failed');
  assert.deepEqual(r.checks.map(c=>[c.quote,c.score,c.threshold,c.passed]),[
    ['Second answer.',3,3,true],['First line.',1,2,false]]);
  assert.equal(r.spanId,b.doc.spans.at(-1).spanId);
  const payload=JSON.parse(mock.calls[0].body.messages[1].content);
  assert.deepEqual(payload.conversation.map(m=>m.content),['Which line?',text,'why?']);
  assert(!JSON.stringify(payload).includes('do not grade'));
  await a.judge();
  assert.deepEqual(JSON.parse(mock.calls[1].body.messages[1].content).conversation.map(m=>m.content),['Which line?']);
  const after=await api(b.url);
  assert.deepEqual(after.spans,before.spans);
  assert.equal(after.evaluation.gates[1].status,'failed');
  assert.deepEqual(after.evaluation,(await api('/badcases/'+b.doc.traceId)).report.evaluation);
  assert.equal(after.evaluation.admission,'diagnostic_only');
  assert.equal(after.evaluation.gates[2].measured,false);
}));

test('the client cannot change the upstream, replace a reply or forge a local receipt',()=>useJudge(async({baseUrl,api,save,mock,profile})=>{
  for(const extra of [{port:0},{endpoint:'http://example.invalid'},{model:'remote:cloud'},{dimensions:[]},
    {dimensions:[profile.dimensions[0],profile.dimensions[0]]}])
    assert.throws(()=>localJudgeProfile({...profile,...extra}),/INVALID_LOCAL_JUDGE_PROFILE/);
  const a=await save();
  const {token}=await login(baseUrl,'bob');
  await request(baseUrl,'/api/v1'+a.url+'/judge',{method:'POST',body:a.body,token,status:403});
  await api(a.url+'/judge',{...a.body,text:'preferred'},400);
  await api(a.url+'/judge',{evidenceHash:'stale'},409);
  await (await save(fixture({send:false}))).judge(409);
  await api(a.url+'/evaluation',{requests:a.requests,scope:'request',receiptId:'import',model:'other',max:2,
    evaluator:'local-model',rubric:'any',quote:'First',sessionId:a.doc.spans[0].sessionId,capture:{type:'local-model'},
    dimensions:[{id:'A',score:2,threshold:2,segment:1,comment:'forged'}]});
  const r=(await api(a.url)).evaluation.gates[1].receipt;
  assert.equal(r.capture,undefined);assert.equal(r.checks[0].comment,undefined);
  await a.judge(409);assert.equal(mock.tags,0);
}));

test('missing, truncated, ungrounded, masked and recycled ballots fail closed',()=>useJudge(async({api,save,mock,profile})=>{
  const a=await save();
  mock.revision='b'.repeat(64);await a.judge(409);mock.revision=profile.revision;
  for(const respond of [
    r=>({...r,done_reason:'length'}),r=>({...r,model:'unexpected'}),r=>({...r,message:{...r.message,content:''}}),
    r=>({...r,eval_count:0}),r=>({...r,message:{...r.message,content:'{}'}}),
    ...[['score',9],['segment',3],['comment','Bearer sample-secret'],['comment','']].map(([k,v])=>r=>{
      const data=JSON.parse(r.message.content);data.d1[k]=v;r.message.content=JSON.stringify(data);return r;
    }),(r,res)=>{res.writeHead(307,{location:'http://127.0.0.1/'});res.end()},
  ]){
    mock.respond=respond;
    await a.judge(502);assert.equal((await api(a.url)).evaluation.gates[1].measured,false);
  }
  mock.respond=r=>{mock.revision='c'.repeat(64);return r};await a.judge(409);mock.revision=profile.revision;
  mock.respond=r=>({...r,created_at:'2026-01-01T01:01:01Z'});
  await a.judge();
  const second=await save();await second.judge(409);
  assert.equal((await api(second.url)).evaluation.gates[1].measured,false);
}));

test('the ballot sees only matching source excerpts on the delivered path and binds initial history',()=>useJudge(async({save,mock})=>{
  const r=startRequest({sessionId:'separate',businessTaskId:'item',name:'test',input:'Which value?'});
  r.record('context',{output:{passages:[{id:'A',text:'discarded'}],evidence:['A']}});
  const context=r.record('context',{output:{passages:[{id:'A',text:'new value'}, {id:'B',text:'not supplied'}],evidence:['A']}});
  const writer=r.record('generate',{input:{context:context.spanId,evidence:['A']},output:{text,
    supporting:[{id:'A',quote:'discarded'},{id:'B',quote:'not supplied'},{id:'A',quote:'new value'}]}});
  const assembly=r.record('assemble',{input:{generationId:writer.spanId},output:{text}});
  r.record('delivery',{input:{assemblyId:assembly.spanId},output:{text,status:'sent'}});
  const initialHistory=[{role:'user',content:'Explain this item.'},{role:'assistant',content:'Which part?'}];
  const doc=r.finish({output:text,total:1,evaluation:{series:'check',caseId:'item',trial:1,repeat:2,cohort:'v',topic:'docs',initialHistory}});
  const {judge}=await save(doc);
  assert.equal((await judge()).receipt.capture.referenceCount,1);
  const packet=JSON.parse(mock.calls[0].body.messages[1].content);
  assert.deepEqual(packet.excerpts,[{id:'A',quote:'new value'}]);
  assert.deepEqual(packet.conversation.slice(0,2),initialHistory);
}));

test('local scoring is off without operator configuration',()=>withApplication(async({baseUrl})=>{
  const {token}=await login(baseUrl,'admin');
  await request(baseUrl,'/api/v1/traces/abc/judge',{method:'POST',body:{},token,status:409});
}));
