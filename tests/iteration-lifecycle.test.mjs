import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from '../app/core/contracts.mjs';
import {run,gates,expire} from './iteration-support.mjs';
import {scenario} from './iteration-fixture.mjs';

test('a full isolated iteration fixes one case in three trials, counts once, follows the server rollout and reopens on rollback',()=>run(async(db,api,bob)=>{
  const {id,make,upload,adopt,track,step,data,act}=await scenario(db,api,bob,{repeat:3});
  const issue='/issues/'+(await api('/badcases/'+id)).issueId;
  const initial=await data();
  assert.equal(initial.stage,'awaiting_decision');
  assert.deepEqual((await api(issue)).repairs,{changes:1,recovered:3,examples:1,regressed:0,stale:0});
  const before=(await api('/rollout/overview')).revision;
  assert.equal((await adopt()).stage,'adopted');
  const linked=await track();
  assert.equal(linked.stage,'awaiting_build');assert.equal(linked.release.state,'unlinked');
  assert.equal((await api('/rollout/overview')).revision,before);
  assert.equal(linked.comparison.before.total,6);assert.equal(linked.comparison.before.passed,3);
  assert.equal(linked.comparison.after.unknown,6);
  for(let i=1;i<=3;i++){
    await upload(make(false,true,i));await upload(make(true,true,i));
    const state=await data();
    assert.equal(state.comparison.after.passed,i*2);
    assert.equal(state.comparison.after.unknown,6-i*2);
    assert.equal(state.stage,i===3?'awaiting_release':'verifying');
    assert.equal(state.comparison.verified,i===3);
  }
  assert.equal((await api(issue)).state,'waiting');
  for(const [index,stage] of ['shadow','canary_5','canary_20','ab_50_50','full'].entries()){
    const release=await step(stage),view=await data();
    assert.equal(view.stage,index===4?'drill_complete':'drill');
    assert.equal(view.release.history.length,index+1);
    assert.equal(view.release.history.at(-1).revision,release.revision);
    assert.equal(view.release.mode,'fixture-drill');
    assert.equal(view.release.history.at(-1).stage,stage);
    assert.notEqual((await api(issue)).state,'closed');
  }
  await act('withdraw',{},409);
  await step('rollback');
  assert.equal((await data()).stage,'rolled_back');
  const reopened=await api(issue);
  assert.equal(reopened.state,'reopened');assert.equal(reopened.band,'P0');
  assert.equal(db.prepare('SELECT count(*) n FROM iteration_events').get().n,2);
}));

test('a new failure in a later cohort opens a review before the next visit, even after a successful drill',()=>run(async(db,api,bob)=>{
  const {id,make,upload,adopt,track,data,step}=await scenario(db,api,bob);
  const issue='/issues/'+(await api('/badcases/'+id)).issueId;
  await adopt();await track();
  await upload(make(false,true));await upload(make(true,true));
  for(const stage of ['shadow','canary_5','canary_20','ab_50_50','full'])await step(stage);
  const retest=make(false,true,1,{cohort:'monitor',limit:1,text:'noon',rule:false});
  await upload(retest);await upload(retest);
  const evidence=db.prepare('SELECT * FROM badcase_index WHERE trace_id=?').get(retest.traceId);
  assert.ok(evidence.queue_id);assert.ok(JSON.parse(evidence.report_json).flags.includes('recurrence'));
  assert.equal((await data()).stage,'reopened');
  assert.equal((await api(issue)).state,'reopened');
  assert.deepEqual((await api('/badcases/'+retest.traceId)).parents,[id]);
  assert.equal(db.prepare('SELECT count(*) n FROM review_queue WHERE trace_id=?').get(retest.traceId).n,1);
}));

test('review lock, roles, optimistic revisions, invalid target and human changes fail closed',()=>run(async(db,api,bob,alice)=>{
  const {id,data,act,adopt,track,path,policy,make,upload}=await scenario(db,api,bob);
  const initial=await data(),trialId=initial.trials[0].id;
  await bob(path,null,403);await alice(path,{action:'adopt'},403);
  db.prepare("UPDATE review_decisions SET updated_ms=? WHERE role='independent'").run(Date.now());
  assert.equal((await data()).stage,'undo_pending');await act('adopt',{trialId},409);expire(db);
  await act('adopt',{trialId,ownerId:'spoof'},400);await act('adopt',{trialId:'different'},409);
  await act('reject',{trialId});assert.equal((await data()).stage,'rejected');
  await api(path,{action:'adopt',trialId,note:'stale',revision:initial.revision},409);
  await act('withdraw');assert.equal((await data()).stage,'withdrawn');
  await adopt();
  for(const [version,agentHash] of [['1.0.0',policy.canaryHash],['0.9.0',policy.canaryHash],
    ['2.0.0',policy.stableHash],['2.0.0','no-digest']])await act('track',{version,agentHash},400);
  await track();
  const fresh=make(true,false,1,{example:'new',input:'new variation',reject:true});
  await upload(fresh);
  const changed=await data();
  assert.equal(changed.stale,true);assert.equal(changed.stage,'stale');assert.equal(changed.comparison,null);
  assert.deepEqual(changed.actions,['withdraw']);
  assert.equal(changed.history.length,4);
  const reset=await act('withdraw');assert.ok(!reset.actions.includes('adopt'));
  assert.equal(db.prepare('SELECT count(*) n FROM iteration_events WHERE trace_id=?').get(id).n,5);
}));

test('a green request from another build, an absent intervention and a stale rollout do not prove adoption',()=>run(async(db,api,bob)=>{
  const {id,policy,make,upload,adopt,track,step,data}=await scenario(db,api,bob);
  const issue='/issues/'+(await api('/badcases/'+id)).issueId;
  await step('shadow');await adopt();await track();
  const other={version:'3.0.0',digest:hash('other'),cohort:'different'};
  await upload(make(false,true,1,other));
  assert.equal((await api('/badcases/'+id)).state,'verified');
  assert.equal((await data()).stage,'awaiting_build');assert.equal((await api(issue)).state,'waiting');
  await upload(make(false,true,1,{limit:1}));await upload(make(true,true));
  const state=await data();
  assert.equal(state.decision.agentHash,policy.canaryHash);
  assert.equal(state.release.state,'unlinked');
  assert.equal(state.stage,'verifying');
  assert.ok(state.comparison.blockers.includes('patch_not_observed'));
  assert.equal(state.comparison.after.unknown,1);
}));

test('matching answers cannot paper over a missing L3, mixed batches, or a failed control',()=>run(async(db,api,bob)=>{
  const {make,upload,adopt,track,data}=await scenario(db,api,bob);
  await adopt();await track();
  await upload(make(false,true,1,{gates}));
  await upload(make(true,true,1,{cohort:'detached'}));
  const state=await data();
  assert.equal(state.stage,'verifying');
  assert.ok(state.comparison.blockers.includes('gates'));
  assert.ok(state.comparison.blockers.includes('incomplete_trials'));
  const risk=make(true,true,1,{cohort:'later',reject:true});
  risk.spans.at(-1).output.checks[0].dimension='safety';
  await upload(risk);
  const failed=await data();assert.equal(failed.stage,'reopened');
  assert.ok(failed.comparison.risks.includes(risk.traceId));
  assert.equal(failed.comparison.after.total,2);
}));

test('a full tag without its chain or a relabeled drill is never production evidence',()=>run(async(db,api,bob)=>{
  const {make,upload,adopt,track,data,step,id}=await scenario(db,api,bob);
  await adopt();await track();await upload(make(false,true));await upload(make(true,true));
  for(const stage of ['shadow','canary_5','canary_20','ab_50_50','full'])await step(stage);
  const issue='/issues/'+(await api('/badcases/'+id)).issueId;
  assert.equal((await data()).stage,'drill_complete');
  // Corrupt the disposable fixture to exercise read-side verification.
  db.exec(`UPDATE release_log SET receipt=json_set(receipt,'$.source','live','$.drill',json('false')) WHERE action='advance'`);
  assert.equal((await data()).stage,'incomplete_release');
  db.exec(`DELETE FROM release_log WHERE json_extract(receipt,'$.to')='canary_5'`);
  assert.equal((await data()).stage,'incomplete_release');
  assert.notEqual((await api(issue)).state,'closed');
}));

test('a candidate is never certified by reusing a control receipt or changing the test conditions',()=>run(async(db,api,bob)=>{
  const {make,upload,adopt,track,data}=await scenario(db,api,bob);
  await adopt();await track();
  await upload(make(false,true,1,{generationReceipt:'duplicate'}));
  await upload(make(true,true,1,{generationReceipt:'duplicate'}));
  const state=await data();
  assert.equal(state.stage,'verifying');
  assert.deepEqual(state.comparison.after,{total:2,passed:0,failed:0,unknown:2});
  assert.ok(state.comparison.blockers.includes('duplicate_receipt'));
}));
