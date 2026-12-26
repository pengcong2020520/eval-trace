import test from 'node:test';
import assert from 'node:assert/strict';
import {run,make,confirm} from './iteration-support.mjs';
import {note,selection} from './study-support.mjs';

test('automatic local experiment is isolated, idempotent, rule bound and never a delivery',()=>run(async(db,api,bob,alice)=>{
  const doc=note();
  const path='/studies/'+doc.traceId;
  await api('/traces',doc);await api('/traces',doc);
  await bob(path,null,403);await alice(path,null,403);
  const list=await api(path),[plan]=list.plans;
  const [trial]=list.results;
  assert.equal(list.results.length,1);
  assert.equal(trial.status,'locally_fixed');
  assert.equal(trial.before.text,'noon');assert.equal(trial.after.text,'River\nnoon');
  assert.equal(trial.externalCalls,0);assert.equal(trial.admission,'diagnostic_only');
  assert.deepEqual(trial.fixed,['facts']);assert.deepEqual(trial.steps.map(s=>s.stage),['record','assemble']);
  const change={spanId:plan.spanId,etag:plan.etag,set:{limit:2}};
  assert.equal((await api(path,{binding:list.binding,change})).id,trial.id);
  await api(path,{binding:list.binding,change:{...change,set:{limit:2,other:1}}},400);
  await api(path,{binding:list.binding,change:{...change,spanId:'fake'}},409);
  await api(path,{binding:list.binding,change:{...change,etag:'wrong'}},409);
  assert.equal((await api('/badcases/'+doc.traceId)).state,'pending');
  assert.equal((await api('/badcases/'+doc.traceId)).output,'noon');
  await confirm(db,api,bob,doc);
  await api(path,{binding:list.binding,change},409);
  const fresh=await api(path);
  assert.equal(fresh.results[0].fixed.length,2);
  assert.equal((await api('/badcases/'+doc.traceId)).state,'waiting');
  assert.equal(db.prepare('SELECT count(*) n FROM traces').get().n,1);
}));

test('downstream re-execution exposes new regressions and rejects an ambiguous or stale rendering',()=>run(async(db,api)=>{
  for(const [i,result] of ['regressed','baseline_mismatch','opaque_assembly'].entries()){
    const d=i===2?make('3.0.0'):note((i+1)+'.0.0');
    if(i===0)d.spans.at(-1).output.checks.push({id:'other',label:'counterexample',dimension:'quality',passed:true,
      rule:{kind:'avoid',value:'River'}});
    if(i===1)d.spans.find(s=>s.name==='assemble').input.parts.push({text:'Not the logged answer'});
    await api('/traces',d);
    const [trial]=(await api('/studies/'+d.traceId)).results;
    assert.equal(trial.reason??trial.status,result);
    if(!i)assert.deepEqual(trial.regressions,['other']);
  }
}));

test('an affected writer is not frozen and an unreferenced record cannot manufacture a fix',()=>run(async(db,api)=>{
  for(const scenario of ['dependent','unreferenced','fixed']){
    const doc=note('1.0.0',{text:'noon!',suffix:'!',example:scenario});
    const step=name=>doc.spans.find(s=>s.name===name);
    if(scenario==='dependent')step('generate').input={recordId:step('record').spanId};
    if(scenario==='unreferenced')step('assemble').input.parts=[{text:'noon!'}];
    await api('/traces',doc);
    const [trial]=(await api('/studies/'+doc.traceId)).results;
    if(scenario==='fixed')assert.equal(trial.frozenWriter,true);
    else {
      assert.equal(trial.reason,scenario==='dependent'?'model_required':'missing_link');
      assert.equal(trial.after,undefined);
    }
  }
}));

test('selection replays retrieval and compose steps but stops at a model boundary',()=>run(async(db,api)=>{
  for(const opaque of [false,true]){
    const doc=selection(opaque);
    await api('/traces',doc);
    const [t]=(await api('/studies/'+doc.traceId)).results;
    assert.equal(t.externalCalls,0);assert.deepEqual(t.added,['z']);
    if(opaque){
      assert.equal(t.reason,'model_required');assert.equal(t.after,undefined);
    }else{
      assert.equal(t.after.text,'Y\nZ');assert.equal(t.status,'locally_fixed');
      assert.deepEqual(t.steps.map(s=>s.stage),['select','context','generate','assemble']);
    }
  }
}));
