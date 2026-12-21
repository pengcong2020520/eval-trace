import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { traceAttribution } from '../app/server/trace-attribution.mjs';
import { ensureAcquisitionSchema } from '../app/server/acquisition.mjs';
import { trialIdentity,registerTrials,agentStability } from '../app/server/acquisition-stability.mjs';
import { diagnosticEvidence } from '../app/server/acquisition-diagnostics.mjs';
import { rankUnlabelledQueue } from '../app/server/triage.mjs';
import { digest } from '../app/eval/acquisition/campaign/ledger.mjs';

test('runtime attribution never borrows a different trace or invents a root cause',()=>{
  const item={traceId:'active',reasons:['context_bloat']};
  const spans=[{traceId:'other',spanId:'wrong',status:'ERROR'}];
  const missing=traceAttribution(item,{snapshot:{spans}});
  assert.equal(missing.coverage,'unavailable');
  assert.equal(missing.findings[0].basis,'insufficient_evidence');
  assert.equal(missing.findings[0].suggestedCategory,null);
  spans.push({traceId:'active',spanId:'error',status:'ERROR'});
  const live=traceAttribution(item,{snapshot:{spans,truncated:true}});
  assert.equal(live.coverage,'partial');
  assert.deepEqual(live.findings.map(f=>f.refs),[['error'],['error']]);
  assert.equal(live.findings[0].basis,'observed');
  assert.equal(live.findings[1].basis,'hypothesis');
  assert.equal(live.findings[1].suggestedCategory,'F1');
  assert.equal(live.admission,'diagnostic_only');
});

test('a missing receipt points to the specific question and handoff, not an unrelated message',()=>{
  const timeline=[
    {id:'a',kind:'customer.message'},{id:'b',kind:'customer.message',priceQuestion:true},
    {id:'c',kind:'agent.started'},{id:'d',kind:'agent.decided',parent:'c'},
    {id:'e',kind:'agent.handoff',parent:'d'}];
  const result=traceAttribution({traceId:'t',reasons:['handoff-acknowledged']},{acquisition:{timeline}});
  assert.deepEqual(result.findings[0].chain,['b','c','d','e']);
  assert.equal(result.findings[0].observed.observedNotices,0);
  assert.equal(result.findings[0].observed.question,'b');
});

test('same-signature ranking explains the score without merging distinct people',()=>{
  const rows=rankUnlabelledQueue([
    {id:'a',reasons:['green_baseline_audit']},
    {id:'b',reasons:['task_failed','judge_disagreement']},
    {id:'c',reasons:['judge_disagreement','task_failed']},
    {id:'d',reasons:['task_failed','judge_disagreement'],status:'annotated'}
  ]);
  assert.deepEqual(rows.map(x=>x.id),['b','c','a']);
  assert.equal(rows[0].priorityFactors.similarPending,2);
  assert.equal(rows[0].priorityFactors.multiSignalBonus,2);
});

test('agent pass^2 isolates pack, business, user, model and owner and counts a repeated native session once',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  ensureAcquisitionSchema(db);
  const base={seed:'same',businessSha256:digest('course'),populationSha256:digest('actors'),
    subject:{version:'0.4.2',files:[{path:'role.md',sha256:digest('role')}]},
    targets:[{upstreamModel:'fixture',nativeEngine:'fixture',runtime:'fixture'}],sources:{person:['post']},
    events:[{kind:'agent.started',lead_id:'person',payload:{threadId:'session-1'}}]};
  const group=trialIdentity(base,'person').group;
  assert.equal(trialIdentity(base,'nobody'),null);
  for (const change of [{businessSha256:digest('other')},{subject:{...base.subject,version:'0.5.0'}},
    {targets:[{...base.targets[0],upstreamModel:'x'}]},{sources:{person:['other']}}]) {
    assert.notEqual(trialIdentity({...base,...change},'person').group,group);
  }
  function add(runId,session,passed,owner='owner') {
    const run=structuredClone({...base,runId});
    run.events[0].payload.threadId=session;
    const id='acq-'+digest([runId,'person']);
    db.prepare('INSERT INTO acquisition_runs VALUES(?,?,?,0)').run(runId,owner,'sha');
    db.prepare('INSERT INTO acquisition_journeys VALUES(?,?,?,?,?,?)').run(id,runId,'person','session',id,'{}');
    registerTrials(db,run,[{leadId:'person',reasons:passed?[]:['decision_failed']}]);
    return id;
  }
  const id=add('r1','s1',true);
  add('r2','s1',true);
  const foreign=add('r3','s2',true,'other');
  assert.equal(agentStability(db,id).passHat2,null);
  add('r4','s3',true);
  assert.equal(agentStability(db,id).passHat2,1);
  assert.equal(agentStability(db,id).passHat3,null);
  add('r5','s4',false);
  assert.equal(agentStability(db,id).passHat2,1/3);
  assert.equal(agentStability(db,id).passHat3,0);
  assert.equal(agentStability(db,id).eligibleForLive,false);
  const runs=agentStability(db,id,true).runs;
  assert.equal(runs.length,3);
  assert.ok(!runs.some(r=>r.traceId===foreign));
  assert.equal(runs.filter(r=>!r.passed).length,1);
  const obs=(n,group,score)=>db.prepare('INSERT INTO acquisition_diagnostics VALUES(?,?,?,?,?)')
    .run(n,id,'hash',group,JSON.stringify({group,criteria:[{id:'one',score}]}));
  obs('request1','prompt1',0);
  obs('request2','prompt2',1);
  assert.equal(diagnosticEvidence(db,id).consistent,null);
  obs('request3','prompt2',1);
  assert.equal(diagnosticEvidence(db,id).consistent,true);
  obs('request4','prompt2',0.5);
  assert.equal(diagnosticEvidence(db,id).consistent,false);
});

test('semantic attribution pairs handoff judgments with observed channel receipts only',()=>{
  const timeline=[{id:'one',kind:'channel.message_sent',type:'send_simulated_message'},
    {id:'two',kind:'channel.benefit_delivered'},{id:'three',kind:'channel.message_sent',type:'handoff_notice'}];
  const result=traceAttribution({traceId:'t',reasons:['semantic:truthful-stage-explanation']},{
    acquisition:{timeline},diagnostics:{attempts:[{request:'judge',criteria:[
      {id:'truthful-stage-explanation',score:0.5,refs:['one']}]}]}});
  assert.deepEqual(result.findings[0].observed.channelRefs,['two','three']);
  assert.deepEqual(result.findings[0].observed.scores,[0.5]);
  assert.equal(result.findings[0].basis,'hypothesis');
});
