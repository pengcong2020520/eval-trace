import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {run} from './iteration-support.mjs';
import {recorded} from './generation-support.mjs';
import {generationProfile,runGenerationPairs} from '../app/observability/generation-replay.mjs';

function setup(text='Tuesday'){
  const {doc,path,change}=recorded({text});
  const baseline=doc.spans[1],model=baseline.model,input=change.pair.input;
  const profile={revision:'clock@1',request:input.request,instructions:'private instructions',
    sampling:{temperature:0,seed:42},schema:null,tools:[]};
  Object.assign(baseline.attributes,generationProfile(profile));
  return {profile,model,input,baseline,doc,path};
}
const answer=async({request})=>({receipt:randomUUID(),text:request.goal==='full'?'Tuesday at noon':'Tuesday'});
const check=t=>[{id:'time',passed:t.includes('noon')}];
async function collect(data,invoke=answer){
  const packets=[];
  await runGenerationPairs(data,invoke,check,p=>packets.push(p));
  return packets;
}
test('only a complete sealed series can attribute a generation field, with one receipt per arm',()=>run(async(db,api,bob)=>{
  const data=setup(),{doc,path}=data;
  assert.doesNotMatch(JSON.stringify(doc),/private instructions|temperature/);
  await api('/traces',doc);
  const {binding}=await api(path);
  const order=[],changes=await collect(data,p=>{order.push(p.request.goal);return answer(p);});
  assert.deepEqual(order,['keep','full','full','keep','keep','full']);
  const post=(change,status=200)=>api(path+'/reproduce',{binding,change},status);
  await bob(path+'/reproduce',{binding,change:changes[0]},403);
  await api(path+'/reproduce',{binding:'expired',change:changes[0]},409);
  const first=await post(changes[0]);
  assert.deepEqual(await post(changes[0]),first);
  assert.equal((await api(path)).reproduction.series[0].status,'incomplete');
  await post({...changes[0],slot:2},409);
  await post({...changes[1],repeat:5},409);
  await post({...changes[1],slot:1},409);
  await post(changes[2]);
  const diagnosis=async()=>(await api('/badcases/'+doc.traceId)).diagnosis;
  assert.equal((await diagnosis()).first,null);
  await post(changes[1]);
  const {first:cause,reproduction}=await diagnosis();
  assert.equal(cause.spanId,data.baseline.spanId);assert.equal(cause.studyId,first.id);
  assert.equal(reproduction.series[0].matched,3);
  assert.equal(reproduction.series[0].receiptCount,6);
  assert.equal(reproduction.series[0].status,'replicated');
  assert.equal(db.prepare('SELECT count(*) n FROM study_receipts').get().n,6);
  assert.equal((await api('/badcases/'+doc.traceId)).output,'[x] Tuesday');
}));

test('blocked arms, imperfect controls, unknown settings and identical variants never count as proof',()=>run(async(db,api)=>{
  for(const [kind,status] of [['both','blocked'],['drift','text_drift'],['unknown','unsealed'],['noop','insufficient_checks']]){
    const data=setup(),{doc,path}=data;
    const changes=await collect(data,async p=>{
      if(kind==='both')return {receipt:randomUUID(),reason:'STOP'};
      const res=await answer(p);
      if(kind==='drift'&&p.request.goal==='keep')res.text='Next Tuesday';
      if(kind==='noop')res.text='Tuesday';
      return res;
    });
    if(kind==='unknown')delete data.baseline.attributes.recipe;
    await api('/traces',doc);
    const {binding}=await api(path);
    const fake=structuredClone(changes[0]);fake.pair.output.variant.settings='a'.repeat(64);
    await api(path+'/reproduce',{binding,change:fake},409);
    for(const change of changes)await api(path+'/reproduce',{binding,change});
    const r=(await api(path)).reproduction.series[0];
    assert.equal(r.status,status);assert.equal(r.blocked.length,kind==='both'?6:0);
    assert.equal((await api('/badcases/'+doc.traceId)).diagnosis.first,null);
  }
}));
test('producer refuses changed settings, duplicate receipts, empty completions and malformed scores',async()=>{
  const data=setup();
  await assert.rejects(collect(data,()=>({receipt:'same',text:'Tuesday'})),/MISSING_RECEIPT/);
  await assert.rejects(collect(data,()=>({receipt:'r',text:' '})),/MISSING_OUTPUT/);
  await assert.rejects(runGenerationPairs(data,answer,()=>[],()=>{}),/INVALID_CHECKS/);
  data.profile.sampling.seed++;
  await assert.rejects(collect(data),/RECIPE_CHANGED/);
});

test('same-input peers stay within their recorded experiment, changed text vetoes a claimed stable effect',()=>run(async(db,api)=>{
  const a=setup(),b=setup('Monday'),c=setup('Thursday');
  for(const [i,d] of [a,b,c].entries()){
    const root=d.doc.spans[0];root.agentHash='a'.repeat(64);
    Object.assign(root.metadata.requestTrace,{total:1,evaluation:{
      series:'clock',caseId:'time',cohort:i===2?'other':'original',trial:i+1,topic:'hours',origin:'observed'}});
    await api('/traces',d.doc);
  }
  const {binding,reproduction}=await api(a.path);
  assert.equal(reproduction.peers.outputs,2);
  assert.equal(reproduction.peers.trials.length,2);
  for(const change of await collect(a))await api(a.path+'/reproduce',{binding,change});
  assert.equal((await api(a.path)).reproduction.series[0].status,'text_drift');
  assert.equal((await api('/badcases/'+a.doc.traceId)).diagnosis.first,null);
}));
