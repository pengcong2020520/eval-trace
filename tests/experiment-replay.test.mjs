import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as tick } from 'node:timers/promises';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { DEMO_ASSERTIONS, DEMO_PROMPT, DEMO_SCENARIO } from '../app/eval/scenario.mjs';
import { digest } from '../app/eval/validation.mjs';
import { make } from './iteration-support.mjs';

async function client(baseUrl) {
  const {token}=await login(baseUrl,'admin');
  return (path,body,status=200,method=body?'POST':'GET')=>
    request(baseUrl,path==='/v1/traces'?path:'/api/v1'+path,{method,body,token,status});
}
const user=content=>({role:'user',content});
const assistant=content=>({role:'assistant',content});
const dialogue=city=>[user('只讨论'+city+'。'),assistant('好的。'),user(DEMO_PROMPT)];
const stringValue=value=>({stringValue:JSON.stringify(value)});
const traceId='8'.repeat(32),spanId='a'.repeat(16);
const otlp=(input,output)=>({resourceSpans:[{scopeSpans:[{spans:[{traceId,spanId,name:'chat',attributes:[
  {key:'gen_ai.input.messages',value:input},{key:'gen_ai.output.messages',value:output},
]}]}]}]});

async function runSnapshot(api,base) {
  const version=await api(base+'/versions',{});
  let run=await api('/experiments',{action:'run',versionId:version.id});
  const deadline=Date.now()+15000;
  while(run.status==='running'&&Date.now()<deadline) {
    await tick(25);
    run=await api('/experiments/'+run.id);
  }
  assert.equal(run.status,'completed',JSON.stringify(run.summary));
  return run;
}

test('OTLP arrays, typed text parts and HTTP transcripts preserve the question and just the delivered answer',async()=>{
  await withApplication(async({baseUrl})=>{
    const api=await client(baseUrl);
    const base='/datasets/'+(await api('/datasets',{name:'chat'})).id;
    const messages=dialogue('南京');
    const output=[assistant('原回答')];
    await api('/v1/traces',otlp(stringValue(messages),stringValue(output)));
    const item=await api(base+'/items/from-trace',{traceId,spanId,itemKey:'otlp'});
    assert.deepEqual(item.input,{messages});
    assert.equal(item.expected.failedOutput,'原回答');
    const edited=await api(base+'/items/'+item.id,{expected:{...item.expected,correctedOutput:'正确回答'},
      assertions:{mustExclude:['原回答']}},200,'PATCH');
    assert.equal(edited.tddStatus,'verified_red_green');

    const any=value=>Array.isArray(value)?{arrayValue:{values:value.map(any)}}:
      typeof value==='string'?{stringValue:value}:{kvlistValue:{values:Object.entries(value).map(([key,v])=>({key,value:any(v)}))}};
    const parts=(role,text)=>({role,parts:[{type:'text',content:text}]});
    await api('/v1/traces',otlp(any(messages.map(m=>parts(m.role,m.content))),any([parts('assistant','原回答')])));
    const typed=await api(base+'/items/from-trace',{traceId,itemKey:'typed'});
    assert.deepEqual(typed.input,item.input);
    assert.equal(typed.expected.failedOutput,item.expected.failedOutput);
    const review='/review/queue/'+(await api('/review/queue',{traceId})).id;
    assert.deepEqual((await api(review)).messages,messages);
    assert.deepEqual((await api(review)).outputs,['原回答']);
    await api('/traces',{traceId:'wrapped',spanId,input:'只讨论南京。',
      output:{messages:[...messages,...output,user('谢谢')],labels:['private-label']}});
    const wrapped=await api(base+'/items/from-trace',{traceId:'wrapped'});
    assert.deepEqual(wrapped.input,item.input);
    assert.equal(wrapped.expected.failedOutput,'原回答');
    await api('/traces',{traceId:'last',spanId,input:DEMO_PROMPT,output:{messages:[...messages,...output]}});
    const suffix=await api(base+'/items/from-trace',{traceId:'last'});
    assert.deepEqual(suffix.input,item.input);
    assert.equal(suffix.replayable,true);
    await api('/traces',{traceId:'answer-only',spanId,input:messages,output:[...output,user('谢谢')]});
    const answerOnly=await api(base+'/items/from-trace',{traceId:'answer-only'});
    assert.deepEqual(answerOnly.input,item.input);
    assert.equal(answerOnly.expected.failedOutput,'原回答');
    await api('/traces',{traceId:'ambiguous',spanId,input:'different prompt',output:{messages:[...messages,...output]}});
    assert.equal((await api(base+'/items/from-trace',{traceId:'ambiguous'})).replayable,false);
  });
});

test('sealed request roots use the same prior deliveries and initial history in review and in the frozen input',async()=>{
  await withApplication(async({baseUrl})=>{
    const api=await client(baseUrl);
    const base='/datasets/'+(await api('/datasets',{name:'linked requests'})).id;
    const sessionId='store-session',initialHistory=[user('Use local time'),assistant('Okay')];
    const first=make('1.0.0','River opens at noon',{sessionId,total:2,generated:'wrong draft'});
    const next=make('1.0.0','noon',{sessionId,previous:first.spans[0],input:'Repeat please',output:'unconfirmed'});
    for(const request of [first,next]) {
      request.spans[0].metadata.requestTrace.evaluation.initialHistory=initialHistory;
      await api('/traces',request);
    }
    const messages=[...initialHistory,user('When does River open?'),assistant('River opens at noon'),user('Repeat please')];
    for(const spanId of [undefined,next.spans[0].spanId]) {
      const source={traceId:next.traceId,spanId};
      const example=await api(base+'/items/from-trace',source);
      assert.deepEqual(example.input,{messages});
      assert.equal(example.expected.failedOutput,'noon');
      const {id}=await api('/review/queue',source);
      const review=await api('/review/queue/'+id);
      assert.deepEqual(review.messages,messages);
      assert.deepEqual(review.outputs,['noon']);
      assert.equal(review.agentId,undefined);
    }
    const unsafe=make('1.0.0','noon',{trial:2,input:{text:'read',attachments:[{path:'inputs/uploads/missing.txt'}]}});
    await api('/traces',unsafe);
    assert.equal((await api(base+'/items/from-trace',{traceId:unsafe.traceId})).replayable,false);
  });
});

test('same last question reaches the actual replay endpoint with different role histories and cannot hit a single-turn tape',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'eval-history-'));
  const requests=[];
  const provider=createReplayProvider({fetchImpl(url,options){
    assert.equal(new URL(url).hostname,'127.0.0.1');
    requests.push(JSON.parse(options.body));
    return fetch(url,options);
  }});
  const app=createApplication({dataDir,provider});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  await app.listen(0);
  const api=await client(app.baseUrl);
  const base='/datasets/'+(await api('/datasets',{name:'same last question'})).id;
  const inputs={north:{messages:dialogue('北京')},south:{messages:dialogue('广州')},single:DEMO_PROMPT};
  for(const [itemKey,input] of Object.entries(inputs))await api(base+'/items',{itemKey,input,assertions:DEMO_ASSERTIONS});
  const run=await runSnapshot(api,base);
  const sent=requests.map(r=>r.input.map(({role,content})=>({role,content:content[0].text})));
  for(const messages of [inputs.north.messages,inputs.south.messages,[user(DEMO_PROMPT)]]) {
    assert.ok(sent.some(input=>JSON.stringify(input)===JSON.stringify(messages)),JSON.stringify(sent));
  }
  assert.equal(run.summary.passed,1);
  assert.equal(run.summary.samples,3);
  assert.equal(run.summary.validSamples,1,'a missing recording cannot be scored as a measured answer');
  assert.equal(run.provenance,'replay-fixture');
  assert.equal(run.config.admission,'diagnostic_only');
  for(const item of run.items) {
    assert.equal(item.passed,item.id==='single'?true:null);
    assert.deepEqual(item.reasons,item.id==='single'?[]:['REPLAY_TAPE_MISSING']);
    assert.equal(item.inputHash,digest(inputs[item.id]));
    const trace=await api('/traces/'+item.traceId);
    assert.deepEqual(trace.input,inputs[item.id]);
    if (item.id==='single') assert.equal(trace.scores[0].value,1);
    else {
      assert.deepEqual(trace.scores,[],'missing tapes must never publish an observed L1 score');
      assert.equal(trace.status,'error');
    }
  }
});

test('lossy inputs block the whole frozen run before dispatch and review cannot launder a missing attachment',async()=>{
  await withApplication(async({baseUrl})=>{
    const api=await client(baseUrl);
    const missing={path:'inputs/uploads/private.txt',sha256:'1'.repeat(64)};
    for(const input of [
      {text:DEMO_PROMPT,messages:dialogue('北京')},
      {role:'system',content:'not a prompt',messages:dialogue('北京')},
      {messages:[user('first'),{role:'tool',content:'tool result'},user(DEMO_PROMPT)]},
      {messages:[user(DEMO_PROMPT),assistant('already answered')]},
      {messages:[user([{type:'image',url:'hidden-image'}]),user(DEMO_PROMPT)]},
      {messages:[{...user('question'),attachments:[missing]},user(DEMO_PROMPT)]},
      {text:DEMO_PROMPT,attachments:[missing]},
    ]) {
      const base='/datasets/'+(await api('/datasets',{name:'lossy'})).id;
      await api(base+'/items',{input:DEMO_PROMPT,assertions:DEMO_ASSERTIONS});
      await api(base+'/items',{input,assertions:DEMO_ASSERTIONS});
      const version=await api(base+'/versions',{});
      assert.match((await api('/experiments',{action:'run',versionId:version.id},400)).code,/NOT_REPLAYABLE/);
    }
    await api('/traces',{traceId:'incomplete',spanId,input:{text:DEMO_PROMPT,attachments:[missing]},output:'wrong'});
    const item='/review/queue/'+(await api('/review/queue',{traceId:'incomplete'})).id;
    const {binding,revision}=await api(item);
    const decision=await api(item+'/submit',{binding,revision,fields:{verdict:'fail',failureId:'F1',note:'wrong',check:'include',
      phrase:'correct',correctedOutput:'correct'}});
    assert.equal(decision.tdd.passed,true);
    const ds=(await api('/datasets?kind=regression')).items[0];
    assert.equal((await api('/datasets/'+ds.id+'/items')).items[0].replayable,false);
    assert.equal((await api('/experiments')).total,0);
    assert.equal((await api('/traces?source=runtime')).total,0);
  });
});

test('the existing replay example still executes every requested revision with its original file',async()=>{
  await withApplication(async({baseUrl})=>{
    const api=await client(baseUrl);
    const {regressionExample,...input}=DEMO_SCENARIO;
    const base='/datasets/'+(await api('/datasets',{name:'editor example'})).id;
    await api(base+'/items',{itemKey:'example',input,assertions:regressionExample.assertions});
    const first=await runSnapshot(api,base),second=await runSnapshot(api,base);
    for (const run of [first,second]) {
      assert.equal(run.summary.passed,1,JSON.stringify(run.items));
      assert.equal(run.summary.validSamples,1);
      assert.deepEqual(run.items[0].reasons,[]);
      assert.equal(run.items[0].inputHash,digest(input));
    }
    const query='?baseline='+first.id+'&candidate='+second.id;
    const pair=await api('/experiments/compare'+query);
    assert.equal(pair.buckets.passing,1);
    const detail=await api('/experiments/compare/case'+query+'&itemKey=example');
    assert.deepEqual(detail.candidate[0].result.revisionHistory,[input.revision]);
    assert.equal(detail.candidate[0].result.inputBindingSha256,digest(input));
  });
});

test('blind chat extraction never promotes a hidden role, a masked prompt or an earlier answer',async()=>{
  await withApplication(async({baseUrl})=>{
    const api=await client(baseUrl);
    const base='/datasets/'+(await api('/datasets',{name:'visible only'})).id;
    const messages=[user('First?'),assistant('Previous reply'),user('Second?')];
    await api('/traces',{traceId:'silent-turn',spanId,input:{messages},output:{messages}});
    const silent=await api(base+'/items/from-trace',{traceId:'silent-turn'});
    assert.equal(silent.expected.failedOutput,'');
    assert.deepEqual(silent.input,{messages});
    const review=await api('/review/queue/'+(await api('/review/queue',{traceId:'silent-turn'})).id);
    assert.deepEqual(review.messages,messages);
    assert.deepEqual(review.noReply,[true]);
    await api('/traces',{traceId:'hidden',spanId,input:{role:'system',content:'private instruction'},output:'reply'});
    await api('/review/queue',{traceId:'hidden'},422);
    await api('/traces',{traceId:'hidden-output',spanId,input:'Question',output:{role:'tool',content:'private response'}});
    await api('/review/queue',{traceId:'hidden-output'},422);
    await api('/v1/traces',otlp(stringValue([user('Contact example@example.test'),assistant('OK'),user('Remind me')]),
      stringValue([assistant('wrong')])));
    const masked=await api(base+'/items/from-trace',{traceId,spanId});
    assert.equal(masked.replayable,false);
    assert.doesNotMatch(JSON.stringify(masked),/example@example/);
    const material=await api('/review/queue/'+(await api('/review/queue',{traceId})).id);
    assert.doesNotMatch(JSON.stringify(material),/example@example/);
    assert.equal(material.messages[0].content,'Contact [REDACTED]');
  });
});
