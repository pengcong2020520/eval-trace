import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { hash, json } from '../app/core/contracts.mjs';
import { startRequest } from '../app/observability/request-trace.mjs';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';

const original={style:'compact',context:{language:'en',facts:['Market','09:00']}};
const config={instructions:hash('v1'),settings:hash('model settings')};
const evaluation={series:'series',topic:'opening hours',cohort:'test',caseId:'market'};
const evaluator=hash('check version');
function sample({trial=1,answer='today',probe=true,attrs,cohort='test',wrapper='',receipt=randomUUID()}={}) {
  const b=startRequest({agentHash:hash('v1'),agentVersion:'1.0',name:'store response',
    sessionId:randomUUID(),input:'Opening times?',businessTaskId:randomUUID()});
  const writer=b.record('generate',{model:'test-only',
    attributes:{...config,payload:hash(json(original)),receipt,...attrs},output:{text:answer}});
  const text=wrapper+answer;
  b.record('assemble',{input:{generationId:writer.spanId},output:{local:{prefix:wrapper},text}});
  b.record('delivery',{output:{text,status:'sent'}});
  b.record('assessment',{attributes:{version:evaluator},output:{checks:[
    {dimension:'facts',id:'time',label:'Keep time',rule:{kind:'retain',value:'09:00'},passed:true},
  ]}});
  if (probe) {
    const row=(style,pass)=>({model:writer.model,status:'scored',receipt:randomUUID(),...config,evaluator,
      payload:hash(json({...original,style})),text:pass?'09:00':'today',checks:[{id:'time',passed:pass}]});
    b.record('contrast',{attributes:{operator:'paired_generation'},input:{writerId:writer.spanId,
      request:structuredClone(original),field:'style',replacement:'detailed',criteria:['time'],evaluator},
      output:{control:row('compact',false),variant:row('detailed',true)}});
  }
  return b.finish({output:text,total:1,evaluation:{...evaluation,trial,cohort}});
}
const using=async fn=>withApplication(async({baseUrl})=>{
  const {token}=await login(baseUrl,'admin');
  const get=path=>request(baseUrl,'/api/v1/'+path,{token});
  const upload=async doc=>{
    await request(baseUrl,'/api/v1/traces',{token,method:'POST',body:doc});
    return get('traces/'+doc.traceId);
  };
  return fn(upload,get);
});
test('paired evidence checks the recorded input, distinct receipts and same scoring contract without changing the grade',async()=>{
  await using(async(upload,get)=>{
    const doc=sample(),{analysis}=await upload(doc);
    assert.equal(analysis.business,'failed');
    assert.equal(analysis.contrasts[0].outcome,'improved');
    assert.equal(analysis.contrasts[0].original,'compact');
    assert.equal(analysis.contrasts[0].before.status,'failed');
    assert.deepEqual(analysis.plans,[]);
    const more=sample({trial:2});
    const v=more.spans.at(-1).output.variant;
    delete v.text;delete v.checks;
    Object.assign(v,{status:'blocked',reason:'invalid record'});
    const blocked=(await upload(more)).analysis.contrasts[0];
    assert.equal(blocked.outcome,'unverified');assert.equal(blocked.reason,'variant_blocked');
    assert.equal(blocked.reported,'neither');
    assert.equal(blocked.after.status,'blocked');
    const series=await get('diagnostics');
    assert.equal(series.sessions.length,2);
    assert.equal(series.sessions[0].requests[0].contrasts[0].outcome,'improved');
    assert(!json(series).includes('compact'));
    assert(series.sessions.every(s=>s.business==='failed'&&s.requests.length===1));
  });
});
test('a changed baseline is never counted as improvement in either diagnostics or studies',async()=>{
  await using(async(upload,get)=>{
    const doc=sample({answer:'Different from the control'});
    const {analysis}=await upload(doc);
    const pair=analysis.contrasts[0];
    assert.equal(pair.reported,'improved');assert.equal(pair.outcome,'unverified');
    assert.equal(pair.reason,'baseline_mismatch');
    const item=(await get('studies/'+doc.traceId)).results.find(r=>r.kind==='paired_generation');
    assert.equal(item.reported,'improved');assert.equal(item.status,'unverified');
    assert.equal(item.baselineMatches,false);assert.equal(item.before.text,'today');
    const series=await get('diagnostics');
    assert.equal(series.sessions[0].requests[0].contrasts[0].outcome,'unverified');
  });
});

test('an unverifiable contrast never becomes a success or a second answer',async()=>{
  await using(async upload=>{
    const mutate=[
      x=>{x.input.request.context.facts=['unknown'];},
      x=>{x.output.control.model='wrong';},
      x=>{x.output.variant.payload=hash('other input');},
      x=>{x.output.variant.evaluator=hash('new');},
      x=>{x.output.variant.receipt=x.output.control.receipt;},
      x=>{x.output.control.text='';},
      x=>{x.output.variant.checks[0].passed='true';},
      x=>{x.output.variant.status='error';},
      x=>{x.output.variant.instructions=hash('edited');},
      x=>{x.input.request.context.language='[REDACTED]';},
      x=>{x.input.field='constructor';},
      x=>{x.input.writerId=x.spanId;},
    ];
    const repeated=sample({trial:99});
    const duplicate=structuredClone(repeated.spans.at(-1));
    duplicate.spanId='bcde712343210004';duplicate.attributes.sequence++;
    repeated.spans.push(duplicate);
    const invalid=await upload(repeated);
    assert.deepEqual(invalid.analysis.contrasts.map(c=>c.outcome),['unverified','unverified']);
    for (const [i,change] of mutate.entries()) {
      const row=sample({trial:i+1,answer:'09:00'});
      change(row.spans.at(-1));
      const {analysis}=await upload(row);
      assert.equal(analysis.contrasts[0].outcome,'unverified');
      assert(!analysis.contrasts[0].after);
      assert.equal(analysis.business,'passed');
    }
  });
});
test('matching repeat inputs require the same cohort, settings and assembly and never expose fingerprints',async()=>{
  await using(async(upload,get)=>{
    const doc=sample({probe:false});
    const second=sample({probe:false,trial:2,answer:'09:00'});
    await upload(doc);await upload(second);
    await upload(sample({probe:false,trial:3,answer:'09:00',wrapper:'Here: '}));
    await upload(sample({probe:false,trial:4,answer:'09:00',attrs:{settings:hash('changed')}}));
    await upload(sample({probe:false,trial:1,cohort:'other',answer:'09:00'}));
    const {sessions}=await get('diagnostics');
    const detail=await get('traces/'+doc.traceId);
    assert(!json(detail.related).includes('"generation"'));
    assert(sessions.every(s=>!('generation' in s.requests[0])));
    assert.equal(sessions.filter(s=>s.requests[0].matched).length,2);
    const a=sessions.find(s=>s.requests[0].traceId===doc.traceId);
    assert.equal(a.requests[0].matched.otherTraceId,second.traceId);
    assert.equal(a.requests[0].matched.count,2);
  });
});
