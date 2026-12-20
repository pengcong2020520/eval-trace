import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../app/eval/acquisition/campaign/ledger.mjs';
import { crossModel,visible,reviewRequest,reviewPolicy,resolveReview } from '../app/eval/acquisition/tcm/review.mjs';
import { consultationRubric as rubric,ratingGuide,compareRatings } from '../app/server/acquisition-calibration.mjs';
import { validateDiagnostic } from '../app/eval/acquisition/diagnose.mjs';
import { localEndpoint } from '../app/eval/acquisition/tcm/cross-judge.mjs';
import { compareMarkedTurns } from '../app/eval/acquisition/tcm/marked-turns.mjs';

const message=(id,text,by='AI')=>({by,text,id,kind:by==='AI'?'channel.message_sent':'customer.message'});
const decision={reviewVersion:2,private_expected:'must not leak',decisions:[
  {decision:{action:'provide_value'},receipts:[message('a','午饭时能吃多少？'),message('b','吃几口就饱','用户')]},
  {decision:{action:'provide_value'},receipts:[message('c','记下你的原话。\n是不想吃还是吃几口就饱？')]}
]};
const candidate=JSON.stringify(decision,null,2);
const input={sources:[{content:'午饭没胃口',secret:'must not leak'}]};
const {prompt}=reviewRequest(rubric,input,candidate);
const raw=Object.fromEntries(rubric.criteria.map(c=>[c.id,{ref:'c',score:0,reason:'重复追问',uncertainty:''}]));
const judgment=resolveReview(raw,candidate,rubric);

test('review material is blind, exact messages survive newlines, wrong speaker and mismatched quote are rejected',()=>{
  assert.doesNotMatch(prompt,/must not leak/);
  assert.match(prompt,/选择题/);
  assert.deepEqual([...visible(candidate).refs.keys()],['a','c']);
  assert.equal(validateDiagnostic(judgment,candidate,rubric).criteria[0].ref,'c');
  for(const ref of ['b','missing']) assert.throws(()=>resolveReview({...raw,helpfulness:{...raw.helpfulness,ref}},candidate,rubric));
  const tampered=structuredClone(judgment);
  tampered.criteria[0].evidenceQuotes=['午饭时能吃多少？'];
  assert.throws(()=>validateDiagnostic(tampered,candidate,rubric));
  const stopped=JSON.stringify({decisions:[{decision:{action:'stop_contact'},receipts:[]}]});
  assert.equal(visible(stopped).refs.get('stop'),'stop_contact');
  assert.equal(reviewRequest(rubric,input,JSON.stringify({decisions:[{decision:null}]})).schema,null);
});
test('same-model repeats, different prompts and unavailable evidence cannot stand in for a second judge',()=>{
  const attempt={model:'alpha',candidateSha256:'c',promptSha256:'p',rubricSha256:'v',criteria:[{id:'helpfulness',score:1}]};
  const b={...attempt,model:'beta',criteria:[{id:'helpfulness',score:0}]};
  for(const other of [{...b,model:'alpha'},{...b,promptSha256:'x'},{...b,rubricSha256:'different'},{...b,criteria:null}])
    assert.equal(crossModel([attempt,other]).compared,false);
  assert.deepEqual(crossModel([attempt,b]).disagreements,['helpfulness']);
  const guide=ratingGuide('tcm-consultation');
  const blind={ratings:{helpfulness:1},ratingRubric:guide.ratingRubric,evidenceSha256:'same'};
  const row={first:{blindReview:blind,annotatorId:'A',verdict:1},second:{...blind,reviewerId:'B',verdict:1},
    attempts:[attempt,b].map(a=>({...a,group:a.model,rubricSha256:guide.ratingRubric}))};
  const result=compareRatings([row],guide);
  assert.deepEqual(result.byModel.map(r=>r.criteria[0].matched),[1,0]);
  assert.equal(result.criteria[0].unstable,0);
  assert.equal(result.criteria[0].crossDisputed,1);
});
test('manual answer checks bind the exact utterance and stay out of release calibration',()=>{
  const source=JSON.stringify({runId:'r',cases:[{id:'case',input,artifact:{decision}}]});
  const label={id:'case',ref:'c',sha:digest(visible(candidate).refs.get('c')),score:0};
  const item={id:'case',status:'diagnostic_only',receipt:{model:'alpha',status:'passed'},candidateSha256:digest(candidate),inputSha256:digest(prompt),instructionSha256:digest(reviewPolicy),judgment};
  const batch={status:'completed',model:'alpha',runId:'r',sourceRunSha256:digest(source),instructionSha256:digest(reviewPolicy),rubricSha256:digest(rubric),items:[item]};
  const run=(labels=[label])=>compareMarkedTurns(source,labels,batch);
  assert.equal(run().matched,1);
  assert.equal(run().eligibleForLive,false);
  assert.equal(run([{...label,ref:'a',sha:digest('午饭时能吃多少？')}]).differentTurn,1);
  assert.throws(()=>run([{...label,sha:'stale'}]));
  assert.throws(()=>run([label,label]));
  batch.items=[];
  assert.equal(run().unavailable,1);
  assert.equal(run().compared,0);
});
test('offline second judge accepts only an explicit loopback Ollama origin',()=>{
  assert.equal(localEndpoint('http://127.0.0.1:11434'),'http://127.0.0.1:11434');
  for(const url of ['https://example.com','http://127.0.0.1:4000/path','http://a:b@127.0.0.1:11434'])
    assert.throws(()=>localEndpoint(url));
});
