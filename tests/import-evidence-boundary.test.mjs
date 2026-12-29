import assert from 'node:assert/strict';
import test from 'node:test';
import {digest} from '../app/eval/validation.mjs';
import {trialEvidence} from '../app/core/trial-evidence.mjs';
import {compareCases,summarizeCases} from '../app/eval/paired-statistics.mjs';

function evidence(input) {
  return trialEvidence({}, {input}, {}, null, {planned:null,reasons:[]}, false);
}

test('a label, language, hidden history or file path is not sufficient input evidence',()=>{
  const file={path:'inputs/uploads/sample.txt',content:'limits',sha256:digest('limits')};
  const valid={role:'user',content:'check the limit'};
  for (const input of [
    {messages:[{role:'user',content:' '}]}, {messages:[{role:'user'}]}, [{role:'user',content:''}],
    {messages:[{...valid,content:'[REDACTED]'},valid]}, {messages:[valid],text:'another instruction'},
    {text:'',language:'English'}, {source:'demo',options:['one','two']},
    {businessQuestion:' ',options:['one']}, {businessQuestion:'choose',options:['one',' ']},
    {businessQuestion:'choose',text:'second question'}, {businessQuestion:'choose',attachments:[{path:'input.txt'}]}, {prompt:' ',version:'label'},
    {text:'read',attachments:[{path:file.path}]}, {text:'read',attachments:[{...file,content:'swapped'}]},
    {messages:[{...valid,attachments:[{path:file.path}]}]}
  ]) assert.ok(evidence(input).reasons.includes('INPUT_UNVERIFIED'),JSON.stringify(input));
  for (const input of [{text:'read',language:'English'}, {text:'read',attachments:[file]},
    {messages:[valid]}, [valid], {question:'Does this work?'}, {source:'demo',businessQuestion:'pick one',options:['one','two']}]) assert.deepEqual(evidence(input).reasons,[]);
});

test('implicit repetitions must match per item in both directions',()=>{
  const arm=(sizes,pass)=>summarizeCases(sizes.flatMap((count,index)=>Array.from({length:count},(_,i)=>({
    itemKey:String(index),trialIndex:i,passed:Number(pass),result:evidence('case '+index)
  }))),1);
  for(const [left,right] of [[[2,1,2],[1,2,2]],[[1,2,2],[2,1,2]]]){
    const comparison=compareCases(arm(left,false),arm(right,true));
    assert.equal(comparison.statistics.binary.pairs,1);
    assert.equal(comparison.statistics.binary.fixed,1);
    for(const c of comparison.cases.slice(0,2))assert.ok(c.reasons.includes('REPEAT_COUNT_CHANGED'));
  }
  assert.equal(compareCases(arm([2,1,3],false),arm([2,1,3],true)).statistics.binary.pairs,3);
});
