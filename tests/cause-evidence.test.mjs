import test from 'node:test';
import assert from 'node:assert/strict';
import {make,run} from './iteration-support.mjs';

test('the first supported divergence and control failures reference different evidence',()=>run(async(db,api,bob)=>{
  const gates=[{layer:'L1',status:'passed',checks:[{id:'facts',passed:true}]},
    {layer:'L2',status:'passed',checks:[{id:'other',passed:true}]}];
  const d=make('1.0.0','noon',{gates,repeat:1});
  d.spans.at(-1).output.checks[0].evidence={refs:['evt','missing']};
  d.spans.find(s=>s.name==='delivery').output.eventId='evt';
  await api('/traces',d);
  const {diagnosis:a}=await api('/badcases/'+d.traceId);
  assert.equal(a.first.stage,'record');assert.equal(a.first.level,'reproduced');
  assert.equal(a.first.spanId,d.spans.find(s=>s.name==='record').spanId);
  assert.equal(a.admission,'diagnostic_only');
  assert.deepEqual(a.controls.map(g=>g.rows[0].reason),['opposite_verdict','not_mapped']);
  assert.deepEqual(a.targets[0].linked,[a.receiptId]);assert.ok(a.targets[0].unbound);
  assert.equal(a.stability.status,'all_failed');
  await bob('/badcases/'+d.traceId,null,403);
}));

test('a failed hypothesis or disconnected attempt cannot be reported as the first proven failure',()=>run(async(db,api)=>{
  const d=make('1.0.0','noon',{rule:false});
  const rec=d.spans.find(s=>s.name==='record');
  Object.assign(rec,{name:'context',attributes:{stage:'context',sequence:2},output:{guidance:'one'}});
  const c=d.spans.at(-1).output.checks[0];
  Object.assign(c,{dimension:'use',passed:false});
  d.spans.find(s=>s.name==='generate').input={context:'unknown'};
  await api('/traces',d);
  const {diagnosis:a}=await api('/badcases/'+d.traceId);
  assert.equal(a.first,null);assert.equal(a.alternatives[0].level,'hypothesis');
  assert.equal(a.stability.reason,'partial_panel');
  assert.ok(a.missing.some(g=>g.stage==='context'));
  assert.equal(a.retrieved.provided,null);
}));

test('retrieval tracks the linked attempt and independent repeats determine observed stability',()=>run(async(db,api)=>{
  let target;
  for(const trial of [1,2,3]){
    const d=make('1.0.0',trial===1?'noon':'River at noon',{trial});
    const steps=d.spans,[select,context,writer,assembly]=steps.slice(1);
    Object.assign(select,{attributes:{stage:'select',sequence:1},output:{ids:['a','b']}});
    Object.assign(context,{attributes:{stage:'context',sequence:2},input:{selectionId:select.spanId},output:{evidence:[{id:'a'}]}});
    writer.input={context:context.spanId};writer.output.citations=trial===1?['c']:['a'];
    delete assembly.input.recordId;
    await api('/traces',d);
    target??=d;
  }
  const {diagnosis:a}=await api('/badcases/'+target.traceId);
  assert.equal(a.first.code,'citation_gap');
  assert.deepEqual(a.retrieved.omitted,['b']);assert.deepEqual(a.retrieved.unsupported,['c']);
  assert.equal(a.stability.status,'unstable');assert.equal(a.stability.failed,1);
  assert.equal(a.stability.trials.length,3);
  const doc=make('2.0.0','noon',{repeat:2,generationReceipt:'recycled'});
  await api('/traces',doc);
  await api('/traces',make('2.0.0','River at noon',{repeat:2,trial:2,generationReceipt:'recycled'}));
  assert.equal((await api('/badcases/'+doc.traceId)).diagnosis.stability.reason,'duplicate_receipt');
}));
