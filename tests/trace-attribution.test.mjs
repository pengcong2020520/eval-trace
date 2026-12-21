import test from 'node:test';
import assert from 'node:assert/strict';
import { traceAttribution } from '../app/server/trace-attribution.mjs';
import { rankUnlabelledQueue } from '../app/server/triage.mjs';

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
