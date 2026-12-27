import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './iteration-support.mjs';
import {recorded} from './generation-support.mjs';
import {generationObservation} from '../app/core/generation-study.mjs';

test('one exact control supports a local effect but cannot establish a reproducible cause',()=>run(async(db,api,bob)=>{
  const {doc,path,change,variant,original}=recorded();
  await api('/traces',doc);
  const {binding}=await api(path);
  const existing=await api('/repairs/'+doc.traceId);
  const send=()=>api(path+'/generation',{binding,change});
  await bob(path+'/generation',{binding,change},403);
  const result=await send();
  assert.equal(result.status,'reproduced_effect');
  assert.equal(result.after.text,variant);assert.equal(result.before.text,original);
  assert.equal(result.control.text,original);assert.deepEqual(result.fixed,['time']);
  assert.equal(result.externalCalls,0);assert.equal((await send()).id,result.id);
  const detail=await api('/badcases/'+doc.traceId);
  assert.equal(detail.output,original);assert.equal(detail.report.business,'failed');
  assert.equal(detail.diagnosis.first,null);assert.equal(detail.diagnosis.experiments[0].id,result.id);
  assert.deepEqual(await api('/repairs/'+doc.traceId),existing);
  await api(path+'/generation',{binding:'stale',change},409);
  const other=recorded();await api('/traces',other.doc);
  other.change.pair.output=change.pair.output;
  const reused=await api(other.path+'/generation',{binding:(await api(other.path)).binding,change:other.change},409);
  assert.equal(reused.code,'REUSED_GENERATION');
}));

test('control drift, blocked arms, wrong generation, modified settings and altered wrappers cannot confirm a cause',()=>run(async(db,api)=>{
  for(const [kind,expected] of [['drift','control_drift'],['different','directional'],['blocked','BLOCKED_ARM'],
      ['settings','UNBOUND_GENERATION'],['retry','UNBOUND_GENERATION'],['wrapper','WRAPPER_MISMATCH']]){
    const {doc,path,change}=recorded();
    await api('/traces',doc);
    const {binding}=await api(path),{control,variant}=change.pair.output;
    if(kind==='drift'){control.text='noon';control.checks[0].passed=true;}
    if(kind==='different')control.text='other';
    if(kind==='blocked'){delete variant.text;delete variant.checks;variant.status='blocked';variant.reason='invalid';}
    if(kind==='settings')variant.settings='other';
    if(kind==='retry')change.pair.input.writerId='invalid';
    if(kind==='wrapper')change.scope='assembled';
    const r=await api(path+'/generation',{binding,change},['drift','different'].includes(kind)?200:409);
    assert.equal(r.code??r.status,expected);
    assert.equal((await api('/badcases/'+doc.traceId)).diagnosis.first,null);
  }
}));

test('one literal edit preserves the wrapper and binds all imported scores to the exact text',()=>run(async(db,api)=>{
  const {doc,change,path,original}=recorded();
  await api('/traces',doc);
  const {binding}=await api(path),{writerId}=change;
  const run=(c,status=200)=>api(path+'/generation',{binding,change:c},status);
  const version=change.pair.input.evaluator;
  const score=(text,passed)=>generationObservation(doc.traceId,writerId,version,text,[{id:'time',passed}]);
  const body={writerId,edit:{from:'Tuesday',to:'$& noon'},observations:{version,rows:[score(original,false),score('[x] $& noon',true)]}};
  await run({...body,other:'second change'},400);
  await run({...body,edit:{from:'[x]',to:'new'}},409);
  await run({...body,edit:{from:'Tuesday',to:'other'}},409);
  const bad=structuredClone(body);bad.observations.rows[0].checks[0].passed=true;
  await run(bad,409);
  const r=await run(body);
  assert.equal(r.status,'wording_sensitive');assert.equal(r.after.text,'[x] $& noon');
  assert.equal((await api('/badcases/'+doc.traceId)).diagnosis.first,null);
}));
