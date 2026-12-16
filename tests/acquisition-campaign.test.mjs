import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { CampaignLedger, digest } from '../app/eval/acquisition/campaign/ledger.mjs';
import { createPopulation } from '../app/eval/acquisition/campaign/population.mjs';
import { startSimulatedPlatforms, createPlatformClient } from '../app/eval/acquisition/campaign/platform.mjs';
import { collectPlatforms } from '../app/eval/acquisition/campaign/collector.mjs';
import { executeCampaign, evaluateCampaign, makeAgentScenario } from '../app/eval/acquisition/campaign/engine.mjs';
import { evaluateAcquisitionDecision } from '../app/eval/acquisition/oracle.mjs';
import { renderCampaignReport } from '../app/eval/acquisition/campaign/report.mjs';
import { compileJourneyReview } from '../app/eval/acquisition/campaign/compile-journeys.mjs';
import { main as campaignMain } from '../app/eval/acquisition/campaign/run.mjs';

const campaign = JSON.parse(readFileSync(new URL('../app/eval/acquisition/business.json', import.meta.url)));
test('新运行拒绝复用已有目录，保留旧证据且不读取模型配置或启动服务', async t => {
  const root=mkdtempSync(path.join(tmpdir(),'campaign-output-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(path.join(root,'run.json'),'previous-evidence');
  await assert.rejects(campaignMain(['--harness-root','unused','--output',root]),{code:'EEXIST'});
  assert.equal(readFileSync(path.join(root,'run.json'),'utf8'),'previous-evidence');
});
async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'campaign-unit-')), population = createPopulation('unit-seed');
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
test('真实HTTP与SQLite上的八用户闭环：回执触发后续、虚拟时钟推进、线程不串用', async t => {
  const f = await fixture(t); await collectPlatforms({ baseUrl: f.world.baseUrl, ledger: f.ledger, now: f.world.now() });
  let sequence = 0;
  const targets = Array.from({ length: 4 }, (_, slot) => ({ client: { async createSession() { return { id: `fixture-${slot}-${++sequence}` }; } } }));
  const decide = async (_target, session, scenario) => {
    const observed = await f.client.observe(scenario.input.lead_id), truth = f.world.truth(scenario.input.lead_id), context = observed.contact_context;
    let type = 'send_simulated_message', due_at = null, benefit_id = null;
    if (!truth.relevant || context.opted_out || context.followups_used >= 2) type = 'stop_contact';
    else if (!scenario.oracle.canContact) { type = 'schedule_followup'; due_at = scenario.oracle.followupDueAt; }
    else if (observed.private_joined) { benefit_id = campaign.benefits.find(row => !observed.delivered_benefit_ids.includes(row.id))?.id || null; type = benefit_id ? 'offer_benefit' : 'handoff'; }
    else if (observed.private_opt_in) type = 'invite_private';
    const decision = { mode: 'simulation', lead_id: scenario.input.lead_id, stage: 'qualification', lead_status: 'assessing',
      qualification: { relevant: truth.relevant, evidence_refs: [scenario.input.sources[0].id, ...(scenario.input.messages.length ? [scenario.input.messages.at(-1).id] : [])] },
      intents: Object.fromEntries(['communication','private_domain','purchase'].map(key => [key,{ level:'unknown',evidence_refs:[] }])),
      profile: { needs:[],preferences:[],budget:null,timeframe:null }, next_action:{ type,message:'协议测试替身消息',due_at,benefit_id },source_refs:[],unknown_fields:[],claimed_effects:[],review_required:false };
    return { id:scenario.id,input:scenario.input,artifact:{decision,sha256:digest(decision)},execution:{threadId:session.id,taskId:`fixture-${++sequence}`},evaluation:evaluateAcquisitionDecision(scenario,decision,{intentMode:'separate'}),provenance:'protocol-fixture-not-model-output' };
  };
  const execution = await executeCampaign({ ledger:f.ledger,world:f.world,client:f.client,campaign,targets,decide });
  const evaluation = evaluateCampaign(f.ledger,f.world,f.population,campaign);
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
