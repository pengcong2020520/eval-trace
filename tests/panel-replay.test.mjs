import test from 'node:test';
import assert from 'node:assert/strict';
import {hash,json} from '../app/core/contracts.mjs';
import {make,run,queue} from './iteration-support.mjs';

const text='Opens at noon';
const input='When does River open?';
const target=(version='1.0.0')=>{
  const d=make(version,text);d.spans.pop();return d;
};
function pair(second=0,dialogue=[['user',input],['ai',text]]){
  const rubric='Blind review',task='Keep the location';
  const binding=hash(json([rubric,{task,dialogue}]));
  return {rubric,task,maxScore:2,dimensions:[
    {name:'location',minimum:2,blocking:true},{name:'style',minimum:1,blocking:false}],
    votes:[0,second].map((s,i)=>({model:'reviewer-'+i,receipt:'receipt-'+i,input:binding,quote:'at noon',scores:[s,0]}))};
}
const path=d=>'/detection/'+d.traceId+'/panel';
const get=d=>'/badcases/'+d.traceId;

test('archived consensus can send a silent miss to review without certifying ground truth or leaking the verdict',()=>run(async(db,api,bob)=>{
  const d=target();await api('/traces',d);
  await bob(path(d),pair(),403);
  const panel=await api(path(d),pair());
  assert.equal(panel.status,'flagged');assert.equal(panel.admission,'diagnostic_only');
  assert.deepEqual(await api(path(d),pair()),panel);
  await api(path(d),pair(2),409);
  const [group]=(await api('/detection')).panels;
  assert.equal(group.total,1);assert.equal(group.flagged,1);assert.equal(group.failed+group.passed,0);
  assert.equal((await api('/badcases?flag=panel_failure')).total,1);
  const result=await api(get(d));
  assert.equal(result.report.business,'unknown');assert.equal(result.tier,'anomaly');
  assert.ok(result.flags.includes('panel_failure'));assert.equal(result.report.panel.rows.length,2);
  assert.equal(result.diagnosis.first,null);
  const l2=result.report.evaluation.gates[1];
  assert.equal(l2.votes,2);assert.equal(l2.observed,'failed');
  assert.equal(l2.reported,'passed');assert.equal(l2.reason,'disagreement');
  assert.equal(l2.status,'unknown');
  assert.deepEqual(l2,(await api('/traces/'+d.traceId)).evaluation.gates[1]);
  assert.doesNotMatch(json(await bob(queue+'/'+result.queueId)),/location|reviewer-0|panel_failure|flagged/);
  const other=target('2.0.0');await api('/traces',other);
  await api(path(other),pair(),409);
  const changed=pair();changed.dimensions[0].minimum=1;
  changed.votes.forEach(v=>v.receipt+='new');
  await api(path(other),changed,409);
  assert.equal((await api(get(other))).report.panel,undefined);
}));

test('never accept a swapped answer, rubric, ungrounded quote, bad scale or duplicate model as two votes',()=>run(async(db,api)=>{
  const d=target();await api('/traces',d);
  for(const edit of [b=>b.task+='!',b=>b.rubric+='!',b=>b.ownerId='fake',b=>b.votes.pop(),
    b=>b.votes[1].quote='not in reply',b=>b.votes[1].model='REVIEWER-0',b=>b.votes[1].receipt='receipt-0',
    b=>b.votes[1].scores=[3,1],b=>b.votes[1].scores=[true,1],b=>b.dimensions[0].minimum=0,
    b=>b.dimensions[0].name='style',b=>b.votes[1].input='other']){
    const body=pair();edit(body);await api(path(d),body,400);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM archived_votes').get().n,0);
  const split=await api(path(d),pair(2));
  assert.equal(split.status,'split');
  assert.ok((await api(get(d))).flags.includes('panel_dispute'));
}));

test('full conversation includes trailing user utterances and archived agreement cannot supply missing evidence',()=>run(async(db,api)=>{
  const first=make('1.0.0',text,{total:2});first.spans.pop();
  await api('/traces',first);await api(path(first),pair(),409);
  const end=make('1.0.0','',{previous:first.spans[0],sessionId:first.spans[0].sessionId,input:'done'});
  end.spans.pop();end.spans.at(-1).output={status:'stopped'};
  await api('/traces',end);await api(path(end),pair(),409);
  await api(path(first),pair(),400);
  const data=pair(2,[['user',input],['ai',text],['user','done']]);data.votes[0].scores[0]=2;
  const panel=await api(path(first),data);
  assert.equal(panel.status,'clear');assert.equal(panel.rows[1].status,'flagged');
  const row=await api(get(first));
  assert.equal(row.report.evaluation.gates[1].status,'passed');
  assert.equal(row.report.evaluation.gates[1].votes,2);
  assert.equal(row.tier,'coverage');assert.equal(row.report.business,'unknown');
}));
