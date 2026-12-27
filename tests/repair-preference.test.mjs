import assert from 'node:assert/strict';
import test from 'node:test';
import {run,review,queue,confirm,expire} from './iteration-support.mjs';
import {guard,corrected} from './repair-support.mjs';
import {note,selection} from './study-support.mjs';

test('a matching control must exercise the patch under comparable checks',()=>run(async(db,api,bob)=>{
  const doc=note(),path='/repairs/'+doc.traceId;
  const same=guard('no-op');
  same.spans.find(n=>n.name==='record').input.items.shift();
  const unrelated=guard('different-policy');
  unrelated.spans.at(-1).attributes.version='v2';
  for(const item of [doc,same,unrelated])await api('/traces',item);
  await confirm(db,api,bob,doc,corrected);
  const [t]=(await api(path)).trials;
  assert.deepEqual(t.controlAudit,{total:2,unchanged:1,unverified:1,duplicate:0,exposed:0});
  assert.equal(t.controls,0);assert.ok(t.blockers.includes('needs_control'));
  assert.equal(t.status,'blocked');
  await api('/traces',guard());
  const [updated]=(await api(path)).trials;
  assert.equal(updated.controls,1);
  assert.equal(updated.status,'ready_for_review');
}));

test('a control changing another parameter cannot validate an isolated patch',()=>run(async(db,api)=>{
  const doc=note(),other=guard();
  other.spans.find(n=>n.name==='record').input.separator=' ';
  await api('/traces',other);
  await api('/traces',doc);
  const [t]=(await api('/repairs/'+doc.traceId)).trials;
  assert.equal(t.rows[1].reason,'different_transform');
  assert.equal(t.controls,0);
}));

test('a wider selection window and earlier deduplication are separate experiments',()=>run(async(db,api)=>{
  const doc=selection();
  await api('/traces',doc);
  const {trials}=await api('/repairs/'+doc.traceId);
  assert.deepEqual(trials.map(t=>[t.patch.field,t.patch.to]),[['deduplicate','first'],['limit',3]]);
  assert.ok(trials.every(t=>t.rows[0].variant==='Y\nZ'));
  const study=await api('/studies/'+doc.traceId),pick=study.plans.find(p=>p.operator==='select');
  const change={spanId:pick.spanId,etag:pick.etag,set:{limit:3,deduplicate:'first'}};
  await api('/studies/'+doc.traceId,{binding:study.binding,change},400);
  assert.equal((await api('/badcases/'+doc.traceId)).output,'Y');
}));

test('unsent variants use the sealed history, two blind choices and undo without scoring the trace',()=>run(async(db,api,bob)=>{
  const doc=note(),path='/repairs/'+doc.traceId;
  await api('/traces',doc);
  const original=await api(path);
  const form={binding:original.binding,compare:original.trials[0].id};
  await bob(path,form,403);
  await api(path,{...form,text:'injected'},400);
  await api(path,{...form,compare:'forged'},409);
  assert.equal((await api(path,form)).trials[0].preference,'pending');
  await api(path,form);
  const pairs=db.prepare("SELECT * FROM review_queue WHERE kind='pairwise'").all();
  assert.equal(pairs.length,1);
  const item=queue+'/'+pairs[0].id;
  const payload=await api(item);
  assert.deepEqual(payload.messages,[{role:'user',content:'When does River open?'}]);
  assert.deepEqual([...payload.outputs].sort(),['River\nnoon','noon']);
  for(const key of ['swap','repairPair','traceId','trialId'])assert.ok(!(key in payload));
  const verdict=payload.outputs[0]==='noon'?'B':'A';
  await review(api,item,{verdict,note:'More complete'});
  await api(item,null,409);expire(db);
  const vote=await review(bob,item,{verdict:'tie',note:'Equivalent'});
  assert.equal((await api(path)).trials[0].preference,'split');
  await bob(item+'/undo',{id:vote.id});
  await review(bob,item,{verdict,note:'Retains the supplied facts'});
  assert.equal((await api(path)).trials[0].preference,'pending');
  expire(db);
  const trial=(await api(path)).trials[0];
  assert.equal(trial.preference,'variant');
  assert.equal(trial.status,'preview');assert.ok(trial.blockers.includes('needs_control'));
  assert.equal(db.prepare("SELECT count(*) n FROM scores WHERE source='human'").get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM dataset_items').get().n,0);
  assert.equal((await api('/badcases/'+doc.traceId)).output,'noon');
  await api('/traces',guard());
  await api(path,form,409);
}));

test('previous blind objections remain blocking after a rule-only fix turns green',()=>run(async(db,api,bob)=>{
  const doc=note(),path='/repairs/'+doc.traceId;
  await api('/traces',doc);
  const first=await api(path);
  await api(path,{binding:first.binding,compare:first.trials[0].id});
  const item=queue+'/'+db.prepare("SELECT id FROM review_queue WHERE kind='pairwise'").get().id;
  for(const reviewer of [api,bob]){
    await review(reviewer,item,{verdict:'tie',note:'No meaningful difference'});expire(db);
  }
  await api('/traces',guard());
  await confirm(db,api,bob,doc,corrected);
  const [t]=(await api(path)).trials;
  assert.equal(t.preference,'tie');assert.equal(t.status,'blocked');
  assert.ok(t.blockers.includes('preference_unresolved'));
  assert.ok(!(await api('/iterations/'+doc.traceId)).actions.includes('adopt'));
}));
