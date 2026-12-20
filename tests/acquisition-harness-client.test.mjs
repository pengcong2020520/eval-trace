import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { revisionCase } from '../app/eval/acquisition/campaign/revision-case.mjs';
import { revisePlan } from '../app/eval/acquisition/campaign/revise.mjs';
import { createHarnessClient } from '../app/eval/acquisition/harness-client.mjs';

// 实际回环 HTTP 上的协议替身；不运行真实 Codex/模型，也不代表获客质量。
async function fixture(t, { waiting = false } = {}) {
  const requests = [], files = new Map(); let taskId, content = '{"mode":"simulation"}';
  const sha = value => createHash('sha256').update(value).digest('hex');
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, 'http://localhost'), body = req.headers['content-type'] === 'application/json' ? JSON.parse(raw) : null;
    requests.push({ route: url.pathname, method: req.method, body, authorization: req.headers.authorization, mime: req.headers['content-type'] });
    let data = {}, status = 200;
    if (url.pathname === '/auth/login') data = { token: 'synthetic-bearer-token' };
    else if (req.headers.authorization !== 'Bearer synthetic-bearer-token') { data = { message: 'synthetic-password should never appear in a client error' }; status = 401; }
    else if (url.pathname === '/ready') data = { status: 'ready' };
    else if (url.pathname === '/sessions') { assert.deepEqual(body, { agent: 'lead-acquisition' }); data = { id: 'synthetic-thread' }; }
    else if (url.pathname === '/workspace/files') { const path = url.searchParams.get('path'); files.set(path, raw); data = { path, size: Buffer.byteLength(raw) }; status = 201; }
    else if (url.pathname === '/messages') { taskId = body.clientMessageId; data = { taskId }; status = 202; }
    else if (url.pathname === '/state') data = { session: { id: 'synthetic-thread', turns: [{ id: 'synthetic-turn', answers: { a: 'synthetic-bearer-token' }, tools: { t: { name: 'write_file', status: 'completed' } }, artifacts: { t: { locator: 'outputs/decision.json', format: 'json', revision: sha(content) } } }] }, queue: { jobs: [{ id: taskId, status: waiting ? 'waiting' : 'completed', turnId: 'synthetic-turn' }] } };
    else if (url.pathname === '/workspace/read') { const path = url.searchParams.get('path'); data = { path, content: path === 'outputs/decision.json' ? content : files.get(path), truncated: false }; }
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { requests, setContent(value) { content = value; }, client: createHarnessClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, username: 'evaluation-user', password: 'synthetic-password' }) };
}

test('认证 HTTP 适配真实字段、校验输入和产物摘要，报告不包含令牌', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.client.login(), { authenticated: true, ready: true });
  assert.deepEqual(await f.client.createSession('lead-acquisition'), { id: 'synthetic-thread' });
  const uploaded = await f.client.uploadText('business.md', '明确标注的测试业务');
  const result = await f.client.submitTurn({ threadId: 'synthetic-thread', text: '仅评估本轮并保存决策。', attachments: [uploaded.path] });
  const message = f.requests.find(row => row.route === '/messages');
  assert.deepEqual(message.body.attachments, ['inputs/uploads/business.md']);
  assert.equal(message.body.workflow, 'chat'); assert.equal(message.body.ownerId, undefined);
  assert.equal(f.requests.find(row => row.route === '/workspace/files').mime, 'text/markdown');
  assert.equal(result.cost, null); assert.equal(result.usage, null); assert.equal(result.accountingStatus, 'task-billing-unavailable');
  assert.equal(JSON.stringify(result).includes('synthetic-bearer-token'), false);
  const artifact = await f.client.readDecision(result, 'outputs/decision.json');
  assert.deepEqual(JSON.parse(JSON.stringify(artifact.decision)), { mode: 'simulation' });
  f.setContent('{"mode":"changed"}');
  await assert.rejects(f.client.readDecision(result, 'outputs/decision.json'), { code: 'HARNESS_ARTIFACT_CHANGED' });
  await f.client.logout();
  await assert.rejects(f.client.createSession('lead-acquisition'), { code: 'HARNESS_LOGIN_REQUIRED' });
});

test('等待审核时返回实际状态，不自动确认、重置工作区或改用其他身份', async t => {
  const f = await fixture(t, { waiting: true }); await f.client.login(); await f.client.createSession('lead-acquisition');
  const result = await f.client.submitTurn({ threadId: 'synthetic-thread', text: '本次计划需要审核。' });
  assert.equal(result.status, 'waiting'); assert.equal(result.reviewRequired, true);
  assert.equal(f.requests.some(row => /confirm|reset|lease/.test(row.route)), false);
  await assert.rejects(f.client.readDecision(result, 'outputs/decision.json'), { code: 'HARNESS_COMPLETION_REQUIRED' });
});

test('提交响应丢失保留任务标识与不确定状态，绝不重发', async () => {
  let submissions = 0;
  const client = createHarnessClient({ baseUrl: 'http://127.0.0.1:1234', username: 'test-user', password: 'synthetic-password', fetchImpl: async (url) => {
    if (url.endsWith('/auth/login')) return Response.json({ token: 'synthetic-token' });
    if (url.endsWith('/ready')) return Response.json({ status: 'ready' });
    submissions++; throw new Error('synthetic-password raw provider error');
  } });
  await client.login();
  await assert.rejects(client.submitTurn({ threadId: 'thread-1', text: '模拟回合', clientMessageId: 'single-attempt' }), error => {
    assert.equal(error.code, 'HARNESS_REQUEST_UNCERTAIN'); assert.equal(error.taskId, 'single-attempt'); assert.equal(error.threadId, 'thread-1');
    assert.equal(error.uncertain, true); assert.equal(error.message.includes('synthetic-password'), false); return true;
  });
  assert.equal(submissions, 1);
});

test('只能修改本地模拟流程中已核实的待确认任务，聊天和其他会话不可复用', async t => {
  const f = await fixture(t,{waiting:true});
  await f.client.login();
  const threadId = (await f.client.createSession('lead-acquisition')).id;
  const chat = await f.client.submitTurn({threadId,text:'chat'});
  const attempt = {action:'revise',text:'change',threadId,taskId:chat.taskId};
  await assert.rejects(f.client.simulationStep(attempt),{code:'HARNESS_CAMPAIGN_NOT_WAITING'});
  const plan = await f.client.simulationStep({threadId,action:'plan',text:'test'});
  assert.equal(plan.documents[0].content,'{"mode":"simulation"}');
  await assert.rejects(f.client.simulationStep({...attempt,taskId:plan.taskId,threadId:'other'}),{code:'HARNESS_CAMPAIGN_NOT_WAITING'});
  const revised = {...attempt,taskId:plan.taskId};
  // A stale waiting response is not a second result. Do not retry the POST.
  await assert.rejects(f.client.simulationStep(revised),{code:'HARNESS_CAMPAIGN_STEP_FAILED'});
  await assert.rejects(f.client.simulationStep(revised),{code:'HARNESS_CAMPAIGN_NOT_WAITING'});
  assert.equal(f.requests.filter(r => r.route === '/tasks/revise').length,1);
  assert.equal(f.requests.filter(r => r.route === '/tasks/confirm').length,0);
});

test('两次修改和确认复用同一模拟任务，发现最终记录遗漏的规则', async()=>{
  const results = [];
  const client = {
    createSession: async()=>({id:'sim-thread'}),uploadText:async()=>({path:'inputs/uploads/plan.md'}),
    simulationStep:async({threadId,taskId,action})=>{
      const i=results.length;
      assert.equal(threadId,'sim-thread');
      assert.equal(taskId,i?'task':undefined);
      return {taskId:'task',turnId:'turn-'+i,documents:[{locator:action==='confirm'?'outputs/simulation.md':'outputs/review-'+i+'.md',
        content:revisionCase.mustRetainAcrossRevisions.slice(action==='confirm'?1:0).join(' ')}]};
    }
  };
  const last = await revisePlan(client,row=>results.push(row));
  assert.deepEqual(results.map(r=>r.action),['plan','revise','revise','confirm']);
  assert.equal(last.stateRetentionPassed,false);
  assert.deepEqual(last.seenInDraftThenDropped,[revisionCase.mustRetainAcrossRevisions[0]]);
});
