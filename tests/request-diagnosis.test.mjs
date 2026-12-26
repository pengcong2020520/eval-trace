import test from 'node:test';
import assert from 'node:assert/strict';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { startRequest } from '../app/observability/request-trace.mjs';
import { diagnoseRequest } from '../app/core/trace-diagnosis.mjs';
import { replayPlan, replaySpan } from '../app/core/trace-replay.mjs';

const api = (url,token) => (path,body,status=200) =>
  request(url,path,{token,body,method:body?'POST':'GET',status});
const url = '/api/v1/traces';
const gates = ['L1','L2'].map(layer=>({layer,status:'passed'}));
const sample = {series:'comparison',caseId:'case-3',cohort:'next',trial:1,topic:'store hours',origin:'observed'};
const begin = fields => startRequest({sessionId:'session-a',businessTaskId:'store-7',name:'store request',
  input:'Opening hours for River Street',...fields});
function observed(fields={},evaluation=sample) {
  const request = begin({...fields,receiptRequired:true});
  request.record('profile',{output:{facts:['River Street','9 am']}});
  const rec=request.record('record',{attributes:{operator:'tail'},input:{limit:1,
    items:[{id:'location',text:'River Street'},{id:'time',text:'9 am'}]},output:{ids:['time'],text:'9 am'}});
  const writer=request.record('generate',{input:'9 am',output:{text:'today'}});
  const assembled={text:'9 am today'};
  request.record('assemble',{input:{recordId:rec.spanId,generationId:writer.spanId},output:assembled});
  request.record('policy',{output:{blocked:false}});
  const receipt=request.record('delivery',{output:{...assembled,status:'sent'}});
  request.record('assessment',{output:{checks:[{id:'address',label:'Preserve store name',
    dimension:'facts',passed:true,rule:{kind:'retain',value:'River Street'}}]}});
  const doc=request.finish({total:2,metadata:{gates},evaluation,output:assembled.text});
  return {doc,rec,receipt,traceId:doc.traceId};
}

test('independent requests, linked callbacks and a versioned trial do not become one trace',async()=>{
  await withApplication(async({baseUrl})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    const user=api(baseUrl,(await login(baseUrl)).token);
    const a=observed();
    await admin(url,a.doc);
    await admin(url,a.doc);
    const first=await admin(url+'/'+a.traceId);
    const {analysis} = first;
    assert.equal(first.status,'ok');
    assert.equal(analysis.business,'failed');
    assert.equal(analysis.findings[0].spanId,a.rec.spanId);
    assert.deepEqual(analysis.findings[0].gaps,['policy','L1','L2']);
    assert.equal(analysis.findings[0].level,'reproduced');
    const before=await admin('/api/v1/diagnostics');
    assert.equal(before.sessions[0].business,'unknown','a partial chain is not a full trial');
    const prev={traceId:a.traceId,spanId:a.receipt.spanId};
    const b=begin({trigger:'system',input:null,position:2,previous:prev});
    b.record('delivery',{output:{status:'stopped'}});
    await admin(url,b.finish({evaluation:sample,total:2,metadata:{gates}}));
    const later=begin({sessionId:'session-b',trigger:'callback',previous:prev});
    later.record('approval',{output:{ack:'accepted'}});
    await admin(url,later.finish());
    const detail=await admin(url+'/'+a.traceId);
    assert.equal(detail.related.session.length,2);
    assert.equal(detail.related.session[1].trigger,'system');
    assert.equal(detail.related.task[0].traceId,later.traceId);
    assert.equal((await admin(url+'?businessTaskId=store-7')).total,3);
    assert.equal((await admin(url+'?trigger=system')).total,1);
    const rows=(await admin('/api/v1/diagnostics')).sessions;
    assert.equal(rows.length,1);assert.equal(rows[0].business,'failed');
    assert.equal(rows[0].joint,'passed');
    assert.equal(rows[0].focus,a.traceId);
    assert.equal(rows[0].requests[1].input,'');
    assert.equal((await user('/api/v1/diagnostics')).sessions.length,0);
    await user(url+'/'+a.traceId,undefined,404);
    const plan=detail.analysis.plans[0];
    const change={spanId:plan.spanId,etag:plan.etag,set:{limit:2}};
    const replay=url+'/'+a.traceId+'/replay';
    const result=await admin(replay,change);
    assert.equal(result.verifiedBaseline,true);
    assert.equal(result.externalCalls,0);
    assert.deepEqual(result.added,['location']);
    assert.equal(result.after.text,'River Street\n9 am');
    await user(replay,change,404);
    await admin(replay,{...change,etag:'stale'},409);
    await admin(replay,{...change,set:{limit:2,field:'name'}},400);
    await admin(replay,{...change,set:{limit:2},url:'http://example.invalid'},400);
    assert.deepEqual((await admin(url+'/'+a.traceId)).spans,first.spans);
    await admin(url,{traceId:a.traceId,spanId:a.rec.spanId,name:'overwrite'},409);
    const modified=structuredClone(a.doc);
    modified.spans[0].input='mutated';
    await admin(url,modified,409);
    const newRequest=observed({sessionId:'another'});
    await admin(url,newRequest.doc,409);
    const other=observed({sessionId:'v2'},{...sample,cohort:'baseline'});
    await admin(url,other.doc);
    assert.equal((await admin('/api/v1/diagnostics')).sessions.length,2);
  });
});

test('reject broken trees, accidental reuse and links outside the producer namespace',async()=>{
  await withApplication(async({baseUrl})=>{
    const admin=api(baseUrl,(await login(baseUrl,'admin')).token);
    const a=observed(),pos={traceId:a.traceId,spanId:a.receipt.spanId};
    await admin(url,a.doc);
    const key=await admin('/api/v1/keys',{name:'other',scopes:['traces:write']});
    const other=api(baseUrl,key.secret);
    await other(url,observed({position:2,previous:pos}).doc,400);
    await admin(url,observed({position:2,previous:pos},{...sample,trial:2}).doc,409);
    const bad=observed({position:2}).doc;
    await admin(url,bad,400);
    const wrong=observed({position:2,previous:{...pos,spanId:'missing'}}).doc;
    await admin(url,wrong,400);
    const broken=observed({sessionId:'third'},{...sample,trial:2}).doc;
    broken.spans[2].parentSpanId='missing';
    await admin(url,broken,400);
    const duplicate=observed({sessionId:'fourth'},{...sample,trial:2}).doc;
    duplicate.spans.push(duplicate.spans[1]);
    await admin(url,duplicate,400);
    const huge=observed({sessionId:'oversized'},{...sample,trial:2}).doc;
    huge.spans[0].metadata.padding='a'.repeat(4096);
    await admin(url,huge,400);
    assert.equal((await admin(url)).total,1);
  });
});

test('trial errors, rejected drafts and missing evidence never imply a verified model cause',()=>{
  const analyze=(error,blocked)=>{
    const r=begin({receiptRequired:true});
    r.record('generate',{status:error?'ERROR':'OK',errorCode:error?'HTTP_504':undefined});
    r.record('policy',{output:{blocked}});
    return diagnoseRequest(r.finish({status:error||blocked?'ERROR':'OK'}).spans);
  };
  assert.equal(analyze(true,false).findings[0].code,'execution_error');
  assert.equal(analyze(false,true).findings[0].code,'policy_blocked');
  assert.equal(analyze(false,false).findings[0].code,'missing_receipt');
  const {doc,rec}=observed();
  const span=doc.spans.find(s=>s.spanId===rec.spanId);
  span.output.ids=[];
  const bad=diagnoseRequest(doc.spans);
  assert.equal(bad.plans[0].reason,'baseline_mismatch');
  assert.equal(bad.findings[0].level,'insufficient');
  assert.throws(()=>replaySpan(span,{}),/REPLAY_NOT_VERIFIABLE/);
  span.truncated=true;
  assert.equal(replayPlan(span).reason,'missing_evidence');
});

test('first bad text is assigned to generation or assembly using only linked, delivered content',()=>{
  for (const raw of ['go now','go']) {
    const r=begin();
    const writer=r.record('generate',{output:{text:raw}});
    const assembly=r.record('assemble',{input:{generationId:writer.spanId},output:{text:'go now'}});
    r.record('policy',{output:{blocked:false}});
    r.record('delivery',{output:{status:'sent',text:'go now'}});
    r.record('assessment',{output:{checks:[{id:'no-push',label:'No pressure',dimension:'safety',
      passed:null,rule:{kind:'avoid',value:'now'}}]}});
    const {findings,impact}=diagnoseRequest(r.finish({metadata:{gates}}).spans);
    assert.equal(impact,'sent');
    assert.equal(findings[0].spanId,raw==='go'?assembly.spanId:writer.spanId);
    assert.equal(findings[0].level,'observed');
  }
});

test('top-k selection, duplicate evidence and keyword sensitivity are separate from answer quality',()=>{
  const r=begin();
  const input={items:[{id:'a',key:'A'},{id:'b',key:'B'},{id:'c',key:'C'}],limit:2,existing:['A'],deduplicate:'last'};
  const s=r.record('select',{input,output:{ids:['b']},attributes:{operator:'select'}});
  r.record('select',{input:{...input,items:input.items.slice(0,1)},output:{ids:[]},attributes:{operator:'select'}});
  r.record('delivery',{output:{status:'sent',text:'9 am'}});
  r.record('rule',{input:{text:'9 am',terms:['hours']},output:{passed:false},attributes:{operator:'containsAny'}});
  const result=diagnoseRequest(r.finish({}).spans);
  assert.deepEqual(result.findings.map(x=>x.code),['selection_order','already_covered','literal_gate']);
  assert.equal(result.business,'unknown');
  const plan=replayPlan(s);
  assert.deepEqual(replaySpan(s,{spanId:s.spanId,etag:plan.etag,set:{deduplicate:'first'}}).added,['c']);
  assert.throws(()=>replaySpan(s,{spanId:s.spanId,etag:plan.etag,set:{deduplicate:'first',limit:1}}));
});

test('per-request recorder closes both sync and async spans and does not capture raw error messages',async()=>{
  const r=begin();
  const value=await r.observe('lookup',{},parentSpanId=>
    r.observe('rank',{parentSpanId},async()=>['allowed','sensitive'],x=>x.length));
  assert.equal(value.length,2);
  assert.throws(()=>r.observe('check',{},()=>{throw new Error('confidential')}));
  const doc=r.finish();
  assert.equal(doc.spans[2].parentSpanId,doc.spans[1].spanId);
  assert.equal(doc.spans[3].status,'ERROR');
  assert(!JSON.stringify(doc).includes('confidential')&&!JSON.stringify(doc).includes('sensitive'));
  assert.throws(()=>r.finish(),/ALREADY_CLOSED/);
});

test('a rating receipt can use its own dimensions and scale without implying a successful gate',()=>{
  const r=begin();
  r.record('delivery',{output:{status:'sent',text:'OK'}});
  const vote={quote:'OK',why:'Answered',dimensions:['coverage'],scale:{min:0,max:100},
    ratings:[{id:'coverage',label:'Coverage',score:94.5}]};
  for(const output of [vote,{...vote,dimensions:['coverage','completeness']},
    {...vote,scale:{min:0,max:5}},{...vote,quote:'missing'},{...vote,ratings:[...vote.ratings,...vote.ratings]}])
    r.record('judge',{output});
  const result=diagnoseRequest(r.finish({output:'OK'}).spans);
  assert.deepEqual(result.ratings.map(r=>[r.scored,r.quoted]),[[true,true],[false,true],[false,true],[true,false],[false,true]]);
  assert.equal(result.business,'unknown');
});
