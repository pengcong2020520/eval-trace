import test from 'node:test';
import assert from 'node:assert/strict';
import {runTrialPlan,trialManifest} from '../app/eval/trial-runner.mjs';
import {createApplication} from '../app/server/application.mjs';
import {createReplayProvider} from '../app/runtime/replay-provider.mjs';
import {localTrialApi} from '../app/eval/local-trial-api.mjs';
import {useJudge} from './local-judge-support.mjs';
import {approve,example,response} from './trial-support.mjs';
import {login,request,withApplication} from '../scripts/test-helpers.mjs';

test('the runner isolates histories and seeds, binds both gates, and resumes without re-executing',()=>
  useJudge(async({api,mock})=>{
    const definition=example(),opened=[],asked=[],closed=[],docs=[];
    approve(mock);
    const args={api,definition,onDocument:doc=>docs.push(doc),openSession:slot=>{
      opened.push(slot);
      return {turn:q=>{asked.push(q);return response(q)},close:()=>closed.push(slot)};
    }};
    const result=await runTrialPlan(args);
    assert.equal(result.executed,6);
    assert.equal(result.judged,6);
    assert.equal(result.complete,6);
    assert.equal(result.passed,6);
    assert.deepEqual(result.issues,[]);
    assert.deepEqual(closed,opened);
    for(const key of ['sessionId','seed'])assert.equal(new Set(opened.map(s=>s[key])).size,3);
    assert.equal(new Set(docs.map(d=>d.traceId)).size,6);
    for(const [i,q] of asked.entries()){
      const history=['Keep it short.'];
      if(i%2)history.push('Name the line.',docs[i-1].spans[0].output);
      assert.deepEqual(q.history.map(r=>r.content),history);
      assert.deepEqual(JSON.parse(mock.calls[i].body.messages[1].content).conversation.map(r=>r.content),[...history,q.input]);
      assert.equal(q.previous?.traceId,i%2?docs[i-1].traceId:undefined);
    }
    const trace=await api('/traces/'+docs[1].traceId);
    const l3=trace.evaluation.gates[2];
    assert.equal(l3.planId,result.id);
    assert.deepEqual(l3.samples.map(r=>r.traceId),[docs[1],docs[3],docs[5]].map(d=>d.traceId));
    assert.deepEqual(l3.samples.map(r=>r.seed),opened.map(s=>s.seed));
    assert.equal(new Set(l3.samples.map(r=>r.generationReceipt)).size,3);
    assert.equal(new Set(l3.samples.map(r=>r.judgeReceipt)).size,3);
    assert.equal((await api('/badcases/'+trace.traceId)).diagnosis.stability.status,'all_passed');
    const {sessions}=await api('/diagnostics');
    assert(sessions.length===3&&sessions.every(s=>s.joint==='passed'&&s.l2==='passed'&&
      s.business==='unknown'&&s.requests.every(r=>r.l3==='passed')));
    const retry=await runTrialPlan(args);
    assert.equal(retry.id,result.id);
    assert.equal(retry.executed,0);assert.equal(retry.judged,0);
    assert.deepEqual(retry.results,result.results);
    assert.equal(mock.calls.length,6);assert.equal(opened.length,3);
  }));

test('partial sessions stay unknown, then resume from the actual predecessor and retain mixed outcomes',()=>
  useJudge(async({api,mock})=>{
    const definition=example(),calls=[];
    const run=()=>runTrialPlan({api,definition,openSession:()=>({turn:q=>{
      calls.push(q);
      if(calls.length===2)throw Error('interrupted');
      return response(q);
    }})});
    await assert.rejects(run(),/interrupted/);
    const assigned=await api('/trial-plans',trialManifest(definition));
    const url='/traces/'+assigned.slots[0].requests[0].traceId;
    const first=(await api(url)).evaluation;
    assert.equal(first.gates[1].status,'failed');assert.equal(first.gates[2].reason,'partial_panel');
    assert.equal(first.complete,false);
    approve(mock);
    const result=await run();
    assert.deepEqual(calls[2].history,calls[1].history);
    assert.equal(result.executed,5);assert.equal(result.complete,6);assert.equal(result.passed,3);
    const mixed=(await api(url)).evaluation;
    assert.equal(mixed.gates[2].reason,'unstable');
    assert.equal(mixed.gates[2].status,'failed');
    assert.equal(mixed.complete,true);
    assert.equal(mock.calls.length,6);
  }));

test('missing local grades can be recovered without changing a sealed answer or importing a vote',()=>
  useJudge(async({api,mock})=>{
    const definition=example();
    definition.scenarios[0].inputs=['One turn'];
    const before=await runTrialPlan({definition,openSession:()=>({turn:response}),
      api:async(path,body)=>{
        if(path.endsWith('/judge'))throw Object.assign(Error(),{status:502,code:'INVALID_JUDGE_BALLOT'});
        return api(path,body);
      }});
    assert.equal(before.issues.length,3);assert.equal(before.complete,0);
    assert(before.results.every(r=>r.gates[2].reason==='missing_local_judge'));
    const row=before.results[0];
    await api('/traces/'+row.traceId+'/evaluation',{scope:'request',requests:[row],sessionId:row.sessionId},409);
    const after=await runTrialPlan({definition,api,openSession:()=>assert.fail('rerolled')});
    assert.equal(after.complete,3);assert.equal(after.judged,3);assert.equal(after.passed,0);
    assert(after.results.every(r=>r.gates[2].reason==='all_failed'));
    assert.equal(mock.calls.length,3);
  }));

test('a reused generation, missing delivery or changed sampling condition cannot close a panel',()=>
  useJudge(async({api,mock})=>{
    approve(mock);
    for(const [options,reason] of [[{receipt:'same'},'duplicate_receipt'],[{seed:-1},'mixed_conditions'],
      [{modelRevision:'other-build'},'mixed_conditions'],[{receipt:undefined},'missing_receipt'],
      [{failed:true},'unverified_delivery']]){
      const definition=example();
      definition.scenarios[0].inputs=['One turn'];
      const outcome=await runTrialPlan({api,definition,openSession:()=>({turn:q=>response(q,options)})});
      assert.equal(outcome.complete,0);assert.equal(outcome.passed,0);
      assert(outcome.results.every(r=>r.gates[2].reason===reason),JSON.stringify(outcome.results.map(r=>r.gates)));
      assert.equal(outcome.judged,options.failed?0:3);
      const {sessions}=await api('/diagnostics');
      assert(sessions.every(s=>s.joint==='unknown'));
    }
  }));

test('plans precede observations, belong to authenticated operators and cannot change mid-run',()=>
  useJudge(async({api,baseUrl})=>{
    const definition=example(),manifest=trialManifest(definition);
    const loginUser=await login(baseUrl);
    await request(baseUrl,'/api/v1/trial-plans',{token:loginUser.token,method:'POST',body:manifest,status:403});
    for(const changes of [{repeat:1},{repeat:2.4},{ownerId:'another'},{scenarios:[...manifest.scenarios,...manifest.scenarios]}])
      await api('/trial-plans',{...manifest,...changes},400);
    const assigned=await api('/trial-plans',manifest);
    assert.equal(JSON.stringify(assigned).includes('Name the line.'),false);
    await api('/trial-plans',{...manifest,repeat:4},409);
    await api('/trial-plans',{...manifest,revision:'later'},409);
    await api('/trial-plans',{...manifest,conditionDigest:'b'.repeat(64)},409);
    const originals=[];
    await assert.rejects(runTrialPlan({definition,api,openSession:()=>({turn:response}),
      onDocument:doc=>{originals.push(doc);throw Error('hold')}}),/hold/);
    for(const mutate of [
      r=>r.input+='extra',r=>r.agentHash='other',r=>r.sessionId='other',r=>r.metadata.requestTrace.total++,
      (r,e)=>e.seed++,(r,e)=>e.trial++,(r,e)=>e.initialHistory=[],
      (r,e)=>delete e.planId,(r,e)=>e.eligible=false,(r,e)=>e.judgeDigest='other',
    ]){
      const doc=structuredClone(originals[0]),root=doc.spans[0];
      mutate(root,root.metadata.requestTrace.evaluation);
      await api('/traces',doc,409);
    }
    assert.equal((await api('/traces',originals[0])).requests.length,1);
  }));

test('a trial plan requires a configured local judge',()=>withApplication(async({baseUrl})=>{
  const {token}=await login(baseUrl,'admin');
  await request(baseUrl,'/api/v1/trial-plans',{token,method:'POST',body:trialManifest(example()),status:409});
}));

test('a server restart preserves the plan and missing work, with no credentials in the result',()=>
  useJudge(async({app,baseUrl,dataDir,mock,profile})=>{
    const definition=example();
    definition.repeat=2;
    const client=async url=>{
      const {token}=await login(url,'admin');
      const api=localTrialApi({port:Number(new URL(url).port),token});
      await assert.rejects(api('https://example.invalid'),/INVALID_TRIAL_ENDPOINT/);
      return {api,token};
    };
    const initial=await client(baseUrl);
    const interrupted=new AbortController();
    const execution={definition,openSession:()=>({turn:response})};
    approve(mock);
    await assert.rejects(runTrialPlan({...execution,api:initial.api,signal:interrupted.signal,
      onEvent:e=>{if(e.type==='sealed')interrupted.abort()}}),{name:'AbortError'});
    assert.equal(mock.calls.length,1);
    const {id}=await initial.api('/trial-plans',trialManifest(definition));
    await app.close();
    const provider=await createReplayProvider();
    const restarted=await createApplication({dataDir,provider,localJudge:profile});
    try {
      await restarted.listen(0);
      const {api,token}=await client(restarted.baseUrl);
      const result=await runTrialPlan({...execution,api});
      assert.equal(result.id,id);
      assert.equal(result.executed,3);
      assert.equal(result.judged,3);
      assert.equal(result.passed,4);
      assert.equal(mock.calls.length,4);
      for(const value of [token,initial.token])assert(!JSON.stringify([result,mock.calls]).includes(value));
    } finally {await restarted.close()}
  }));

test('a conflicting L3 claim stays unverified in both the request and diagnostics',()=>
  useJudge(async({api,mock})=>{
    const definition=example();
    definition.scenarios[0].inputs=['Title'];
    approve(mock);
    const result=await runTrialPlan({api,definition,openSession:()=>({turn:q=>{
      const doc=response(q);
      doc.spans[0].metadata.gates=[{layer:'L3',status:'failed'}];
      return doc;
    }})});
    assert.equal(result.complete,0);
    assert(result.results.every(r=>r.gates[2].reason==='disagreement'));
    assert((await api('/diagnostics')).sessions.every(s=>s.requests[0].l3==='unknown'));
  }));
