import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { make,run,queue } from './iteration-support.mjs';

const uncover=doc=>{
  doc.spans=doc.spans.filter(n=>n.attributes?.stage!=='assessment');
  return doc;
};
const rule={label:'Retain target',kind:'retain',phrase:'North',scope:'example'};
const checks=id=>'/detection/'+id;
const detail=doc=>'/badcases/'+doc.traceId;

test('a silent final turn exposes the unscored answer without inventing an error or leaking labels',()=>run(async(db,api,bob)=>{
  const sessionId=randomUUID(),answer=uncover(make('1.0.0','Saturday',{sessionId,total:2}));
  const end=uncover(make('1.0.0','',{sessionId,total:2,previous:answer.spans[0],input:'thanks'}));
  end.spans.at(-1).output={status:'stopped'};
  await api('/traces',answer);
  assert.equal((await api('/detection')).gaps,0);
  await api('/traces',end);
  const row=await api(detail(answer));
  assert.equal(row.tier,'coverage');assert.equal(row.report.business,'unknown');
  assert.ok(row.flags.includes('missing_assessment'));assert.equal(row.queueId,null);
  assert.equal((await api('/detection')).gaps,1);
  assert.equal((await api('/badcases?tier=coverage')).total,1);
  const path=checks(answer.traceId);
  await bob('/detection',null,403);await bob(path+'/review',{},403);
  await api(path+'/judge',{reference:'North on Saturday'},409);
  const {id}=await api(path+'/review',{});
  assert.equal((await api(path+'/review',{})).id,id);
  assert.deepEqual((await bob(queue+'/'+id)).outputs,['Saturday']);
  assert.doesNotMatch(JSON.stringify(await bob(queue+'/'+id)),/missing_assessment|unscored/);
  assert.equal((await api(detail(answer))).state,'pending');
}));

test('server-owned checks catch an escaped reply without producer labels and remain scoped across versions',()=>run(async(db,api,bob)=>{
  const source=uncover(make('1.0.0','Saturday'));
  await api('/traces',source);
  const path=checks(source.traceId);
  await bob(path+'/rules',rule,403);
  await api(path+'/rules',{...rule,scope:'global'},400);
  const {rule:id,count}=await api(path+'/rules',rule);
  assert.equal(count,1);
  await api(path+'/rules',rule,409);
  for(const doc of [source,make('2.0.0','Saturday',{rule:false})]){
    await api('/traces',doc);
    const d=await api(detail(doc));
    assert.equal(d.tier,'anomaly');assert.equal(d.report.business,'failed');
    assert.ok(d.flags.includes('independent_failure')&&d.flags.includes('escaped')&&d.urgent);
    assert.equal(d.report.independent[0].id,id);
    assert.doesNotMatch(JSON.stringify(await bob(queue+'/'+d.queueId)),/Retain target|North|escaped/);
  }
  const other=uncover(make('3.0.0','Saturday'));other.spans[0].agentId='another-agent';
  const channel=uncover(make('4.0.0','Saturday',{channel:'phone'}));
  for(const doc of [other,channel]){
    await api('/traces',doc);
    assert.equal((await api(detail(doc))).report.independent.length,0);
  }
  const d=await api('/detection');
  assert.equal(d.failed,2);assert.equal(d.checked,2);
  await api(checks(id)+'/retire',{});
  const next=uncover(make('5.0.0','Saturday'));await api('/traces',next);
  assert.equal((await api(detail(next))).report.independent.length,0);
  assert.ok((await api(detail(source))).flags.includes('escaped'));
}));

test('partial telemetry is discoverable but cannot qualify as a sealed regression',()=>run(async(db,api)=>{
  const traceId=randomUUID();
  await api('/traces',{traceId,spans:[{traceId,spanId:'abc',name:'external',input:'in',output:'out'}]});
  const summary=await api('/detection');
  assert.ok(summary.external.some(r=>r.traceId===traceId&&r.source==='http'));
  await api('/badcases/'+traceId,null,404);
  await api(checks(traceId)+'/rules',rule,404);
}));
