import test from 'node:test';
import assert from 'node:assert/strict';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { digest } from '../app/eval/validation.mjs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const route='/api/v1/experiments';
async function store(baseUrl) {
  const {token}=await login(baseUrl,'admin');
  const api=(path='',body,status=200)=>request(baseUrl,route+path,{token,body,method:body?'POST':'GET',status});
  async function compare(baseline,candidate) {
    const runs=await api('',{baseline,candidate});
    const query='?baseline='+runs.baseline.id+'&candidate='+runs.candidate.id;
    return {comparison:await api('/compare'+query),detail:id=>api('/compare/case'+query+'&itemKey='+id)};
  }
  return {api,compare,token};
}

const rows=fn=>Array.from({length:6},(_,i)=>fn('case-'+i));
const trial=pass=>({pass,elapsedMs:pass?1:50,totalTokens:pass?10:40,costAmount:pass?0.01:0.1,costCurrency:'USD'});
const cases=pass=>rows(id=>({id,input:id,...trial(pass)}));
function excluded(result,reason) {
  assert.equal(result.admission,'diagnostic_only');
  assert.equal(result.statistics.binary.pairs,0);
  assert.equal(result.statistics.binary.pValue,null);
  assert.equal(result.statistics.binary.fixed,0);
  assert.equal(result.buckets.fixed??0,0);
  assert.equal(result.total,6);
  assert.ok(result.warnings.includes(reason),JSON.stringify(result.warnings));
  for(const item of result.items) {
    assert.equal(item.paired,false);
    assert.ok(item.reasons.includes(reason),JSON.stringify(item));
  }
  for(const statistic of Object.values(result.statistics)) {
    assert.equal(statistic.pairs,0);
    assert.equal(statistic.status,'UNDERPOWERED');
  }
}

test('six verified changes still reach the exact test, absent input never enters it',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const same=await compare({cases:cases(false)},{cases:cases(true)});
    assert.equal(same.comparison.statistics.binary.pValue,0.03125);
    assert.equal(same.comparison.statistics.binary.status,'SIGNIFICANT');
    assert.equal(same.comparison.buckets.fixed,6);
    assert.equal(same.comparison.admission,'diagnostic_only');
    for(const missing of [{},{input:'   '},{input:{}},{input:[]},{inputSha256:'arbitrary-id'}]) {
      const unknown=rows(id=>({id,...missing,...trial(true)}));
      const {comparison}=await compare({cases:cases(false)},{cases:unknown});
      excluded(comparison,'INPUT_UNVERIFIED');
      excluded((await compare({cases:unknown.map(row=>({...row,pass:false}))},{cases:unknown})).comparison,'INPUT_UNVERIFIED');
    }
  });
});

test('trial input and rule evidence survive conflicting report headers, including nonrepresentative trials',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const baseline={repeat:2,cases:rows(id=>({id,input:id,trials:[trial(false),trial(true)]}))};
    for(const conflicting of [id=>({input:'actual '+id}),id=>({prompt:'actual '+id}),id=>({inputSha256:digest('actual '+id)})]) {
      const {comparison,detail}=await compare(baseline,{repeat:2,cases:rows(id=>({id,input:id,
        trials:[trial(true),{...trial(true),...conflicting(id)}]}))});
      const evidence=await detail('case-0');
      const actual=conflicting('case-0');
      if(actual.input||actual.prompt) {
        assert.equal(evidence.candidate[1].result.input,'actual case-0');
        assert.equal(evidence.candidate[1].result.inputHash,digest('actual case-0'));
      }
      excluded(comparison,'INPUT_CONFLICT');
      assert.ok(evidence.reasons.includes('INPUT_CONFLICT'));
    }
    for(const second of [id=>({input:'other '+id}),()=>({})]) {
      const {comparison}=await compare(baseline,{repeat:2,cases:rows(id=>({id,
        trials:[{input:id,...trial(true)},{...trial(true),...second(id)}]}))});
      excluded(comparison,second('test').input?'INPUT_CONFLICT':'INPUT_UNVERIFIED');
    }
  });
});

test('repeats bind each item even when the two run headers match or k is smaller',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare,api}=await store(baseUrl);
    const baseline={repeat:2,k:1,cases:rows(id=>({id,input:id,trials:[trial(true),trial(false)]}))};
    for(const observations of [[trial(true)],[trial(true),trial(true),trial(true)]]) {
      const {comparison}=await compare(baseline,{repeat:2,k:1,cases:rows(id=>({id,input:id,trials:observations}))});
      excluded(comparison,'TRIAL_COUNT_MISMATCH');
      assert.equal(comparison.items[0].after.total,observations.length);
      assert.equal(comparison.items[0].after.passed,null);
      assert.equal(comparison.items[0].after.planned,2);
      const detail=await api('/'+comparison.candidate.id);
      assert.equal(detail.items[0].passed,null);
      assert.equal(detail.summary.l1,null);
      assert.equal(detail.summary.passAtK,null);
    }
    excluded((await compare(baseline,{repeat:1,cases:cases(true)})).comparison,'REPEAT_COUNT_CHANGED');
    const repeated={repeat:2,cases:rows(id=>({id,input:id,trials:[trial(true),trial(true)]}))};
    assert.equal((await compare(baseline,repeated)).comparison.statistics.binary.pValue,0.03125);
    for(const extra of [{total:3},{repeat:3},{repeatK:3}]) {
      const candidate={...repeated,cases:repeated.cases.map(item=>({...item,...extra}))};
      excluded((await compare(baseline,candidate)).comparison,'TRIAL_COUNT_MISMATCH');
    }
    const implicit=n=>({cases:rows(id=>({id,input:id,trials:Array.from({length:n},()=>trial(n===1))}))});
    excluded((await compare(implicit(2),implicit(1))).comparison,'REPEAT_COUNT_CHANGED');
    excluded((await compare(implicit(1),implicit(2))).comparison,'REPEAT_COUNT_CHANGED');
    for(const extra of [{trialIndex:0},{trialId:'duplicate'},{trial:1}]) {
      const candidate={...repeated,cases:repeated.cases.map(item=>({...item,trials:item.trials.map(t=>({...t,...extra}))}))};
      excluded((await compare(baseline,candidate)).comparison,'TRIAL_INDEX_CONFLICT');
    }
  });
});

test('a changed scoring condition or binding cannot masquerade as a repair',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const rule={mustInclude:['date'],expectedStatus:'completed'};
    const other={mustInclude:['answer']};
    const withRule=(pass,assertions)=>({cases:cases(pass).map(row=>({...row,assertions}))});
    const baseline=withRule(false,rule);
    assert.equal((await compare(baseline,withRule(true,{expectedStatus:'completed',mustInclude:['date']}))).comparison.buckets.fixed,6);
    for(const key of ['assertions','l1Assertions','assertionSpec']) {
      const candidate={cases:cases(true).map(row=>({...row,[key]:other}))};
      excluded((await compare(baseline,candidate)).comparison,'SCORING_CHANGED');
    }
    excluded((await compare(baseline,{cases:rows(id=>({id,input:id,assertions:rule,
      trials:[{...trial(true),assertions:other}]}))})).comparison,'SCORING_CONFLICT');
    for(const field of ['rubricDigest','judgeDigest','conditionDigest']) {
      const pair=await compare({...baseline,[field]:digest('old')},{...withRule(true,rule),[field]:digest('new')});
      excluded(pair.comparison,'SCORING_CHANGED');
      const actual=await pair.detail('case-0');
      assert.equal(actual.baseline[0].result.scoringEvidence[field],digest('old'));
      assert.equal(actual.candidate[0].result.scoringEvidence[field],digest('new'));
    }
    const bound=(pass,label)=>({cases:cases(pass).map(row=>({...row,inputBindingSha256:digest(label)}))});
    excluded((await compare(bound(false,'first'),bound(true,'second'))).comparison,'INPUT_CHANGED');
  });
});

test('valid subselection alone determines all paired metrics and cannot inherit a frozen input over a contradictory trial',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare,token}=await store(baseUrl);
    const post=(path,body)=>request(baseUrl,'/api/v1/datasets'+path,{token,body,method:'POST'});
    const set=await post('',{name:'bound cases',kind:'regression'});
    const assertions={mustInclude:['date']};
    await post('/'+set.id+'/import',{items:rows(itemKey=>({itemKey,input:itemKey,assertions}))});
    const {id:versionId}=await post('/'+set.id+'/versions',{});
    const arm=pass=>({versionId,cases:rows(id=>({id,input:id,trials:[{...trial(pass),input:pass&&id!=='case-0'?'different':id}]}))});
    const {comparison,detail}=await compare(arm(false),arm(true));
    assert.equal(comparison.buckets.fixed,1);
    assert.equal(comparison.statistics.binary.pValue,1);
    for(const statistic of Object.values(comparison.statistics))assert.equal(statistic.pairs,1);
    assert.equal((await detail('case-1')).candidate[0].result.input,'different');
    assert.equal(comparison.candidate.pairedSummary.samples,1);
  });
});

test('a declared total, an aggregate or a blocked task cannot replace missing observations',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const complete=pass=>({repeatK:2,cases:rows(id=>({id,input:id,trials:[trial(pass),trial(pass)]}))});
    const before=complete(false);
    const aggregated={repeatK:2,cases:cases(true).map(row=>({...row,total:2,successes:2}))};
    excluded((await compare(before,aggregated)).comparison,'OUTCOME_UNVERIFIED');
    const changed={...complete(true),cases:complete(true).cases.map(row=>({...row,successes:1}))};
    excluded((await compare(before,changed)).comparison,'OUTCOME_UNVERIFIED');
    for (const extra of [{status:'blocked'},{status:'cancelled'},{passed:false},{status:'unconfirmed'}]) {
      excluded((await compare({cases:cases(false)},{cases:cases(true).map(row=>({...row,...extra}))})).comparison,'OUTCOME_UNVERIFIED');
    }
    for (const extra of [{config:{repeatK:3}},{sampleCount:18}]) {
      excluded((await compare(before,{...complete(true),...extra})).comparison,'TRIAL_COUNT_MISMATCH');
    }
    const fresh=await compare(before,complete(true));
    assert.equal(fresh.comparison.statistics.binary.fixed,6);
  });
});

test('the execution binding includes all turns, file bytes and the observed revision',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const attachment={path:'inputs/uploads/book.txt',content:'real text',sha256:digest('real text')};
    const history=[{role:'user',content:'Keep the date'},{role:'assistant',content:'Understood'}];
    const arm=(pass,alter=()=>({}))=>({cases:rows(id=>{
      const messages=[...history,{role:'user',content:id}];
      const input={messages,attachments:[attachment],revision:'Include timezone'};
      const binding={prompt:id,initialHistory:history,attachments:[attachment],revision:input.revision};
      return {id,input,trials:[{...trial(pass),inputSha256:digest({messages}),inputBindingSha256:digest(binding),
        revisionHistory:[input.revision],...alter(binding)}]};
    })});
    const good=await compare(arm(false),arm(true));
    assert.equal(good.comparison.statistics.binary.fixed,6);
    for (const alter of [()=>({revisionHistory:[]}),()=>({inputHash:digest('other')}),
      binding=>({inputBindingSha256:digest({...binding,attachments:[]})}),
      binding=>({inputBindingSha256:digest({...binding,initialHistory:[]})})]) {
      excluded((await compare(arm(false,alter),arm(true,alter))).comparison,'INPUT_CONFLICT');
    }
    const plain=(pass,initialHistory)=>({cases:cases(pass).map(({input,...row})=>({...row,prompt:input,initialHistory}))});
    excluded((await compare(plain(false,history),plain(true,history.slice(1)))).comparison,'INPUT_CHANGED');
    const revised=(pass,revision)=>({cases:cases(pass).map(row=>({...row,revisionHistory:[revision]}))});
    excluded((await compare(revised(false,'keep the date'),revised(true,'remove the date'))).comparison,'INPUT_CHANGED');
    const raw=cases(false).map(row=>({...row,input:{text:row.id}}));
    const encoded=cases(true).map(row=>({...row,input:JSON.stringify({text:row.id})}));
    excluded((await compare({cases:raw},{cases:encoded})).comparison,'INPUT_CHANGED');
  });
});

test('reported dataset labels never pool a changed judge, rule or prompt on the diagnostic frontier',async()=>{
  await withApplication(async({baseUrl})=>{
    const {api,compare}=await store(baseUrl);
    const arm=(pass,rule)=>({datasetSha256:digest('claimed'),cases:cases(pass).map((r,index)=>({...r,
      pass:pass||index===0,checks:[{id:'fact',rule:{kind:'retain',value:rule},passed:pass||index===0}]}))});
    const before=arm(false,'River');
    excluded((await compare(before,arm(true,'different'))).comparison,'SCORING_CHANGED');
    assert.deepEqual((await api('/pareto')).diagnostic,[]);
    const same=await api('',arm(true,'River'));
    assert.equal((await api('/pareto')).diagnostic.length,1);
    const later=await api('',{...arm(true,'River'),judge:{id:'model',version:'new'}});
    excluded(await api('/compare?baseline='+same.id+'&candidate='+later.id),'SCORING_CHANGED');
    await api('',{...arm(true,'River'),cases:arm(true,'River').cases.map(r=>({...r,input:r.id+'?'}))});
    assert.equal((await api('/pareto')).diagnostic.flat().length,2);
  });
});

test('old trial rows missing the per-trial evidence checks remain readable without inheriting verification',async()=>{
  await withApplication(async({baseUrl,dataDir})=>{
    const {api}=await store(baseUrl);
    const {baseline,candidate}=await api('',{baseline:{cases:cases(false)},candidate:{cases:cases(true)}});
    const db=new DatabaseSync(join(dataDir,'eval-trace.sqlite'));
    try {
      db.prepare("UPDATE trials SET result_json=json_remove(result_json,'$.planned','$.reasons','$.scoringHash') WHERE experiment_id=?").run(baseline.id);
      db.prepare(`UPDATE experiments SET config_json=json_remove(config_json,'$.evidenceSha256'),
        summary_json=json_remove(summary_json,'$.validSamples','$.validCases') WHERE id=?`).run(baseline.id);
    } finally {db.close();}
    const query='?baseline='+baseline.id+'&candidate='+candidate.id;
    excluded(await api('/compare'+query),'OUTCOME_UNVERIFIED');
    const detail=await api('/compare/case'+query+'&itemKey=case-0');
    assert.equal(detail.baseline[0].result.input,'case-0');
    assert.equal(detail.paired,false);
    assert.equal((await api('/'+baseline.id)).summary.validSamples,0);
    const old=(await api()).items.find(row=>row.id===baseline.id);
    assert.equal(old.summary.validSamples,0);
    assert.equal(old.summary.l1,null);
    assert.equal(old.summary.samples,6);
  });
});

test('a trial cannot override just one input field or reorder a numbered observation silently',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const before={cases:cases(false)};
    for(const extra of [{history:[{role:'user',content:'different context'}]},{attachments:[{path:'missing.txt'}]},
      {revision:'use another value'},{initialHistory:[{role:'system',content:'hidden'}]}]) {
      const candidate={cases:rows(id=>({id,input:id,trials:[{...trial(true),...extra}]}))};
      const {comparison}=await compare(before,candidate);
      assert.equal(comparison.statistics.binary.pairs,0,JSON.stringify(extra));
      assert.ok(comparison.items.every(c=>c.reasons.includes('INPUT_CONFLICT')||c.reasons.includes('INPUT_UNVERIFIED')));
    }
    const numbered=(pass,order)=>({repeatK:2,cases:rows(id=>({id,input:id,
      trials:order.map(trialIndex=>({...trial(pass),trialIndex,output:id+'-'+trialIndex}))}))});
    const {comparison,detail}=await compare(numbered(false,[0,1]),numbered(true,[1,0]));
    assert.equal(comparison.statistics.binary.fixed,6);
    const evidence=await detail('case-0');
    assert.deepEqual(evidence.candidate.map(t=>t.result.output),['case-0-0','case-0-1']);
    assert.deepEqual(evidence.candidate.map(t=>t.result.reportedTrialIndex),[0,1]);
  });
});

test('blocked evidence keeps the original claim in the detail without publishing an L1 score',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare,token}=await store(baseUrl);
    const {detail}=await compare({cases:cases(false)},{cases:cases(true).map(row=>({...row,status:'blocked'}))});
    const entry=await detail('case-0');
    const trace=trial=>request(baseUrl,'/api/v1/traces/'+trial.traceId,{token});
    assert.equal(entry.paired,false);
    assert.equal(entry.candidate[0].result.passed,true);
    assert.equal(entry.candidate[0].status,'blocked');
    assert.deepEqual((await trace(entry.candidate[0])).scores,[]);
    assert.equal((await trace(entry.baseline[0])).scores[0].value,0);
  });
});

test('matched mixed-format controls retain four pairs and both regressions with the exact original trial counts',async()=>{
  await withApplication(async({baseUrl})=>{
    const {compare}=await store(baseUrl);
    const single=(id,pass,input=id)=>({id,input,...trial(pass)});
    const before={cases:[single('1',true),single('2',false),single('3',true),single('4',false),
      {id:'5',input:'5',trials:[trial(true),trial(true)]}]};
    const after={cases:[single('1',false),single('2',true),single('3',true,'changed'),single('4',false),
      {id:'5',input:'5',trials:[trial(true),{...trial(false),disagreement:true}]}]};
    const {comparison}=await compare(before,after);
    assert.equal(comparison.statistics.binary.pairs,4);
    assert.equal(comparison.buckets.fixed,1);
    assert.equal(comparison.buckets.regressed,2);
    assert.equal(comparison.buckets.inputChanged,1);
    assert.equal(comparison.buckets.stillFailing,1);
    assert.equal(comparison.buckets.highVariance,1);
    assert.equal(comparison.buckets.disagreement,1);
    assert.equal(comparison.candidate.summary.samples,6);
    assert.equal(comparison.candidate.pairedSummary.validSamples,5);
  });
});
