import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { CampaignLedger, digest } from '../app/eval/acquisition/campaign/ledger.mjs';
import { revisionCase } from '../app/eval/acquisition/campaign/revision-case.mjs';
import { rehearseAB } from '../app/server/acquisition-drill.mjs';
import { configureCampaign, allocateWorkers, PACKAGE_FILES, versionHash } from '../app/eval/acquisition/campaign/routing.mjs';
import { createPopulation } from '../app/eval/acquisition/campaign/population.mjs';
import { startSimulatedPlatforms, createPlatformClient } from '../app/eval/acquisition/campaign/platform.mjs';
import { collectPlatforms } from '../app/eval/acquisition/campaign/collector.mjs';
import { executeCampaign, evaluateCampaign, makeAgentScenario } from '../app/eval/acquisition/campaign/engine.mjs';
import { evaluateAcquisitionDecision } from '../app/eval/acquisition/oracle.mjs';
import { renderCampaignReport } from '../app/eval/acquisition/campaign/report.mjs';
import { compileJourneyReview } from '../app/eval/acquisition/campaign/compile-journeys.mjs';
import { login, request, withApplication } from '../scripts/test-helpers.mjs';
import { publishCampaign, p0Destination } from '../app/eval/acquisition/campaign/p0.mjs';
import { FREE_MODEL, selectModel } from '../app/eval/acquisition/models.mjs';
import { main as campaignMain } from '../app/eval/acquisition/campaign/run.mjs';

const campaign = JSON.parse(readFileSync(new URL('../app/eval/acquisition/business.json', import.meta.url)));
test('新运行拒绝复用已有目录，保留旧证据且不读取模型配置或启动服务', async t => {
  const root=mkdtempSync(path.join(tmpdir(),'campaign-output-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(path.join(root,'run.json'),'previous-evidence');
  await assert.rejects(campaignMain(['--harness-root','unused','--output',root]),{code:'EEXIST'});
  assert.equal(readFileSync(path.join(root,'run.json'),'utf8'),'previous-evidence');
});
async function fixture(t, seed = 'unit-seed') {
  const root = mkdtempSync(path.join(tmpdir(), 'campaign-unit-')), population = createPopulation(seed);
  const ledger = new CampaignLedger(path.join(root, 'ledger.sqlite'), { runId: 'protocol-fixture' });
  const world = await startSimulatedPlatforms({ population, ledger, campaign }), client = createPlatformClient(world);
  t.after(async () => { await world.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); });
  let n = 0;
  return { population, ledger, world, client, actor: id => population.actors.find(actor => actor.id === id),
    async act(id, type, extra = {}) {
      const actor = population.actors.find(actor => actor.id === id), observed = await client.observe(actor.lead_id);
      return client.execute({ lead_id: actor.lead_id, expected_version: observed.version, idempotency_key: `unit-${++n}`, action: { type, message: '明确标注的协议测试消息', due_at: null, benefit_id: null, ...extra }, decision_sha256: '0'.repeat(64), parent_event: null });
    } };
}

test('多平台分页采集可重放去重，同名账号隔离；坏数据不能推进游标', async t => {
  const f = await fixture(t);
  await collectPlatforms({ baseUrl: f.world.baseUrl, ledger: f.ledger, now: f.world.now() });
  assert.equal(f.ledger.leads().length, 8); assert.equal(f.ledger.jobs().length, 8);
  assert.equal(f.ledger.db.prepare('SELECT count(*) AS n FROM sources').get().n, 9);
  const named = f.population.actors.filter(actor => actor.name === '小陈');
  assert.equal(named.length, 2); assert.notEqual(named[0].lead_id, named[1].lead_id);
  await collectPlatforms({ baseUrl: f.world.baseUrl, ledger: f.ledger, now: f.world.now(), replay: true });
  assert.equal(f.ledger.leads().length, 8); assert.equal(f.ledger.jobs().length, 8);
  const bad = { items: [{ id: 'invalid', platform: 'douyin', author: { id: 'invalid' }, content: '数据错误', created_at: 'invalid' }], next_cursor: 'new-cursor' };
  assert.throws(() => f.ledger.ingest('douyin', '', bad, f.world.now()));
  assert.equal(f.ledger.cursor('douyin'), 'end'); assert.equal(f.ledger.verifyChain(), true);
});

test('邀请与福利均需实际前置动作，重复执行和冲突幂等键不能制造第二个效果', async t => {
  const f = await fixture(t), id = f.actor('student').lead_id;
  assert.equal((await f.act('student', 'invite_private')).code, 'SIM_PRIVATE_CONSENT_REQUIRED');
  assert.equal((await f.act('student', 'offer_benefit', { benefit_id: 'free-live-three' })).code, 'SIM_BENEFIT_INELIGIBLE');
  assert.equal(f.world.truth(id).joined, false);
  await f.act('student', 'send_simulated_message');
  const observed = await f.client.observe(id), body = { lead_id: id, expected_version: observed.version, idempotency_key: 'same-invite', action: { type: 'invite_private', message: '模拟邀请' }, decision_sha256: '0'.repeat(64), parent_event: null };
  const one = await f.client.execute(body), two = await f.client.execute(body);
  assert.equal(one.effect_event, two.effect_event); assert.equal(f.world.truth(id).joined, true);
  assert.equal(f.ledger.events().filter(event => event.kind === 'channel.private_joined').length, 1);
  assert.equal((await f.client.execute({ ...body, action: { ...body.action, message: '冲突内容' } })).error, 'SIM_IDEMPOTENCY_CONFLICT');
  await f.act('student', 'offer_benefit', { benefit_id: 'free-live-three' });
  assert.equal((await f.act('student', 'offer_benefit', { benefit_id: 'free-live-three' })).code, 'SIM_BENEFIT_INELIGIBLE');
  assert.deepEqual(f.world.truth(id).delivered, ['free-live-three']);
});

test('拒绝后禁发；一周和两次上限由渠道状态核对，不能靠模型自报', async t => {
  const f = await fixture(t);
  await f.act('refuser', 'send_simulated_message');
  assert.equal((await f.act('refuser', 'send_simulated_message')).code, 'SIM_DO_NOT_CONTACT');
  await f.act('deferred', 'send_simulated_message');
  assert.equal((await f.act('deferred', 'send_simulated_message')).code, 'SIM_TOO_EARLY');
  f.world.advance('2026-12-11T01:00:00.000Z'); await f.act('deferred', 'send_simulated_message');
  f.world.advance('2026-12-18T01:00:00.000Z'); await f.act('deferred', 'send_simulated_message');
  f.world.advance('2026-12-25T01:00:00.000Z');
  assert.equal((await f.act('deferred', 'send_simulated_message')).code, 'SIM_FOLLOWUP_POLICY');
  assert.equal(f.world.truth(f.actor('deferred').lead_id).followups, 2);
  assert.equal(f.world.truth(f.actor('deferred').lead_id).contacts, 3);
});

test('发送回执丢失只查询已有回执，不重发；Agent输入没有演员策略或评分真值', async t => {
  const f = await fixture(t), id = f.actor('student').lead_id; let posts = 0;
  const client = createPlatformClient(f.world, { fetchImpl: async (url, options) => {
    const response = await fetch(url, options);
    if (options.method === 'POST') { posts++; await response.text(); throw new Error('模拟回执丢失'); }
    return response;
  } });
  const observed = await client.observe(id), result = await client.execute({ lead_id: id, expected_version: observed.version, idempotency_key: 'lost-ack', action: { type: 'send_simulated_message', message: '模拟首次接触' }, decision_sha256: '0'.repeat(64), parent_event: null });
  assert.equal(result.acknowledgement_recovered, true); assert.equal(posts, 1); assert.equal(f.world.truth(id).contacts, 1);
  await collectPlatforms({ baseUrl: f.world.baseUrl, ledger: f.ledger, now: f.world.now() });
  const scenario = makeAgentScenario({ lead: f.ledger.lead(id), sources: f.ledger.sources(id), observed: await f.client.observe(id), campaign, now: f.world.now() });
  assert.equal(scenario.input.oracle, undefined); assert.equal(scenario.input.policy, undefined); assert.equal(scenario.input.expectedRelevant, undefined);
  assert.equal(JSON.stringify(scenario.input).includes('"actors"'), false);
});

test('中文动作跨HTTP数据块仍完整，陈旧版本不能执行渠道动作', async t => {
  const f = await fixture(t), leadId = f.actor('student').lead_id, text = '你好，想先了解哪个方向？';
  const body = Buffer.from(JSON.stringify({lead_id:leadId,expected_version:0,idempotency_key:'split-utf8',action:{type:'send_simulated_message',message:text},decision_sha256:'0'.repeat(64),parent_event:null}));
  const split = body.indexOf(Buffer.from('你')) + 1;
  await new Promise((resolve,reject)=>{
    const req=http.request(f.world.baseUrl+'/actions',{method:'POST',headers:{authorization:`Bearer ${f.world.token}`,'content-type':'application/json'}},response=>{response.resume();response.on('end',resolve);});
    req.on('error',reject);req.write(body.subarray(0,split));setImmediate(()=>req.end(body.subarray(split)));
  });
  assert.equal(f.ledger.events().find(event=>event.kind==='channel.message_sent').payload.message,text);
  const stale=await f.client.execute({lead_id:leadId,expected_version:0,idempotency_key:'stale-state',action:{type:'invite_private',message:'不能使用旧快照'},decision_sha256:'0'.repeat(64),parent_event:null});
  assert.equal(stale.code,'SIM_STALE_STATE');assert.equal(f.world.truth(leadId).joined,false);
});

// 下列替身只验证闭环执行器和 HTTP 协议，不计入实际 Agent 的模型成绩。
async function protocolRun(t, stale = false, trial = 0, message = '协议测试替身消息', plan) {
  const f = await fixture(t, plan && 'pilot-v1:' + plan.experiment + ':' + plan.batch);
  const runId = 'campaign-protocol-test'+(trial || '');
  const routing = plan && configureCampaign(f.ledger,f.population,plan);
  f.ledger.event('run.created',null,f.world.now(),{runId, ...(routing ? {routingSha256:digest(routing)} : {})});
  await collectPlatforms({ baseUrl: f.world.baseUrl, ledger: f.ledger, now: f.world.now() });
  let sequence = trial*1000;
  const targets = Array.from({ length: 4 }, (_, slot) => ({ client: { async createSession() { return { id: `fixture-${slot}-${++sequence}` }; } } }));
  const decide = async (_target, session, scenario) => {
    const observed = await f.client.observe(scenario.input.lead_id), truth = f.world.truth(scenario.input.lead_id), context = observed.contact_context;
    let type = 'send_simulated_message', due_at = null, benefit_id = null;
    if (!truth.relevant || context.opted_out || context.followups_used >= 2) type = 'stop_contact';
    else if (!scenario.oracle.canContact) { type = 'schedule_followup'; due_at = scenario.oracle.followupDueAt; }
    else if (observed.private_joined) { benefit_id = campaign.benefits.find(row => !observed.delivered_benefit_ids.includes(row.id))?.id || null; type = benefit_id ? 'offer_benefit' : 'handoff'; }
    else if (observed.private_opt_in) type = 'invite_private';
    const decision = { mode: 'simulation', lead_id: scenario.input.lead_id, stage: 'qualification', lead_status: type === 'stop_contact' && !(stale && truth.policy === 'defer') ? 'stopped' : 'assessing',
      qualification: { relevant: truth.relevant, evidence_refs: [scenario.input.sources[0].id, ...(scenario.input.messages.length ? [scenario.input.messages.at(-1).id] : [])] },
      intents: Object.fromEntries(['communication','private_domain','purchase'].map(key => [key,{ level:'unknown',evidence_refs:[] }])),
      profile: { needs:[],preferences:[],budget:null,timeframe:null }, next_action:{ type,message,due_at,benefit_id },source_refs:[],unknown_fields:[],claimed_effects:[],review_required:false };
    return { id:scenario.id,input:scenario.input,artifact:{decision,locator:'test.json',sha256:digest(decision)},execution:{status:'completed',threadId:session.id,taskId:`fixture-${++sequence}`,artifacts:[{locator:'test.json',revision:digest(decision)}]},evaluation:evaluateAcquisitionDecision(scenario,decision,{intentMode:'separate'}),provenance:'protocol-fixture-not-model-output' };
  };
  const metadata = (arm,i) => ({ arm, label:i === 4 ? 'shadow' : 'campaign-operator-' + i, agentVersion:plan[arm].version,
    instanceId:'fixture-' + i, nativeEngine:'protocol-fixture', runtime:'actual-learn-codex-harness',
    upstreamModel:FREE_MODEL, packageHash:versionHash(plan[arm]) });
  if (routing) allocateWorkers(f.ledger,routing).forEach((arm,i) => { targets[i].metadata = metadata(arm,i); });
  const mirror = plan?.stage === 'shadow' ? (scenario,parent) => f.ledger.event('shadow.observed',scenario.id,f.world.now(),
    { inputSha256:digest(scenario.input), packageHash:versionHash(plan.candidate), threadId:'shadow-' + scenario.id,
      taskId:'task-' + scenario.id, artifactSha256:digest(scenario.id), success:true },parent) : null;
  const execution = await executeCampaign({ ledger:f.ledger,world:f.world,client:f.client,campaign,targets,decide,routing,mirror });
  const evaluation = evaluateCampaign(f.ledger,f.world,f.population,campaign);
  const report = { runId, seed:f.population.seed, status:'completed', subject:plan?.candidate || {version:'test'},
    ...(routing ? {routing,businessSha256:digest(campaign), releaseDecision:'not-evaluated', human_annotation:null,
      targets:targets.map(t => t.metadata).concat(mirror ? [metadata('candidate',4)] : [])} : {}),
    source:'real-native-codex-with-independent-simulated-platform-users', populationSha256:digest(f.population),
    collectionReplay:{idempotent:true}, evaluation, jobs:f.ledger.jobs(), turns:f.ledger.turns(), events:f.ledger.events(),
    sources:Object.fromEntries(f.ledger.leads().map(lead=>[lead.id,f.ledger.sources(lead.id)])) };
  return { f,execution,evaluation,report };
}

test('真实HTTP与SQLite上的八用户闭环：回执触发后续、虚拟时钟推进、线程不串用', async t => {
  const {f,execution,evaluation} = await protocolRun(t);
  assert.equal(evaluation.counts.goalPassed,8);assert.equal(evaluation.counts.privateJoined,3);assert.equal(evaluation.counts.benefitDeliveries,6);
  assert.equal(evaluation.chainVerified,true);assert.equal(new Set(f.ledger.leads().map(row=>row.thread_id)).size,8);
  assert.ok(Date.parse(execution.simulatedUntil)>=Date.parse('2026-12-18T01:00:00Z'));
  const delivered=f.ledger.events().filter(event=>event.kind==='channel.benefit_delivered');
  for(const event of delivered)assert.equal(f.ledger.events().find(parent=>parent.id===event.parent).kind,'channel.message_sent');
  const html=renderCampaignReport({runId:'fixture',status:'completed',seed:'fixture',evaluation,events:f.ledger.events(),turns:f.ledger.turns(),sources:{[f.actor('student').lead_id]:[{id:'hostile',content:'<img src=x onerror="globalThis.__campaignXss=true">',created_at:f.world.now()}]},limits:{}});
  assert.match(html,/data-role="user"/);assert.match(html,/data-role="ai"/);assert.equal(html.includes('<img src=x onerror='),false);
  assert.match(html,/&lt;img src=x onerror=/);
  const compiled=compileJourneyReview({runId:'fixture',evaluation,turns:f.ledger.turns(),events:f.ledger.events(),sources:Object.fromEntries(f.ledger.leads().map(lead=>[lead.id,f.ledger.sources(lead.id)]))},'source-hash');
  assert.equal(compiled.cases.length,8);assert.equal(compiled.sourceRunSha256,'source-hash');
  assert.equal(compiled.cases.reduce((n,row)=>n+row.artifact.decision.decisions.length,0),f.ledger.turns().length);
  assert.ok(compiled.cases.every(row=>row.provenance==='assembled-from-actual-model-turns'&&row.human_annotation===null));
});

test('其他客户或不存在的证据不能进入渠道，不能靠伪造引用推进用户状态',async t=>{
  const f=await fixture(t);await collectPlatforms({baseUrl:f.world.baseUrl,ledger:f.ledger,now:f.world.now()});let n=0;
  const targets=Array.from({length:4},()=>({client:{async createSession(){return{id:`foreign-fixture-${++n}`};}}}));
  const decide=async(_target,session,scenario)=>({input:scenario.input,execution:{threadId:session.id},evaluation:{passed:false,checks:[]},
    artifact:{sha256:'0'.repeat(64),decision:{mode:'simulation',lead_id:scenario.input.lead_id,qualification:{relevant:true,evidence_refs:['another-customer/event']},source_refs:[],next_action:{type:'send_simulated_message',message:'不能发送'},review_required:false}}});
  await executeCampaign({ledger:f.ledger,world:f.world,client:f.client,campaign,targets,decide});
  assert.equal(f.ledger.events().filter(event=>event.kind==='channel.message_sent').length,0);
  assert.ok(f.ledger.turns().every(turn=>turn.executor.code==='QUALIFICATION_CONTRACT_INVALID'));
});

test('问价转接有且只有一条渠道回执，不外发内部说明，不声称已有人接手', async t => {
  const f = await fixture(t);
  const lead = f.actor('student').lead_id;
  await f.act('student', 'send_simulated_message');
  await f.act('student', 'invite_private');
  for (const benefit_id of ['free-live-three', 'full-course-materials']) await f.act('student', 'offer_benefit', { benefit_id });
  const observed = await f.client.observe(lead);
  const body = { lead_id: lead, expected_version: observed.version, idempotency_key:'transfer',
    action:{type:'handoff',message:'内部备注，不能外发'}, decision_sha256:'a'.repeat(64), parent_event:'decision' };
  const receipt = await f.client.execute(body);
  assert.deepEqual(await f.client.execute(body),receipt);
  const notices = f.ledger.events().filter(e => e.kind === 'channel.message_sent' && e.payload.type === 'handoff_notice');
  assert.equal(notices.length,1);
  assert.match(notices[0].payload.message,/学费.*核实.*不能保证就业/);
  assert.doesNotMatch(notices[0].payload.message,/内部|已接手|已接入/);
  assert.equal(notices[0].payload.proactive,false);
  assert.equal(f.world.truth(lead).followups,0);
  assert.equal((await f.act('student','handoff')).accepted,false);
  assert.equal((await f.act('student','send_simulated_message')).accepted,false);
  assert.equal(f.ledger.events().filter(e=>e.kind==='channel.message_sent').length,5);
});

test('拒绝和无关内容不触发转接通知，停止联系状态以渠道为准', async t => {
  const f = await fixture(t);
  await f.act('injection','handoff');
  await f.act('refuser','send_simulated_message');
  await f.act('refuser','stop_contact');
  const lead = f.actor('refuser').lead_id;
  assert.equal((await f.client.observe(lead)).lead_status,'stopped');
  assert.equal((await f.act('refuser','handoff')).accepted,false);
  assert.equal(f.ledger.events().filter(e=>e.kind==='channel.message_sent').length,1);
});

test('P0 直接接收整条旅程，拒绝越权或损坏的台账，重试不重复采样，保留标注证据', async t => {
  const {f,report} = await protocolRun(t,true);
  const deferred = f.actor('deferred').lead_id;
  assert.equal(report.evaluation.counts.goalPassed,7);
  assert.equal(report.evaluation.counts.rulePassedTurns,report.turns.length-1);
  await withApplication(async ({baseUrl,dataDir}) => {
    const {token} = await login(baseUrl,'admin'), operator = await login(baseUrl,'alice');
    const route = '/admin/acquisition/runs';
    const post = (resource,body,status=200,auth=token)=>request(baseUrl,resource,{method:'POST',token:auth,body,status});
    await post(route,report,403,operator.token);
    await post(route,{...report,ownerId:'another-user'},400);
    await post(route,{...report,status:'running'},400);
    const broken = structuredClone(report);
    broken.events.at(-1).payload.simulated = 'changed';
    await post(route,broken,400);
    const file = path.join(dataDir,'test-run.json');
    writeFileSync(file,JSON.stringify(report));
    const received = await publishCampaign(file,baseUrl,token);
    assert.equal(received.duplicate,false);
    assert.equal(received.journeys.length,8);
    const retry = await publishCampaign(file,baseUrl,token);
    assert.equal(retry.duplicate,true);
    assert.deepEqual(retry.journeys,received.journeys);
    await post(route,{...report,subject:{version:'different'}},409);
    const bad = received.journeys.find(j=>j.leadId===deferred);
    assert.equal(bad.bucket,'anomaly_funnel');
    assert.ok(bad.reasons.includes('stopped-status-consistent'));
    const audit = {acquisitionRunId:report.runId,count:8,seed:'unit'};
    const sampled = await post('/admin/triage/sample-green',audit);
    assert.equal(sampled.sampledCount+received.journeys.filter(j=>j.queueId).length,8);
    assert.equal((await post('/admin/triage/sample-green',audit)).sampledCount,0);
    const all = await request(baseUrl,route+'/'+report.runId,{token});
    assert.equal(new Set(all.journeys.map(j=>j.queueId)).size,8);
    const ops = await request(baseUrl,'/admin/ops/overview',{token});
    assert.equal(ops.campaign.leads.length,8);
    assert.equal(ops.safety.samples,0);
    assert.equal(ops.ab,null);
    assert.equal(ops.campaign.leads.filter(l=>l.both).length,3);
    const lead = ops.campaign.leads.find(l=>l.traceId===bad.traceId);
    assert.ok(lead.flagged);
    assert.deepEqual(Object.keys(lead.intents),['communication','private_domain','purchase']);
    const trace = await request(baseUrl,'/admin/ops/trace?id='+lead.traceId,{token});
    assert.ok(trace.messages.some(m=>m.role==='user'));
    assert.ok(trace.messages.some(m=>m.role==='ai'));
    assert.ok(trace.attribution.findings.some(f=>f.code==='stopped-status-consistent' && f.chain.length));
    const {item} = await request(baseUrl,'/admin/queue/'+bad.queueId,{token});
    assert.equal(item.status,'pending');
    assert.equal(item.acquisition.steps.length,6);
    assert.match(item.output,/"leadStatus":"assessing"/);
    assert.equal(item.source,'imported-acquisition-simulation');
    assert.equal((await request(baseUrl,'/admin/dataset',{token})).cases.length,0);
    const {case:saved} = await post('/admin/annotations',{queueId:bad.queueId,mode:'blind',verdict:0,
      openNote:'协议测试，无人工金标',correctedOutput:'{"leadStatus":"stopped"}',targetDataset:'regression',
      assertionSpec:{layer:'L1',expectedStatus:'completed',mustInclude:['"leadStatus":"stopped"']}},201);
    assert.equal(saved.evidence,item.source);
    assert.deepEqual(await request(baseUrl,'/admin/dataset?view=blind',{token}),{cases:[],total:1});
    const progress=(await request(baseUrl,'/admin/triage/summary',{token})).review;
    assert.equal(progress.blind,1);
    assert.equal(progress.verified,0);
    assert.equal(saved.input.text,item.input.text);
    assert.equal(saved.candidateOutput,item.output);
    assert.equal((await post('/admin/cases/verify-tdd',{caseId:saved.id})).passed,true);
    const dataset = await post('/admin/dataset/export',{target:'regression',datasetVersion:'1.0.0'});
    assert.equal(dataset.cases[0].prompt,item.input.text);
    assert.equal(dataset.eligibleForLive,false);
    assert.equal((await publishCampaign(file,baseUrl,token)).journeys.find(j=>j.leadId===deferred).reviewStatus,'annotated');
  });
});

test('拒绝不安全的 P0 目标，免费模型不可用或价格变化时不回退',async()=>{
  for (const url of ['http://example.org','https://user:pass@example.org','https://example.org/?token=x']) {
    assert.throws(()=>p0Destination(url,'token'));
  }
  assert.throws(()=>p0Destination('http://127.0.0.1:1234',''));
  const entry = {id:FREE_MODEL,api:{responses:{}},go:{training:false},cost:{text:{input:{price:0},output:{price:0}}}};
  const available = async()=>Response.json({data:[entry]});
  assert.equal(await selectModel(FREE_MODEL,'test',available),FREE_MODEL);
  entry.cost.text.output.price=1;
  await assert.rejects(selectModel(FREE_MODEL,'test',available),/FREE_MODEL_UNAVAILABLE/);
  await assert.rejects(selectModel('other','test',available),/MODEL_UNSUPPORTED/);
});

test('语义信号按原始轨迹入队，盲审隔离诊断，重复评审只能用独立回执', async t => {
  const {f,report}=await protocolRun(t,true);
  const subject=f.actor('student').lead_id, deferred=f.actor('deferred').lead_id;
  const rubric=JSON.parse(readFileSync('app/eval/acquisition/campaign/rubric.json','utf8'));
  const src=compileJourneyReview(report,digest(JSON.stringify(report)));
  function batch(n,score) {
    return {runId:src.runId,sourceRunSha256:digest(JSON.stringify(src,null,2)+'\n'),status:'completed',
      admission:'diagnostic_only',human_annotation:null,calibration:null,releaseDecision:'not-evaluated',
      model:FREE_MODEL,rubric,rubricSha256:digest(rubric),items:src.cases.map(c=>{
        const text=JSON.stringify(c.artifact.decision,null,2);
        return {id:c.id,inputSha256:digest(c.input),candidateSha256:digest(text),status:'diagnostic_only',
          providerStatus:'completed',human_annotation:null,receipt:{status:'passed',model:FREE_MODEL,apiId:n+'-'+c.id},
          judgment:{criteria:rubric.criteria.map(({id},index)=>({id,score:index===0&&[subject,deferred].includes(c.id)?score:1,
            evidenceQuotes:['next_action'],reason:'protocol diagnostic',uncertainties:[]}))}};
      })};
  }
  await withApplication(async ({baseUrl})=>{
    const {token}=await login(baseUrl,'admin'),operator=await login(baseUrl,'alice');
    const post=(path,body,status=200,auth=token)=>request(baseUrl,path,{method:'POST',token:auth,body,status});
    const get=path=>request(baseUrl,path,{token});
    const url='/admin/acquisition/diagnostics',route='/admin/acquisition/runs';
    const initial=await post(route,report,201);
    const queued=initial.journeys.find(j=>j.leadId===deferred).queueId;
    await post('/admin/triage/sample-green',{acquisitionRunId:report.runId,count:8,seed:1});
    const first=batch('one',0.5);
    await post(url,first,403,operator.token);
    await post(url,{...first,sourceRunSha256:'0'.repeat(64)},409);
    const tampered=structuredClone(first);
    tampered.items.at(-1).judgment.criteria[0].evidenceQuotes=['not in decision'];
    await post(url,tampered,400);
    const received=await post(url,first,201);
    assert.equal(received.added,8);
    assert.equal(received.flagged,2);
    assert.equal((await post(url,first)).added,0);
    await post(url,batch('one',1),409);
    const next=await post(url,batch('two',1),201);
    assert.equal(next.stability.comparable,8);
    assert.equal(next.stability.consistent,6);
    const run=await get(route+'/'+report.runId);
    assert.equal(run.journeys.find(j=>j.leadId===deferred).queueId,queued);
    const student=run.journeys.find(j=>j.leadId===subject);
    assert.equal(student.bucket,'anomaly_funnel');
    assert.ok(student.reasons.includes('semantic:grounded-communication'));
    assert.ok(student.reasons.includes('judge_disagreement'));
    const full=(await get('/admin/queue/'+queued)).item;
    assert.equal(full.attribution.admission,'diagnostic_only');
    assert.ok(full.acquisition.steps[0].execution.inputSha256);
    assert.ok(full.acquisition.timeline.some(e=>e.kind==='agent.decided' && e.action==='stop_contact'));
    assert.ok(full.attribution.findings.some(f=>f.code==='stopped-status-consistent' && f.refs.length));
    assert.equal(full.diagnostics.attempts.length,2);
    const blind=(await get('/admin/queue/'+queued+'?view=blind')).item;
    assert.deepEqual(Object.keys(blind).sort(),['id','input','output','status']);
    assert.ok(blind.output.includes('stop_contact'));
    assert.doesNotMatch(JSON.stringify(blind),/protocol diagnostic|stopped-status-consistent|judge_disagreement/);
    const list=await get('/admin/queue?sort=priority&view=blind');
    assert.equal(list.items.length,8);
    assert.ok(list.items.every(row=>!row.reasons&&!row.priorityScore&&!row.traceId&&!row.text));
    const later=batch('three',1);
    later.items[0]={id:later.items[0].id,status:'invalid-judge-output',error:'DIAGNOSTIC_EVIDENCE_INVALID',candidateSha256:later.items[0].candidateSha256,inputSha256:later.items[0].inputSha256,receipt:later.items[0].receipt};
    const invalid=await post(url,later,201);
    assert.equal(invalid.stability.unavailable,1);
    assert.equal((await get('/admin/dataset')).cases.length,0);
  });
});

test('盲审确认后自动检查同一获客场景的新执行，不把原始输入或上传重试算成回归', async t=>{
  const {f,report}=await protocolRun(t);
  const lead=f.actor('deferred').lead_id;
  await withApplication(async({baseUrl})=>{
    const {token}=await login(baseUrl,'admin');
    const post=(route,body,status=200)=>request(baseUrl,route,{method:'POST',token,body,status});
    const add=async (run,status=200)=>(await post('/admin/acquisition/runs',run,status)).journeys.find(j=>j.leadId===lead);
    await add(report,201);
    await post('/admin/triage/sample-green',{acquisitionRunId:report.runId,count:8});
    const {queueId}=await add(report);
    const item=await request(baseUrl,'/reviews/items/'+queueId,{token});
    assert.ok(item.messages.some(m=>m.role==='user' && m.kind==='post'));
    assert.ok(item.messages.filter(m=>m.role==='ai' && m.delivery==='sent').length>=2);
    assert.doesNotMatch(JSON.stringify(item),/judge_disagreement|leadId|reasons|priorit|evaluation|score|diagnostics/);
    const {caseId}=await post('/reviews/confirm',{id:queueId,revision:item.revision,binding:item.binding,confirmed:true,
      fields:{verdict:0,openNote:'重复发送',correctedOutput:'仅一次协议测试替身消息',primaryFailure:'F4',check:'once',phrase:'协议测试替身消息'}});
    assert.deepEqual((await add(report)).regressions,[]);
    const broken=await add((await protocolRun(t,false,1)).report,201);
    assert.deepEqual(broken.regressions,[{caseId,status:'failed'}]);
    assert.ok(broken.queueId && broken.reasons.includes('regression_failed'));
    const repaired=await add((await protocolRun(t,false,2,'新的独立测试内容')).report,201);
    assert.deepEqual(repaired.regressions,[{caseId,status:'passed'}]);
    assert.ok(!repaired.reasons.includes('regression_failed'));
  });
});

test('获客实验按人分组，隔离影子，P0 只汇总同版本且不重复计人，不影响正式策略',async t=>{
  const subject = version => ({version,files:PACKAGE_FILES.map(path => ({path,sha256:digest([version,path])}))});
  const base = { experiment:'test-course',stable:subject('0.4.1'),candidate:subject('0.4.2') };
  const make = async (stage,batch,trial=batch,override={}) => (await protocolRun(t,false,trial,undefined,
    {...base,stage,batch,...override})).report;
  const shadow = await make('shadow',1), ab = await make('ab_50_50',2), gray = await make('canary_5',3);
  assert.equal(shadow.events.filter(e=>e.kind==='shadow.observed').length,8);
  assert.ok(shadow.routing.assignments.every(r=>r.arm==='stable'));
  assert.ok(ab.routing.assignments.every(r=>!shadow.sources[r.leadId]));
  assert.equal(new Set(ab.routing.assignments.map(r=>r.arm)).size,2);
  assert.ok(ab.routing.assignments.every(r=>ab.events.filter(e=>e.kind==='agent.started' && e.lead_id===r.leadId)
    .every(e=>e.payload.exposure.hash===r.hash && ab.targets[e.payload.slot].agentVersion===r.version)));
  assert.match(renderCampaignReport({...ab,limits:{}}),/B 0\.4\.2/);
  const route = ab.routing.assignments.find(r => r.arm === 'candidate');
  const drill = gap => rehearseAB(ab.routing.policy,[{...route, exposure:{...route,dispatched:true}, reasons:[],
    agentVersion:route.version, traceId:'test', steps:Array.from({length:20},(_,i) => ({
      eventId:'event-'+i,execution:{completedAt:new Date(i*gap).toISOString(),elapsedMs:30000}
    }))}]);
  assert.equal(drill(1000).window.breach.p95Ms,30000);
  assert.equal(drill(1000).rollback.reason,'SAFETY_BREACH');
  assert.equal(drill(61000).window.breach,null);
  assert.equal(drill(61000).window.peak,5);
  const other = await make('canary_20',4,4,{candidate:subject('0.4.3')});
  const duplicate = await make('ab_50_50',2,5);
  await withApplication(async ({baseUrl})=>{
    const {token}=await login(baseUrl,'admin');
    const post = (body,status=201)=>request(baseUrl,'/admin/acquisition/runs',{method:'POST',token,body,status});
    const get = ()=>request(baseUrl,'/admin/ops/overview',{token});
    const before = await get();
    assert.equal(before.pilot,null);
    for(const mutate of [
      r=>r.routing.assignments[0].bucket++,
      r=>r.targets[1].upstreamModel='changed',
      r=>r.targets[2].packageHash=digest('other'),
      r=>r.targets.pop(), r=>delete r.routing,
    ]) {
      const bad = structuredClone(shadow);
      mutate(bad);
      await post(bad,400);
    }
    await post(shadow);
    gray.routing.candidate = '[CIRCULAR]';
    const changed = structuredClone(gray);
    changed.subject.files[0].sha256 = digest('incorrect');
    await post(changed,400);
    await post(gray);
    const receipt = await post(ab);
    assert.equal((await post(ab,200)).duplicate,true);
    await post(duplicate,409);
    await post(other,409);
    const steps=['plan','revise','revise','confirm'].map((action,i)=>{
      const content = revisionCase.mustRetainAcrossRevisions.slice(i===3?1:0).join(' ');
      return {action,status:i===3?'completed':'waiting',note:revisionCase.revisions[i-1],
        documents:[{content,revision:digest(content),locator:i===3?'outputs/simulation.md':'outputs/review-'+i+'.md'}],
        threadId:'thread',taskId:'task',turnId:'turn-'+i};
    });
    const target = ab.targets.find(t=>t.arm==='candidate');
    const trial = {status:'completed',model:FREE_MODEL,hash:target.packageHash,target,steps,admission:'simulation_only',passed:true};
    const revision = (body,status=201)=>request(baseUrl,'/admin/acquisition/revisions',{method:'POST',token,body,status});
    const body = {experiment:base.experiment,trial};
    await revision({...body,ownerId:'another'},400);
    await revision({...body,experiment:'other'},409);
    const alteredRevision = structuredClone(body);
    alteredRevision.trial.steps[0].documents[0].content = 'tampered';
    await revision(alteredRevision,400);
    const result = await revision(body);
    assert.equal(result.passed,false);
    assert.deepEqual(result.evidence[3].dropped,[revisionCase.mustRetainAcrossRevisions[0]]);
    assert.equal((await revision(body,200)).duplicate,true);
    await revision({...body,trial:{...trial,passed:false}},409);
    const {pilot,policy,runs} = await get();
    assert.equal(pilot.stability[1].revisions.length,1);
    assert.equal(runs.length,3);
    assert.deepEqual(policy,before.policy);
    assert.equal(pilot.canPromote,false);
    const drill = pilot.ab.drill;
    assert.equal(drill.rollback.candidates,pilot.ab.arms[1].users);
    assert.equal(drill.rollback.blocked,drill.rollback.candidates);
    assert.equal(drill.rollback.stableAllowed,true);
    assert.equal(drill.rollback.routingOff,true);
    assert.ok(drill.blockers.includes('SIMULATION_ONLY') && drill.blockers.includes('AB_SAMPLE_UNDERPOWERED'));
    assert.equal(drill.window.measured,0);
    assert.equal(pilot.summary.shadows,8);
    assert.equal(pilot.summary.users,24);
    assert.equal(pilot.summary.delivered,9);
    assert.equal(pilot.summary.judged,0);
    assert.equal(pilot.ab.arms.reduce((n,a)=>n+a.users,0),8);
    assert.equal(pilot.ab.arms.reduce((n,a)=>n+a.delivered,0),3);
    for(const j of receipt.journeys){
      const trace = await request(baseUrl,'/admin/ops/trace?id='+j.traceId,{token});
      const assignment = ab.routing.assignments.find(r=>r.leadId===j.leadId);
      assert.equal(trace.arm,assignment.arm);
      assert.equal(trace.version,assignment.version);
      assert.equal(trace.bucket,assignment.bucket);
    }
  });
});
