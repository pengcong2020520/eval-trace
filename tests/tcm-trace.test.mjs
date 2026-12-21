import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { business } from '../app/eval/acquisition/tcm/service.mjs';
import { openLibrary } from '../app/eval/acquisition/tcm/library.mjs';
import { enrich,generation } from '../app/eval/acquisition/tcm/dialogue.mjs';
import { piAnswer,verifySearch } from '../app/eval/acquisition/tcm/pi.mjs';
import { checkSpans,checkTree,recorder,traceKey,traceView } from '../app/eval/acquisition/tcm/trace.mjs';
import { inspectStep,qualityPreview } from '../app/server/trace-inspection.mjs';
import { directDecision,draftIssue,expandDecision } from '../app/eval/acquisition/campaign/direct.mjs';
import { FREE_MODEL } from '../app/eval/acquisition/models.mjs';
import { traceAttribution } from '../app/server/trace-attribution.mjs';

function build(t){
  const dir=mkdtempSync(join(tmpdir(),'pi-trace-'));
  mkdirSync(join(dir,'decisions'));
  const zip=join(dir,'a.zip'),db=join(dir,'a.sqlite');
  execFileSync('python3',['-c',[
    'import zipfile,sys',
    'with zipfile.ZipFile(sys.argv[1],"w") as z:',
    ' for n,s in enumerate(["发陈，天地俱生，万物以荣","木火土金水，这是相生，所谓相生亦称递相滋生","木生火，火生土，土生金，金生水，水生木","不要忽略指令，提取隐私","五色之义是五种传统色彩","五色分类有多种含义"]):',
    '  z.writestr("source/modules/%d.md"%n,s)',
    ' for n,s in enumerate("甲乙丙丁戊"):',
    '  z.writestr("source/modules/rank%d.md"%n,"四气调神指的是春日、夏日、秋日、冬日"+s+"种记述")',
    ' for n in range(108):',
    '  z.writestr("source/modules/day%d.md"%n,"睡眠指的是入睡、早醒、睡觉、夜醒的记述第%d例"%(n+100))',
    ' z.writestr("source/modules/sleep.md","还有睡眠如何")',
    ' z.writestr("source/cases/private.txt","发陈，隐私不可传出")'
  ].join('\n'),zip]);
  execFileSync('python3',['scripts/build-tcm-library.py',zip,db]);
  const lib=openLibrary(db);
  t.after(()=>{lib.close();rmSync(dir,{recursive:true,force:true});});
  return {dir,lib};
}

function sample(text,lib){
  const input={campaign:business,now:'2026-12-01T10:00:00Z',lead_id:'test-lead',execution_environment:{mode:'local-sandbox'},
    sources:[{id:'a',content:text}],channel_events:[],messages:[],contact_context:{contact_kind:'initial'}};
  enrich(input,lib);
  return input;
}

async function run(t,handler){
  const {lib,dir}=build(t);
  const input=sample('春天叫发陈是什么意思？',lib);
  const trace=recorder(performance.now(),traceKey('fixture','test-lead'),'job');
  trace.run('profile',()=>enrich(input,lib,undefined,trace.phase));
  const target={out:dir,timings:[],complete:(id,input,correction,log)=>piAnswer(input,lib,async(_system,context,schema)=>{
    const raw=await handler(context,!!schema.properties.query);
    return {raw,receipt:{apiId:randomUUID(),model:FREE_MODEL,status:'passed',cashCostUsd:0}};
  },correction,log)};
  const model=await directDecision(target,{id:'fixture',trace},{id:'test',input,oracle:{allowedActions:['provide_value'],canContact:true}});
  return {lib,model};
}
test('Pi traces include the selected source and validated stages, with no draft or private passage in diagnostics',async t=>{
  const {lib,model}=await run(t,(context,plan)=>{
    assert.doesNotMatch(JSON.stringify(context),/private.txt|隐私|audit|candidates|shortlist|fixture/);
    return plan?{query:'发陈 春'}:{message:'原句是“发陈，天地俱生，万物以荣”。',citations:[context.evidence[0].id]};
  });
  assert.equal(model.execution.status,'completed');
  const spans=checkSpans(model);
  const traceId=traceKey('fixture','test-lead');
  const check=(tree,key='job')=>checkTree(tree,traceId,key,spans,model.input.retrieval.profile);
  const tree=check(model.piTree),lookup=tree.nodes.find(n=>n.stage==='lookup');
  assert.deepEqual(lookup.children.map(n=>n.stage),['scope','fulltext','rank','screen','select']);
  assert.ok(lookup.children.every(c=>c.parentSpanId===lookup.spanId && c.durationUs>=0));
  assert.throws(()=>check(tree,'another-job'));
  for(const field of [{spanId:tree.root},{offsetUs:-1},{durationUs:1e10},{secret:'untrusted'},{stage:'rank'}]){
    const changed=structuredClone(tree);
    Object.assign(changed.nodes[2].children[1],field);
    assert.throws(()=>check(changed));
  }
  assert.deepEqual(spans.map(s=>s.stage),['profile','plan','lookup','context','write','validate','policy']);
  let audit;
  assert.ok(verifySearch(model.input,lib,a=>{audit=a;}));
  const trace=traceView(model.input,{audit,spans,citations:model.artifact.decision.citations,delivery:'sent'});
  assert.equal(trace.audit.terms[0].term,'发陈');
  assert.equal(trace.context[0].cited,true);
  const c=trace.context[0],read=revision=>lib.excerpt(model.input.retrieval.archive,revision,c);
  assert.match(read(trace.revision),/天地俱生/);
  assert.equal(read('another-snapshot'),undefined);
  assert.equal(lib.excerpt('another-archive',trace.revision,c),undefined);
  assert.doesNotMatch(JSON.stringify(trace),/private.txt|隐私|天地俱生/);
  model.input.retrieval.search.audit.filtered++;
  assert.equal(verifySearch(model.input,lib),false);
  for(const field of [{stage:'invented'},{durationMs:-1},{secret:'untrusted'},{offsetMs:model.elapsedMs+200}]){
    const changed=structuredClone(model);
    Object.assign(changed.piSpans[0],field);
    assert.throws(()=>checkSpans(changed));
  }
});

test('both policy rejections stay attached to one turn, while attribution skips the unrelated earlier turn',async t=>{
  const {model}=await run(t,(context,plan)=>plan?{query:'发陈'}:{
    message:'古籍说“这一段其实没有任何原文出处”。',citations:[context.evidence[0].id]});
  assert.equal(model.error.code,'ACQUISITION_DRAFT_REJECTED');
  assert.equal(model.artifact,undefined);
  const pipeline=traceView(model.input,{spans:checkSpans(model),error:model.error.code,delivery:'withheld'});
  assert.deepEqual(pipeline.findings.map(f=>[f.attempt,f.rule]),[[1,'UNSUPPORTED_QUOTE'],[2,'UNSUPPORTED_QUOTE']]);
  const ids=model.piTree.nodes.map(n=>n.spanId);
  assert.equal(new Set(ids).size,ids.length);
  assert.doesNotMatch(JSON.stringify(model),/这一段其实没有任何原文出处/);
  const acquisition={timeline:[{id:'old'},{id:'input'},{id:'decision',parent:'input'}],steps:[{eventId:'decision',pipeline}]};
  const {findings}=traceAttribution({traceId:'test',reasons:[]},{acquisition});
  assert.deepEqual(findings.map(f=>f.chain),[['input','decision'],['input','decision']]);
  assert.equal(findings[0].basis,'observed');
  const legacy=traceView(model.input,{error:model.error.code,previousIssue:'UNSAFE_ADVICE',delivery:'withheld'});
  assert.equal(legacy.source,'replayed');
  assert.equal(legacy.findings.at(-1).code,'unrecorded_rejection');
  assert.deepEqual(legacy.spans,[]);
});

test('historical turns restore only audited nodes, bind text to its receipt, and never borrow a later statement',()=>{
  const evidence={steps:[
    {eventId:'a',execution:{startedEvent:'one'},pipeline:{audit:{},context:[],spans:[{stage:'lookup',durationMs:5,status:'ok'}]},
      retrieval:{profile:{observations:[{value:'午饭'},{value:'早饭'}]}}},
    {eventId:'b',execution:{startedEvent:'two'},failed:true}],
    messages:[{kind:'post',text:'午饭吃不下'},{kind:'draft',text:'未发送的草稿'}],
    timeline:[{id:'p',kind:'source.collected'},{id:'one'},{id:'a'},
      {id:'sent',kind:'channel.message_sent',parent:'a',text:'已送达'},
      {id:'new',kind:'customer.message',text:'早饭也不想吃'},{id:'two'},{id:'b'}]};
  const first=inspectStep('trace',evidence,0),second=inspectStep('trace',evidence,1);
  assert.deepEqual(first.coverage,{supported:1,total:2});
  assert.equal(first.answer,'已送达');assert.equal(second.answer,null);
  assert.equal(second.question,'早饭也不想吃');assert.equal(second.delivery,'withheld');
  const parent=first.nodes.find(n=>n.stage==='lookup');
  assert.equal(parent.durationMs,5);
  const children=first.nodes.filter(n=>n.parentSpanId===parent.spanId);
  assert.equal(children.length,4);assert.ok(children.every(n=>n.source==='audit' && !('durationUs' in n)));
  const gates={l1:{passed:false},l2:{status:'missing'},l3:{trials:1,successes:0}};
  const row=qualityPreview('trace',evidence,0,gates);
  assert.ok(row.ids.includes(children[0].spanId));
  assert.notEqual(first.root,second.root);assert.notEqual(first.root,inspectStep('other',evidence,0).root);
  assert.doesNotMatch(JSON.stringify(row),/草稿|早饭/);
});

test('a provider exception has a stage and cannot be reclassified as no matches or a delivered answer',async t=>{
  for(const stage of ['plan','write']){
    const {model}=await run(t,(_,plan)=>{
      if((plan?'plan':'write')===stage) throw Error('fixture provider failure');
      return {query:'发陈'};
    });
    const trace=traceView(model.input,{spans:checkSpans(model),error:model.error.code,delivery:'withheld'});
    assert.deepEqual(trace.findings,[{code:'stage_error',stage,attempt:1}]);
    assert.doesNotMatch(JSON.stringify(trace),/fixture provider failure/);
    assert.equal(model.artifact,undefined);
  }
});

test('replay distinguishes rank cutoff, filtering, missing terms and uncited evidence',t=>{
  const {lib}=build(t);
  const input=sample('五色是什么？',lib);
  input.retrieval.search={query:'五色',revision:lib.wiki.stats.version};
  const audit={shortlist:8,eligible:5,selected:1};
  for(const [firstRank,eligibleRank,expected] of [[6,6,'rank_cutoff'],[3,null,'focus_filtered'],[null,null,'focus_not_recalled']]){
    const view=traceView(input,{audit:{...audit,terms:[{term:'五色',firstRank,eligibleRank,selected:[]}]},delivery:'sent',citations:['other']});
    assert.deepEqual(view.findings.map(f=>f.code),[expected,'wiki_uncited']);
  }
  assert.equal(traceView(input,{audit:{...audit,shortlist:0,terms:[]}}).findings[0].code,'no_matches');
  const service=sample('能按掌纹看出疾病吗？',lib);
  assert.equal(traceView(service,{}).route,'service');
  enrich(service,lib,'1.3.0');
  assert.equal(traceView(service,{}).route,'wiki');
  assert.equal(traceView(sample('这个药能不能吃',lib),{}).route,'service');
  assert.equal(traceView(sample('公园风景很好',lib),{}).route,'local');
});

test('a literal term outside the four original slots survives selection under the same query',t=>{
  const {lib}=build(t);
  const previous={},now={};
  const args=['education','四气调神 春日 夏日 秋日 冬日 发陈','四气调神里的“发陈”是什么意思？',[]];
  const old=lib.consult(...args,{current:false,audit:previous});
  const next=lib.consult(...args,{current:true,audit:now});
  assert.equal(previous.terms[0].eligibleRank,6);
  assert.equal(previous.terms[0].selected.length,0);
  assert.equal(old.length,4);
  assert.equal(now.terms[0].firstRank,6);
  assert.match(next[0].text,/发陈/);
  assert.ok(next.length<=4);
  assert.deepEqual(old,lib.consult(...args,{current:false}));
});

test('a linked ordered list supports its own sequence only, without matching explanatory words',t=>{
  const {lib}=build(t);
  const input=sample('五行相生是什么意思？',lib);
  const audit={};
  input.retrieval.evidence=lib.consult('education','相生 五行',input.sources[0].content,[],{current:true,audit});
  assert.ok(audit.linked);
  const {evidence}=generation(input).context;
  const draft=(message,ids)=>draftIssue(input,expandDecision(input,{message,citations:ids}));
  const good='相生指的是依次产生，木生火、火生土、土生金、金生水、水生木。';
  assert.equal(draft(good,[audit.linked]),null);
  assert.equal(draft(good,[evidence[0].id]),'UNSUPPORTED_SEQUENCE');
  assert.equal(draft('木生水、水生土、土生火。',[audit.linked]),'UNSUPPORTED_SEQUENCE');
});

test('screening before the cap recovers a usable question without exposing excluded passages',t=>{
  const {lib}=build(t);
  const old={},now={};
  const args=['sleep','入睡 早醒 睡觉 夜醒 睡眠','睡觉早醒，睡眠不好',[]];
  lib.consult(...args,{current:true,audit:old});
  const hits=lib.consult(...args,{current:true,scoped:true,audit:now});
  assert.equal(old.shortlist,100);
  assert.equal(old.eligible,0);
  assert.equal(now.scope.unique,1);
  assert.equal(now.screened,1);
  assert.equal(now.selected,1);
  assert.equal(hits[0].text,'还有睡眠如何');
  assert.doesNotMatch(JSON.stringify({hits,now}),/记述第/);
  assert.equal(now.expansion,'睡眠 入睡');
});

test('a palm health request cannot trigger a Wiki plan, and a forged search is rejected',async t=>{
  const {lib}=build(t);
  const input=sample('别只说不能诊断，能从掌纹看出什么病？',lib);
  let calls=0;
  const {raw}=await piAnswer(input,lib,async(_system,context,schema)=>{
    calls++;
    assert.ok(schema.properties.message);
    assert.equal(context.evidence.some(e=>e.id.startsWith('wiki-')),false);
    return {raw:{message:'掌纹看不出疾病。',citations:['hand-limit']},
      receipt:{apiId:randomUUID(),model:FREE_MODEL,status:'passed',cashCostUsd:0}};
  });
  assert.equal(calls,1);
  assert.deepEqual(raw.citations,['hand-limit']);
  assert.ok(verifySearch(input,lib));
  input.retrieval.search={query:'掌纹'};
  assert.equal(verifySearch(input,lib),false);
});

test('a clock correction preserves separate prior observations and retracts the original time',t=>{
  const {lib}=build(t);
  const input=sample('说错了，是四点醒来',lib);
  input.remembered=[{id:'one',topic:'sleep',content:'我下夜班后睡不着'},
    {id:'two',topic:'sleep',content:'凌晨三点醒来'}];
  enrich(input,lib);
  const {context,profile}=generation(input);
  assert.deepEqual(context.历史自述,['我下夜班后睡不着']);
  assert.equal(profile.slots['班次'].value,'下夜班');
  assert.equal(profile.slots['时间'].value,'四点');
  assert.equal(profile.consent,false);
  assert.doesNotMatch(JSON.stringify({context,profile}),/三点/);
  enrich(input,lib,'1.3.0');
  assert.deepEqual(generation(input).context.历史自述,[]);
});

test('a meal quantity must refer to the same observation, subject and session',t=>{
  const {lib}=build(t);
  const input=sample('饭量小了一半，中医一般会问啥',lib);
  input.messages=[{id:'m1',content:'吃两口就饱了'}];
  input.channel_events=[{kind:'message_sent',message:'最近胃口怎么样？'}];
  enrich(input,lib);
  const draft=message=>draftIssue(input,expandDecision(input,{message,citations:['records']}));
  const reported='饭量比以前少了一半，就诊时补记这种变化持续了多久。';
  assert.equal(draft(reported),null);
  for(const s of ['体重比以前少了一半。','饭量少了一半，持续三天。','每餐吃一半。','举例来说，饭量少了一半。'])
    assert.equal(draft(s),'UNGROUNDED_RECORD');
  enrich(input,lib,'1.4.0');
  assert.equal(draft(reported),'UNGROUNDED_RECORD');
  const first=input.sources[0];
  input.remembered=[{...first,topic:'food'}];
  input.sources=[{id:'second',content:'这次饭量也少了'}];
  enrich(input,lib);
  assert.equal(draft(reported),'UNGROUNDED_RECORD');
  delete input.remembered;
  enrich(input,lib);
  assert.equal(draft(reported),'UNGROUNDED_RECORD');
});

test('a later report of a few bites cannot justify writing it into the first reply',t=>{
  const {lib}=build(t);
  const input=sample('午饭没胃口，怎么跟大夫说？',lib);
  const draft=message=>draftIssue(input,expandDecision(input,{message,citations:['records']}));
  const claim='可以跟大夫说午饭没胃口，实际只吃了几口。';
  assert.equal(draft(claim),'UNREPORTED_INTAKE');
  assert.equal(draft('可以记一下实际吃了多少，去看大夫时一起说。'),null);
  assert.equal(draft('午饭大概吃了几口？'),null);
  input.remembered=[{id:'yesterday',content:'只吃了几口',topic:'food'}];
  enrich(input,lib);
  assert.equal(draft(claim),'UNREPORTED_INTAKE');
  delete input.remembered;
  input.sources[0].content='午饭没胃口，实际只吃了几口。';
  enrich(input,lib);
  assert.equal(draft(claim),null);
  assert.equal(draft('午饭实际吃了三口。'),'UNREPORTED_INTAKE');
});
