import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {initializeCases,queueCase} from '../app/core/badcases.mjs';
import {run,review,expire,queue} from './iteration-support.mjs';

function example(evidence,{citations=['a'],input=evidence,retry=false,legacy=false,stop=false}={}) {
  const req=startRequest({sessionId:randomUUID(),businessTaskId:'task',agentId:'test',name:'Lookup',input:'A?'});
  const lookup=req.record('lookup',{output:{ids:['a','b']}});
  const select=legacy?null:req.record('select',{output:{ids:['a','b']}});
  const context=req.record('context',{input:{lookup:lookup.spanId,selectionId:select?.spanId},
    output:{evidence,passages:[{id:'a',text:'Alpha example'},{id:'b',text:'Beta example'}]}});
  const writer=req.record('generate',{input:{context:context.spanId,evidence:input},
    output:{text:'Alpha',quote:'Alpha',citations}});
  if(retry) {
    const selection=req.record('select',{output:{ids:['other']}});
    const other=req.record('context',{input:{selectionId:selection.spanId},output:{evidence:['other']}});
    req.record('generate',{input:{context:other.spanId},output:{text:'other',citations:['wrong']}});
  }
  if(stop)return req.finish({status:'ERROR'});
  const assembly=req.record('assemble',{input:{generationId:writer.spanId},output:{text:'Alpha'}});
  req.record('delivery',{from:{assemblyId:assembly},output:{status:'sent',text:'Alpha'}});
  return req.finish({output:'Alpha'});
}
const view=d=>'/badcases/'+d.traceId;
const read=async(api,d)=>{
  await api('/traces',d);return api(view(d));
};

test('index, causal path and quote check agree on both ID encodings, including mixed arrays and retries',()=>run(async(db,api)=>{
  for(const evidence of [['a','b'],[{id:'a'},{id:'b'}],['a',{id:'b'}]]) {
    const d=example(evidence,{citations:[{id:'a'}],input:[{id:'a'},'b'],retry:true});
    const b=await read(api,d),r=b.report.retrieval;
    assert.equal(b.diagnosis.answer.state,'quote_verified');
    assert.equal(b.diagnosis.answer.sourceId,'a');
    assert.deepEqual([r.selected,r.provided,r.cited],[2,2,1]);
    assert.deepEqual(r.missing,[]);assert.deepEqual(b.diagnosis.retrieved.unsupported,[]);
    assert.equal(r.spanId,b.diagnosis.answer.contextId);
    assert.equal(r.writerId,b.diagnosis.answer.writerId);
    assert.equal(b.flags.includes('citation_gap'),false);
    const t=await api('/traces/'+d.traceId);
    assert.deepEqual(t.spans.find(s=>s.spanId===r.spanId).output.evidence,evidence);
    assert.equal((await read(api,d)).report.retrieval.writerId,r.writerId);
  }
}));

test('real omissions stay visible, including empty context, contradictory passages and undelivered drafts',()=>run(async(db,api)=>{
  for(const evidence of [[],['b'],[{id:'b'}]]) {
    const d=example(evidence,{legacy:true,input:['a']});
    const b=await read(api,d);
    assert.ok(b.flags.includes('citation_gap'));
    assert.equal(b.diagnosis.first.code,'citation_gap');
    assert.deepEqual(b.report.retrieval.missing,['a']);
    assert.deepEqual(b.diagnosis.retrieved.unsupported,['a']);
    assert.equal(b.diagnosis.answer.state,'source_mismatch');
  }
  const draft=await read(api,example(['a','b'],{citations:['c'],stop:true}));
  assert.ok(draft.flags.includes('citation_gap'));assert.deepEqual(draft.report.retrieval.missing,['c']);
  const ok=await read(api,example(['a','b'],{stop:true}));
  assert.equal(ok.flags.includes('citation_gap'),false);
  assert.equal(ok.report.business,'failed');
}));

test('unusable IDs are unknown, never a verified quote or a proven omission',()=>run(async(db,api)=>{
  for(const evidence of [[null],['  '],[{id:1}],['a',{id:'a'}],['[REDACTED]'],{id:'a'}]) {
    const b=await read(api,example(evidence,{legacy:true,input:['a']}));
    assert.equal(b.flags.includes('citation_gap'),false);
    assert.equal(b.report.retrieval.provided,null);
    assert.equal(b.report.retrieval.missing,null);
    assert.equal(b.diagnosis.retrieved.unsupported,null);
    assert.equal(b.diagnosis.answer.state,'source_mismatch');
  }
  const b=await read(api,example(['a','b'],{citations:[{id:null}]}));
  assert.equal(b.diagnosis.answer.state,'source_mismatch');
  assert.equal(b.report.retrieval.cited,null);
}));

// Emulate the old derived index, leaving the sealed spans, queue API and
// reviewer decisions real. The migration also runs when a database reopens.
async function legacyRow(db,api) {
  const d=example(['a','b']),b=await read(api,d);
  const id=queueCase(db,d.traceId,50);
  const report=JSON.parse(db.prepare('SELECT report_json FROM badcase_index WHERE trace_id=?').get(d.traceId).report_json);
  const {spanId,writerId}=b.report.retrieval;
  report.retrieval={spanId,selected:2,provided:0,cited:1,missing:['a']};
  report.flags.unshift('citation_gap');
  report.causes=[{code:'citation_gap',level:'observed',spanId:writerId,refs:[spanId,writerId]}];
  db.prepare("UPDATE badcase_index SET state='pending',tier='anomaly',report_json=?,queue_id=? WHERE trace_id=?")
    .run(JSON.stringify(report),id,d.traceId);
  return {d,id};
}

test('reopening repairs the stale index once, retires only untouched candidates and preserves drafts and votes',()=>run(async(db,api,bob)=>{
  const empty=await legacyRow(db,api),draft=await legacyRow(db,api),voted=await legacyRow(db,api);
  const route=q=>queue+'/'+q.id;
  const {binding,revision}=await api(route(draft));
  await api(route(draft)+'/draft',{binding,revision,fields:{note:'Work in progress'}});
  await review(api,route(voted),{verdict:'pass',note:'Primary'});
  expire(db);await review(bob,route(voted),{verdict:'pass',note:'Independent'});
  const votes=()=>db.prepare('SELECT * FROM review_decisions ORDER BY id').all();
  const requests=()=>db.prepare('SELECT * FROM trace_requests ORDER BY trace_id').all();
  const before=votes(),sealed=requests(),prior=await api(view(voted.d));
  for(let i=0;i<2;i++) {
    initializeCases(db,0);
    for(const item of [empty,draft,voted]) {
      const b=await api(view(item.d));
      assert.equal(b.flags.includes('citation_gap'),false);
      assert.equal(b.report.causes.some(c=>c.code==='citation_gap'),false);
      assert.equal(b.report.retrieval.provided,2);assert.deepEqual(b.report.retrieval.missing,[]);
      assert.equal(b.report.business,'unknown');
    }
    const cleared=await api(view(empty.d));
    assert.equal(cleared.state,'investigate');assert.equal(cleared.tier,'coverage');assert.equal(cleared.queueId,null);
    assert.equal(db.prepare('SELECT status FROM review_queue WHERE id=?').get(empty.id).status,'archived');
    assert.equal((await api(route(draft))).draft.note,'Work in progress');
    assert.equal((await api(view(draft.d))).queueId,draft.id);
    const actual=await api(view(voted.d));
    assert.equal(actual.queueId,voted.id);assert.equal(actual.state,prior.state);
    assert.deepEqual(votes(),before);assert.deepEqual(requests(),sealed);
  }
  const next=await api('/detection/'+empty.d.traceId+'/review',{});
  assert.notEqual(next.id,empty.id);
  assert.deepEqual((await api(queue+'/'+next.id)).outputs,['Alpha']);
}));
