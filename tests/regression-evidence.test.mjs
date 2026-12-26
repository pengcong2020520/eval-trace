import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { make,run,confirm,gates,review,expire,queue } from './iteration-support.mjs';

test('a passing keyword cannot certify a contradiction, a weaker rubric, or an unstable panel',()=>run(async(db,api,bob)=>{
  const t=Date.now()-15000,source=make('1.0.0','noon',{start:t});
  await api('/traces',source);await confirm(db,api,bob,source);
  const inspect=()=>api('/badcases/'+source.traceId);
  const cases=[
    ['business_review',{text:'River is closed all day'}],
    ['rubric_changed',{other:true}],
    ['duplicate_receipt',{generationReceipt:'shared-receipt'}],
    ['missing_receipt',{generationReceipt:''}],
    ['stability',{gates:[...gates,{layer:'L3',status:'failed'}]}],
    ['incomplete_session',{total:2}],
    ['judge_evidence',{judges:[[1,'noon'],[2,'invented']]}],
  ];
  for(const [i,[reason,options]] of cases.entries()){
    for (const trial of [1,2,3]){
      const doc=make((i+2)+'.0.0',options.text??'River at noon',{...options,start:t+100+i*10+trial,trial});
      if(options.other)doc.spans.at(-1).output.checks=[{id:'format',dimension:'format',label:'Non-empty',passed:true}];
      await api('/traces',doc);
    }
    const d=await inspect();
    assert.notEqual(d.state,'verified',reason);
    assert.ok(d.attempts.filter(a=>a.latest).every(a=>a.reason===reason),reason);
  }
}));

test('a later run of an older release cannot close the failed target, even after a review refresh',()=>run(async(db,api,bob)=>{
  const t=Date.now()-15000,src=make('1.0.0','noon',{start:t});
  await api('/traces',src);await confirm(db,api,bob,src);
  await api('/traces',make('4.0.0','noon',{start:t+100}));
  for(const trial of [1,2,3])await api('/traces',make('3.0.0','River at noon',{start:t+200+trial,trial}));
  const d=await api('/badcases/'+src.traceId);
  assert.equal(d.state,'reopened');assert.deepEqual(d.attempts.filter(a=>a.latest).map(a=>a.version),['4.0.0']);
}));

test('a different acceptable answer requires independent agreement, with no regression advice in the blind view',()=>run(async(db,api,bob)=>{
  const start=Date.now()-12000,src=make('1.0.0','noon',{start,repeat:1});
  const other=make('2.0.0','River opens at midday.',{start:start+50,repeat:1});
  const path='/badcases/'+src.traceId;
  await api('/traces',src);await confirm(db,api,bob,src);await api('/traces',other);
  await bob(path+'/qualify',{candidateId:other.traceId},403);
  await api(path+'/qualify',{candidateId:src.traceId},409);
  const {id}=await api(path+'/qualify',{candidateId:other.traceId});
  assert.doesNotMatch(JSON.stringify(await bob(queue+'/'+id)),/River at noon|business_review/);
  const pass={verdict:'pass',note:'equivalent meaning'};
  await review(api,queue+'/'+id,pass);expire(db);
  assert.notEqual((await api(path)).state,'verified');
  const second=await review(bob,queue+'/'+id,pass);
  assert.equal((await api(path)).state,'verified');
  await bob(queue+'/'+id+'/undo',{id:second.id});
  assert.equal((await api(path)).state,'inconclusive');
}));

test('assistant history and input attachments are part of a comparison, even when user text matches',()=>run(async(db,api,bob)=>{
  const t=Date.now()-15000;
  async function turns(version,trial,start,previous,answer,attachment='x') {
    const sessionId=randomUUID(),first=make(version,previous,{start,sessionId,trial,rule:false,total:2});
    first.spans[0].input={text:'same question',attachments:[attachment]};
    const last=make(version,answer,{start:start+5,sessionId,trial,previous:first.spans[0],input:'Which one?'});
    await api('/traces',first);await api('/traces',last);return last;
  }
  const src=await turns('1.0.0',1,t,'First choice','noon');
  await confirm(db,api,bob,src);
  for(const trial of [1,2,3])
    await turns('2.0.0',trial,t+100*trial,trial===1?'Other choice':'First choice','River at noon',trial===1?'x':'y');
  const d=await api('/badcases/'+src.traceId);
  assert.equal(d.state,'inconclusive');assert.equal(d.attempts.length,3);
  assert.ok(d.attempts.every(a=>a.reason==='context_changed'));
}));
