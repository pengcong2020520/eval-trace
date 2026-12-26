import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {make,run,confirm} from './iteration-support.mjs';

const overview='/issues';
test('issue counts distinguish requests, sessions, subjects and versions; claims invalidate stale decisions',()=>run(async(db,api,bob,alice)=>{
  const t=Date.now()-12000;
  await bob(overview,null,403);await alice(overview,null,403);
  for(const [i,version] of ['1.0.0','2.0.0','2.0.0'].entries()){
    const sessionId=randomUUID(),trial=i===2?2:1;
    const first=make(version,'noon',{start:t+i*100,total:2,trial,sessionId});
    const next=make(version,'noon',{start:t+i*100+30,previous:first.spans[0],trial,sessionId});
    for(const doc of [first,next]){
      doc.spans[0].metadata.requestTrace.evaluation.subjectId='pseudonymous';
      await api('/traces',doc);await api('/traces',doc);
    }
  }
  const list=await api(overview);
  assert.equal(list.total,1);assert.equal(list.requests,6);
  const [item]=list.items;
  assert.equal(item.band,'P0');assert.equal(item.sessions,3);assert.equal(item.subjects,1);assert.equal(item.examples,1);
  assert.deepEqual(item.versions.map(v=>v.sessions),[1,2]);assert.ok(item.factors.growth>0);
  assert.equal(item.score,Object.values(item.factors).reduce((a,b)=>a+b));
  assert.equal((await api('/badcases?issue='+item.id)).total,6);
  const path=overview+'/'+item.id;
  await api(path,{revision:item.revision,action:'claim'});
  await api(path,{revision:item.revision,action:'release'},409);
  await bob(path,{revision:item.revision,action:'claim'},403);
  const claimed=await api(path);
  assert.equal(claimed.state,'investigating');assert.equal(claimed.history[0].action,'claim');
  await api(path,{revision:claimed.revision,action:'close'},400);
  await api(path,{revision:claimed.revision,action:'release'});
  assert.equal((await api(path)).assignee,null);
}));

test('supervised split and merge preserve the case, respect scope and bind future occurrences',()=>run(async(db,api)=>{
  const docs=[make(),make('1.0.0','noon',{trial:2}),make('2.0.0','noon',{rule:false,negative:true}),make('3.0.0')];
  docs[3].spans[0].agentId='unrelated';
  for(const d of docs)await api('/traces',d);
  const list=(await api('/issues')).items;
  assert.equal(list.length,3);
  const a=list.find(r=>r.requests===2),b=list.find(r=>r.requests===1&&r.agentId===a.agentId);
  assert.equal(a.subjects,null);
  const path='/issues/'+a.id;
  const before=await api('/badcases/'+docs[0].traceId);
  const unknown=list.find(r=>r.agentId!==a.agentId);
  const act=(src)=>({revision:a.revision,action:'merge',note:'same underlying error',otherId:src.id,otherRevision:src.revision});
  await api(path,act(unknown),409);
  await api(path,act(b));
  await api('/traces',make('2.0.0','noon',{rule:false,negative:true,trial:2}));
  const merged=await api(path);
  assert.equal(merged.requests,4);assert.equal(merged.history[0].action,'merge');
  const split=await api(path,{revision:merged.revision,action:'split',traceId:docs[0].traceId,note:'different origin'});
  assert.equal((await api(path)).requests,3);
  const after=await api('/badcases/'+docs[0].traceId);
  assert.equal(after.queueId,before.queueId);assert.equal(after.issueId,split.related);
  assert.equal((await api('/issues/'+split.related)).history[0].action,'split_from');
  assert.equal((await api('/badcases?issue='+split.related)).total,1);
}));

test('a problem closes only from case evidence, then reopens when a later run fails',()=>run(async(db,api,bob)=>{
  const start=Date.now()-10000,original=make('1.0.0','noon',{start,repeat:1});
  await api('/traces',original);const row=await confirm(db,api,bob,original);
  const path='/issues/'+row.issueId;
  assert.equal((await api(path)).state,'waiting');
  await api('/traces',make('2.0.0','River at noon',{start:start+200,repeat:1}));
  assert.equal((await api(path)).state,'closed');
  await api('/traces',make('3.0.0','noon',{start:start+300,repeat:1}));
  assert.equal((await api(path)).state,'reopened');
}));
