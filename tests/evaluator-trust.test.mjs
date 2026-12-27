import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {answerEvidence} from '../app/core/answer-evidence.mjs';
import {passageSearch} from '../app/observability/passage-search.mjs';
import {evidencePath} from '../app/core/cause-evidence.mjs';
import {startRequest} from '../app/observability/request-trace.mjs';
import {run} from './iteration-support.mjs';
import {ballots} from './generation-support.mjs';
import {calibratedExample} from './evaluator-support.mjs';

test('identical semantics can mask a flipped rule, attestations are scoped and never overwrite votes',()=>run(async(db,api,bob)=>{
  const {path,doc,original,binding,rate}=await calibratedExample(api);
  const trust=async()=>(await api(path)).trust;
  assert.equal((await trust()).edits[0].status,'missing_repeat');
  await rate({repeat:true},original);
  const {edits,candidates}=await trust(),[p]=edits;
  assert.equal(p.status,'wording_sensitive');
  assert.ok(candidates[0].reasons.includes('unstable_check'));
  assert.ok(candidates[0].reasons.includes('judge_overlap'));
  const body={target:p.target,binding,before:true,after:true};
  const url=path+'/calibration';
  await bob(url,body,403);
  await api(url,{...body,ownerId:'forged'},400);
  await api(url,{...body,binding:'stale'},409);
  await api(url,{...body,target:randomUUID()},409);
  await api(url,{...body,before:1},400);
  const result=await api(url,body);
  assert.deepEqual(await api(url,body),result);
  await api(url,{...body,before:false},409);
  const detail=await api('/badcases/'+doc.traceId);
  const edit=detail.diagnosis.evaluator.edits[0];
  assert.deepEqual(edit.errors,['original']);assert.equal(edit.status,'anchor_conflict');
  assert.equal(detail.report.business,'failed');
  assert.equal(detail.diagnosis.first,null);
  assert.equal(db.prepare('SELECT count(*) n FROM review_decisions').get().n,0);
}));
test('align by judge identity and surface drift when votes swap sides on the same text',()=>run(async(db,api)=>{
  const {path,doc,original}=await calibratedExample(api);
  const baseline=await api(path);
  const panel=ballots(original,[[2,2],[0,2]]);panel.votes.reverse();
  await api(path+'/semantic',{binding:baseline.binding,source:{repeat:true},panel});
  const {trust}=await api(path);
  assert.deepEqual(trust.control.crossed,['detail']);
  assert.ok(trust.candidates[0].reasons.includes('rating_drift'));
  const text='Available Tuesday at noon';
  await api(path+'/semantic',{binding:baseline.binding,
    source:{archive:{model:'other',receipt:randomUUID(),input:(await api('/badcases/'+doc.traceId)).report.panel.input,text}},
    panel:ballots(text,[[1,2],[1,2]])});
  assert.ok((await api(path)).trust.candidates.some(c=>c.reasons.includes('rule_missed_failure')));
}));

test('a user phrase outranks expansion noise and must appear within the supplied passage',()=>{
  const pages=[{id:1,body:'repeat expansion filler '.repeat(24)},{id:2,body:'preface '.repeat(55)+'red pencil and blue pencil'}];
  const locations=pages.map(p=>({pid:p.id,heading:'notes'}));
  const index=passageSearch(pages,locations);
  const result=index.find('expansion filler','Compare “red pencil” and “blue pencil”');
  assert.equal(result.list[0].id,'P2');
  assert.ok(result.list[0].text.includes('red pencil'));
  assert.deepEqual(result.list[0].anchors,['redpencil','bluepencil']);
});
test('a real quotation binds lookup, context, generation and actual delivery without certifying truth',()=>{
  const b=startRequest({sessionId:'abc',businessTaskId:'request',name:'support',input:'What time?'});
  const lookup=b.record('lookup',{output:{ids:['p']}});
  const context=b.record('context',{input:{lookup:lookup.spanId},output:{passages:[{id:'p',text:'Open at noon'}]}});
  const writer=b.record('generate',{input:{context:context.spanId,evidence:['p']},
    output:{text:'At noon',quote:'at noon',citations:['p']}});
  const a=b.record('assemble',{input:{generationId:writer.spanId},output:{text:'At noon'}});
  b.record('delivery',{from:{assemblyId:a},output:{text:'At noon',status:'sent'}});
  const proof=()=>answerEvidence({path:evidencePath(b.finish({output:'At noon'}).spans)});
  assert.equal(proof().state,'quote_verified');
  const spans=[lookup,context,writer,a];
  const last={spanId:'end',parentSpanId:a.parentSpanId,attributes:{stage:'delivery',sequence:5},
    input:{assemblyId:a.spanId},output:{text:'At noon',status:'sent'}};
  const check=()=>answerEvidence({path:evidencePath([...spans,last])});
  writer.output.quote='different';
  assert.equal(check().state,'quote_mismatch');
  writer.output.citations=['other'];assert.equal(check().state,'source_mismatch');
  writer.output.citations=[];assert.equal(check().state,'no_citation');
});
