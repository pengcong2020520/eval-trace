import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {hash,json} from '../app/core/contracts.mjs';
import {withComparisons} from '../app/core/repair-preference.mjs';
import {recorded,ballots} from './generation-support.mjs';
import {run,queue,review,expire} from './iteration-support.mjs';

async function setup(api,prefix='',scores=[[0,2],[0,2]]){
  const rec=recorded({prefix}),{doc,path,original}=rec;
  await api('/traces',doc);
  const before=ballots(original,scores);
  const source=await api('/detection/'+doc.traceId+'/panel',before);
  const {binding}=await api(path);
  const archive=(text='Tuesday at noon',ratings)=>({binding,panel:ballots(text,ratings),
    source:{archive:{text,receipt:randomUUID(),input:source.input,model:'candidate'}}});
  return {...rec,archive,binding,before,url:path+'/semantic'};
}

test('the archived answer is never delivered or promoted, only identical projected text shares a semantic verdict',()=>run(async(db,api,bob)=>{
  const {doc,archive,original,url,path,binding}=await setup(api,'[x] ');
  const packet=archive();
  await bob(url,packet,403);
  const result=await api(url,packet);
  assert.equal(result.status,'recovered');assert.equal(result.jointRecovery,true);
  assert.equal(result.admission,'diagnostic_only');assert.equal(result.judgeOverlap,true);
  assert.equal(result.projection.sameText,false);assert.equal(result.projection.text,'[x] Tuesday at noon');
  assert.deepEqual(await api(url,packet),result);
  const detail=await api('/badcases/'+doc.traceId);
  assert.equal(detail.output,original);assert.equal(detail.report.business,'failed');
  assert.equal(detail.diagnosis.first,null);
  assert.equal(detail.diagnosis.outputEffects[0].semantic,null);
  assert.equal((await api(path)).rechecks[0].preference,'available');
  const compare={binding,compare:result.id};
  await bob(url,compare,403);
  assert.equal((await api(url,compare)).preference,'pending');
  await api(url,compare);
  const ids=db.prepare("SELECT id FROM review_queue WHERE kind='pairwise'").all();
  assert.equal(ids.length,1);
  const item=queue+'/'+ids[0].id;
  const view=await api(item);
  assert.doesNotMatch(json(view),/judgeOverlap|recovered|test-only|archived|assemblyId/);
  const verdict=view.outputs[0]===result.text?'A':'B';
  await review(api,item,{verdict,note:'More precise'});expire(db);
  await review(bob,item,{verdict,note:'More detail'});
  const preference=async()=>(await api(path)).rechecks[0].preference;
  assert.equal(await preference(),'pending');expire(db);
  assert.equal(await preference(),'variant');
  assert.equal((await api('/badcases/'+doc.traceId)).report.business,'failed');
}));

test('reject stale history, changed policy, text swaps, receipt reuse and cherry-picked resubmission',()=>run(async(db,api)=>{
  const {archive,url,before,change}=await setup(api);
  const body=archive();
  for(const edit of [p=>p.binding='old',p=>p.source.archive.input='other',p=>p.panel.task+='!',
    p=>p.panel.dimensions[0].minimum=1,p=>p.panel.votes[0].model='other',
    p=>p.panel.votes[1].receipt=before.votes[0].receipt,p=>p.source={studyId:'missing'},
    p=>p.observations={version:hash('different'),rows:[{},{}]}]){
    const b=structuredClone(body);edit(b);await api(url,b,409);
  }
  for(const edit of [p=>p.ownerId='impersonate',p=>p.source.archive.text+='!',
    p=>p.panel.votes[1].quote='wrong answer',p=>p.source.archive.text='Tuesday']){
    const b=structuredClone(body);edit(b);await api(url,b,400);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM semantic_rechecks').get().n,0);
  await api(url,body);
  await api(url,archive(),409);
  const different=archive('On Tuesday at noon');
  different.source.archive.receipt=body.source.archive.receipt;
  await api(url,different,409);
  change.pair.output.variant.receipt=body.panel.votes[0].receipt;
  await api(url.replace('/semantic','/generation'),{binding:body.binding,change},409);
}));

test('regression on another blocking axis vetoes a trial even when the local rule was fixed',()=>run(async(db,api)=>{
  const {path,doc,url,variant,binding,change}=await setup(api);
  const {id}=await api(path+'/generation',{binding,change});
  const check=await api(url,{binding,source:{studyId:id},panel:ballots(variant,[[2,0],[2,1]])});
  assert.equal(check.kind,'generation');assert.equal(check.status,'regressed');
  assert.equal(check.rules.candidate.status,'recovered');assert.equal(check.jointRecovery,false);
  assert.deepEqual(check.fixed,['detail']);assert.deepEqual(check.regressions,['accuracy']);
  const trial={status:'ready_for_review',rows:[{changed:true,variant}],blockers:[]};
  withComparisons(db,{traceId:doc.traceId},{output:{trials:[trial]}});
  assert.equal(trial.status,'blocked');assert.deepEqual(trial.blockers,['semantic_unresolved']);
}));

test('separate stable controls, rating drift, unresolved splits and rule-only recoveries',()=>run(async(db,api)=>{
  const {url,archive,original,binding,doc}=await setup(api);
  const repeat=await api(url,{binding,source:{repeat:true},panel:ballots(original)});
  assert.equal(repeat.status,'control_drift');
  await api(url,{binding,compare:repeat.id},409);
  const candidate=await api(url,archive('Tuesday at noon',[[0,2],[2,2]]));
  assert.equal(candidate.status,'disputed');assert.equal(candidate.jointRecovery,false);
  const check=await api(url,archive('At noon on Tuesday',[[1,2],[1,2]]));
  assert.equal(check.status,'remaining');assert.equal(check.rules.candidate.status,'recovered');
  const rows=(await api('/badcases/'+doc.traceId)).diagnosis.outputEffects;
  assert.equal(rows.find(x=>x.id===check.id).semantic,'remaining');
  const other=await setup(api,'Later ',[[0,2],[2,2]]);
  assert.equal((await api(other.url,other.archive())).status,'baseline_split');
  const stable=await api(other.url,{binding:other.binding,source:{repeat:true},
    panel:ballots(other.original,[[1,2],[2,2]])});
  assert.equal(stable.status,'stable');
}));
