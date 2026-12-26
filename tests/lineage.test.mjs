import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {startRequest} from '../app/observability/request-trace.mjs';
import {run} from './iteration-support.mjs';
import {selection,note} from './study-support.mjs';
import {evidencePath} from '../app/core/cause-evidence.mjs';
import {knowledgeLink,quoteSources} from '../app/core/path-signals.mjs';

function pipeline(missing=false){
  const r=startRequest({sessionId:randomUUID(),businessTaskId:'lookup',name:'lookup',input:'entry'});
  const select=r.record('select',{output:{ids:['u']}});
  const ctx=r.record('context',{from:missing?undefined:{selectionId:select},output:{evidence:['u']}});
  const writer=r.record('generate',{from:{context:ctx},input:{evidence:['u']},output:{text:'value'}});
  const assembly=r.record('assemble',{from:{generationId:writer},output:{text:'value'}});
  r.record('delivery',{from:{assemblyId:assembly},output:{status:'sent',text:'value'}});
  return r.finish({output:'value'});
}

test('knowledge SDK binds each edge and the server rejects dangling, inconsistent and substituted references',()=>run(async(db,api)=>{
  assert.throws(()=>pipeline(true),/INVALID_LINEAGE/);
  const r=startRequest({lineage:'strict'});
  assert.throws(()=>r.record('context',{from:{selectionId:pipeline().spans[1]}}),/INVALID_LINEAGE/);
  for(const edit of [s=>delete s[2].input.selectionId,s=>s[2].input.selectionId=s[3].spanId,
      s=>s[2].output.evidence=['unknown'],s=>s[2].output.evidence=['u','extra'],s=>s[3].input.evidence=['other'],s=>s[3].input.context=s[1].spanId,
      s=>s[4].input.generationId='missing',s=>delete s[5].input.assemblyId,s=>s[5].output.text='other']){
    const d=pipeline();edit(d.spans);await api('/traces',d,400);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM traces').get().n,0);
  const good=pipeline();await api('/traces',good);
  assert.equal((await api('/badcases/'+good.traceId)).diagnosis.knowledge.state,'explicit');
}));

test('historical candidate requires a unique reproducible ordered match and never supplies a replay link',()=>{
  const d=selection(),[root,pick,ctx,w]=d.spans;
  delete root.metadata.requestTrace.lineage;delete ctx.input.selectionId;
  w.input.evidence=['y'];
  const inspect=()=>knowledgeLink(evidencePath(d.spans));
  assert.equal(inspect().state,'content_match');
  assert.equal(evidencePath(d.spans).selection,undefined);
  pick.output.cards=['extra'];assert.equal(inspect().state,'unbound');
  ctx.output.evidence.push({id:'extra'});w.input.evidence.push('extra');assert.equal(inspect().state,'content_match');
  w.input.evidence.reverse();assert.equal(inspect().state,'unbound');w.input.evidence.reverse();
  ctx.input.selectionId='bad';assert.equal(inspect().state,'broken');delete ctx.input.selectionId;
  pick.input.limit=1;assert.equal(inspect().state,'unverified');pick.input.limit=2;
  d.spans.push({...pick,spanId:'second'});assert.equal(inspect().state,'ambiguous');
});

test('replayed independent assertions locate a dropped item without producer assessments',()=>run(async(db,api)=>{
  const d=note();d.spans.pop();await api('/traces',d);
  const inspect=async()=> (await api('/badcases/'+d.traceId)).diagnosis;
  assert.equal((await inspect()).first,null);
  await api('/detection/'+d.traceId+'/rules',{kind:'retain',phrase:'River',label:'Location',scope:'example'});
  const first=(await inspect()).first;
  assert.equal(first.origin,'isolated_replay');assert.equal(first.stage,'record');
  assert.ok((await api('/studies/'+d.traceId)).results.some(s=>s.id===first.studyId));
}));

test('a quote source and a causal finding are distinct, ambiguous duplicate assemblies stay unbound',()=>{
  const d=note(),p=evidencePath(d.spans);
  p.assembly.output={text:'noon. example',local:{prefix:'noon. ',suffix:''}};
  p.writer.output.text='example';p.delivery.output.text=p.assembly.output.text;
  const evidence=['noon','example','on. ex'].map(quote=>({quote}));
  const panel={spanId:p.delivery.spanId,evidence};
  assert.deepEqual(quoteSources(evidencePath(d.spans),panel).map(s=>s.state),['record','generate','delivery']);
  d.spans.push({...p.assembly,spanId:'duplicate'});
  assert.equal(evidencePath(d.spans).delivered,false);
  assert.deepEqual(quoteSources(evidencePath(d.spans),panel),[]);
});
