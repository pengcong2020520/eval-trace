import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../app/server/application.mjs';

function fixture(overrides = {}) {
  return {
    async generate({ step, revision }) {
      return { text: `# ${step === 'outline' ? 'Outline' : 'Final'}\n\n500 files; SHA-256 deduplication.\n${revision || ''}\n`,
        tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: { inputTokens: 30, outputTokens: 20, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' } };
    }, async close() {}, ...overrides,
  };
}
async function setup(t, provider = fixture()) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-runtime-'));
  const app = createApplication({ dataDir, provider });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { app, dataDir };
}

test('public listeners cannot serve local demo logins, including during replay',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'eval-trace-demo-'));
  const app=createApplication({dataDir,provider:fixture({mode:'replay'})});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  await assert.rejects(app.listen(0,'0.0.0.0'),/APP_ADMIN_PASSWORD/);
  await assert.rejects(app.listen(0,'::'),/APP_ADMIN_PASSWORD/);
  await app.listen(0,'127.0.0.1');
  assert.equal((await login(app,'admin')).user.role,'admin');
});
async function api(app, route, { token, method = 'GET', body, raw, headers = {} } = {}) {
  const response = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json() };
}
async function login(app, username = 'alice') {
  const response = await api(app, '/auth/login', { method: 'POST', body: { username, password: 'local-demo' } });
  assert.equal(response.status, 200); return response.data;
}
async function session(app, token) {
  const response = await api(app, '/sessions', { token, method: 'POST', body: { name: 'Test session' } });
  assert.equal(response.status, 201); return response.data.id;
}
async function taskState(app, token, threadId, taskId, status) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const response = await api(app, `/state?threadId=${threadId}`, { token });
    assert.equal(response.status, 200);
    const task = response.data.queue.jobs.find((job) => job.id === taskId);
    if (task?.status === status) return response.data;
    if (task?.status === 'failed' && status !== 'failed') assert.fail(JSON.stringify(task.error));
    await delay(10);
  }
  assert.fail(`Task ${taskId} did not become ${status}`);
}
async function submit(app, token, threadId, id, extra = {}) {
  return api(app, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: id, text: 'Prepare a specification', ...extra } });
}

test('authenticated identity isolates sessions and workspace; logout revokes access', async (t) => {
  const { app } = await setup(t);
  assert.equal((await api(app, '/sessions')).status, 401);
  assert.equal((await api(app, '/health')).data.mode, 'replay');
  assert.equal((await api(app, '/auth/login', { method: 'POST', body: { username: 'alice', password: 'incorrect' } })).status, 401);
  const alice = await login(app), bob = await login(app, 'bob');
  const threadId = await session(app, alice.token);
  assert.equal((await api(app, `/state?threadId=${threadId}`, { token: bob.token })).status, 404);
  assert.equal((await submit(app, bob.token, threadId, 'forged-owner', { ownerId: alice.user.id })).status, 404);
  assert.equal((await api(app, '/admin/queue', { token: alice.token })).status, 403);
  assert.equal((await api(app, '/workspace/files?path=inputs/uploads/review.md', { token: alice.token, method: 'PUT', raw: 'Review' })).status, 201);
  assert.equal((await api(app, '/workspace/read?path=inputs/uploads/review.md', { token: bob.token })).status, 404);
  assert.equal((await api(app, '/auth/logout', { token: alice.token, method: 'POST', body: {} })).status, 200);
  assert.equal((await api(app, '/auth/me', { token: alice.token })).status, 401);
});

test('durable workflow waits for review, deduplicates submission and closes the feedback-to-assertion loop', async (t) => {
  let invocations = 0;
  const base = fixture();
  const { app, dataDir } = await setup(t, fixture({ generate: async (input) => { invocations++; return base.generate(input); } }));
  const alice = await login(app), admin = await login(app, 'admin');
  const threadId = await session(app, alice.token);
  const upload = await api(app, '/workspace/files?path=inputs/uploads/review.md', { token: alice.token, method: 'PUT', raw: 'Use 500 files.' });
  const request = { attachments: [{ path: 'inputs/uploads/review.md', sha256: upload.data.sha256 }] };
  assert.equal((await submit(app, alice.token, threadId, 'message-1', request)).status, 202);
  const duplicate = await submit(app, alice.token, threadId, 'message-1', request);
  assert.equal(duplicate.status, 200); assert.equal(duplicate.data.duplicate, true);
  assert.equal((await submit(app, alice.token, threadId, 'message-1', { ...request, text: 'Different prompt' })).status, 409);
  let state = await taskState(app, alice.token, threadId, 'message-1', 'waiting');
  assert.equal(invocations, 1); assert.equal(state.session.turns.length, 1);
  assert.equal((await api(app, '/workspace?path=outputs', { token: alice.token })).data.entries.length, 0);
  const action = { threadId, taskId: 'message-1' };
  assert.equal((await api(app, '/tasks/revise', { token: alice.token, method: 'POST', body: { ...action, text: '' } })).status, 400);
  assert.equal((await api(app, '/tasks/revise', { token: alice.token, method: 'POST', body: { ...action, text: 'Include rollback' } })).status, 202);
  await taskState(app, alice.token, threadId, 'message-1', 'waiting');
  assert.equal((await api(app, '/tasks/confirm', { token: alice.token, method: 'POST', body: action })).status, 202);
  state = await taskState(app, alice.token, threadId, 'message-1', 'completed');
  assert.equal(invocations, 3); assert.equal(state.session.turns.length, 3);
  assert.equal(state.session.turns[1].links[0].traceId, state.session.turns[0].traceId);
  assert.notEqual(state.session.turns[2].traceId, state.session.turns[1].traceId);
  const output = state.queue.jobs[0].artifacts[0];
  assert.match((await api(app, `/workspace/read?path=${output.path}`, { token: alice.token })).data.content, /Include rollback/);
  assert.equal((await api(app, '/tasks/confirm', { token: alice.token, method: 'POST', body: action })).status, 409);
  assert.equal((await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { ...action, rating: 'up', text: '' } })).status, 200);
  for (let count = 0; count < 2; count++) assert.equal((await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { ...action, rating: 'down', text: 'Missing limits' } })).data.queued, true);
  const queue = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, 1); assert.equal(queue[0].threadId, threadId);
  assert.equal((await api(app, '/admin/annotations', { token: admin.token, method: 'POST', body: { queueId: queue[0].id, verdict: 0, openNote: 'Limits', correctedOutput: '500 files', assertionSpec: {} } })).status, 400);
  const annotation = { queueId: queue[0].id, verdict: 0, openNote: 'Check batch limits', correctedOutput: '500 files is one reasonable limit.', assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500'], mustExclude: ['unlimited'] } };
  const saved = await api(app, '/admin/annotations', { token: admin.token, method: 'POST', body: annotation });
  assert.equal(saved.status, 201);
  assert.equal((await api(app, '/admin/annotations', { token: admin.token, method: 'POST', body: annotation })).data.duplicate, true);
  assert.equal((await api(app, '/admin/dataset', { token: admin.token })).data.cases.length, 1);
  await app.close();
  const restarted = createApplication({ dataDir, provider: fixture() });
  await restarted.listen(); t.after(() => restarted.close());
  assert.equal((await api(restarted, `/state?threadId=${threadId}`, { token: alice.token })).data.queue.jobs[0].status, 'completed');
  assert.equal((await api(restarted, '/admin/dataset', { token: admin.token })).data.cases[0].id, saved.data.case.id);
  const databaseBytes = await readFile(path.join(dataDir, 'eval-trace.sqlite'));
  assert.equal(databaseBytes.includes(Buffer.from(alice.token)), false, 'bearer tokens must only be stored as digests');
  assert.equal(databaseBytes.includes(Buffer.from('local-demo')), false, 'demo passwords must only be stored as password hashes');
});

test('workspace rejects traversal, symlinks, oversized uploads and overwrites', async (t) => {
  const { app, dataDir } = await setup(t);
  const alice = await login(app);
  assert.equal((await api(app, '/workspace/files?path=inputs/uploads/a.md', { token: alice.token, method: 'PUT', raw: 'immutable' })).status, 201);
  assert.equal((await api(app, '/workspace/files?path=inputs/uploads/a.md', { token: alice.token, method: 'PUT', raw: 'overwrite' })).status, 409);
  assert.equal((await api(app, '/workspace/files?path=outputs/a.md', { token: alice.token, method: 'PUT', raw: 'overwrite' })).status, 400);
  assert.equal((await api(app, '/workspace/read?path=inputs%2F..%2F..%2Fsecret', { token: alice.token })).status, 400);
  assert.equal((await api(app, '/workspace/files?path=inputs/uploads/large.md', { token: alice.token, method: 'PUT', raw: 'x'.repeat(256 * 1024 + 1) })).status, 413);
  const outside = path.join(dataDir, 'outside'); await mkdir(outside);
  const link = path.join(dataDir, 'workspaces', alice.user.id, 'inputs', 'uploads', 'linked.md');
  await symlink(outside, link);
  assert.equal((await api(app, '/workspace/read?path=inputs/uploads/linked.md', { token: alice.token })).status, 400);
  assert.equal((await api(app, '/workspace/files?path=inputs/uploads/linked.md', { token: alice.token, method: 'PUT', raw: 'escape' })).status, 400);
});

test('provider failure and malformed or empty completion never become successful artifacts', async (t) => {
  for (const behavior of ['throw', 'empty', 'missing-skill', 'unfinished-skill']) {
    const base = fixture();
    const provider = fixture({ async generate(input) {
      if (behavior === 'throw') throw Object.assign(new Error('Bearer do-not-expose-this-sensitive-value'), { code: 'REPLAY_TAPE_MISSING' });
      const result = await base.generate(input);
      if (behavior === 'empty') result.text = '';
      if (behavior === 'missing-skill') result.tools = [];
      if (behavior === 'unfinished-skill') result.tools[0].status = 'running';
      return result;
    } });
    const { app } = await setup(t, provider), alice = await login(app), threadId = await session(app, alice.token);
    await submit(app, alice.token, threadId, behavior);
    const state = await taskState(app, alice.token, threadId, behavior, 'failed');
    assert.equal(state.queue.jobs[0].artifacts.length, 0);
    assert.equal(JSON.stringify(state).includes('do-not-expose'), false);
    assert.equal((await api(app, '/workspace?path=drafts', { token: alice.token })).data.entries.length, 0);
  }
});

test('a provider that tampers with an immutable attachment cannot complete the step', async (t) => {
  let directory;
  const base = fixture();
  const { app, dataDir } = await setup(t, fixture({ async generate(input) {
    const file = path.join(directory, 'workspaces', input.ownerId, input.attachments[0].path);
    await chmod(file, 0o640); await writeFile(file, 'Tampered source');
    return base.generate(input);
  } }));
  directory = dataDir;
  const alice = await login(app), threadId = await session(app, alice.token);
  await api(app, '/workspace/files?path=inputs/uploads/review.md', { token: alice.token, method: 'PUT', raw: 'Trusted source' });
  await submit(app, alice.token, threadId, 'tamper', { attachments: ['inputs/uploads/review.md'] });
  const state = await taskState(app, alice.token, threadId, 'tamper', 'failed');
  assert.equal(state.queue.jobs[0].error.code, 'ATTACHMENT_CHANGED');
  assert.equal((await api(app, '/workspace?path=drafts', { token: alice.token })).data.entries.length, 0);
});

test('queue executes at most four owners and never overlaps tasks of one owner', async (t) => {
  const owners = new Map(); let maxConcurrent = 0;
  const base = fixture();
  const { app } = await setup(t, fixture({ async generate(input) {
    assert.equal(owners.has(input.ownerId), false, 'same owner was dispatched twice');
    owners.set(input.ownerId, true); maxConcurrent = Math.max(maxConcurrent, owners.size);
    try { await delay(100, null, { signal: input.signal }); return await base.generate(input); }
    finally { owners.delete(input.ownerId); }
  } }));
  const admin = await login(app, 'admin');
  const trialAccounts = await Promise.all([0, 1].map(async () => (await api(app, '/admin/eval-trials', { token: admin.token, method: 'POST', body: {} })).data));
  const accounts = await Promise.all(['alice', 'bob', 'admin', ...trialAccounts.map((account) => account.username)].map(async (username) => {
    const trial = trialAccounts.find((account) => account.username === username);
    const auth = trial ? (await api(app, '/auth/login', { method: 'POST', body: { username, password: trial.password } })).data : await login(app, username);
    return { ...auth, threadId: await session(app, auth.token) };
  }));
  await Promise.all(accounts.map((account, index) => submit(app, account.token, account.threadId, `concurrent-${index}`)));
  await submit(app, accounts[0].token, accounts[0].threadId, 'alice-second');
  await Promise.all(accounts.map((account, index) => taskState(app, account.token, account.threadId, `concurrent-${index}`, 'waiting')));
  await taskState(app, accounts[0].token, accounts[0].threadId, 'alice-second', 'waiting');
  assert.equal(maxConcurrent, 4); assert.equal(owners.size, 0);
});

test('shutdown marks interrupted work unconfirmed and restart does not silently rerun it', async (t) => {
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const { app, dataDir } = await setup(t, fixture({ async generate(input) { started(); await delay(60000, null, { signal: input.signal }); return fixture().generate(input); } }));
  const alice = await login(app), threadId = await session(app, alice.token);
  await submit(app, alice.token, threadId, 'interrupted'); await startedPromise;
  await app.close();
  let calls = 0;
  const restarted = createApplication({ dataDir, provider: fixture({ async generate(input) { calls++; return fixture().generate(input); } }) });
  await restarted.listen(); t.after(() => restarted.close());
  const state = await taskState(restarted, alice.token, threadId, 'interrupted', 'unconfirmed');
  assert.equal(calls, 0); assert.equal(state.queue.jobs[0].error.code, 'RUNTIME_RESTARTED');
  assert.equal((await api(restarted, '/tasks/retry', { token: alice.token, method: 'POST', body: { threadId, taskId: 'interrupted' } })).status, 202);
  await taskState(restarted, alice.token, threadId, 'interrupted', 'waiting');
  assert.equal(calls, 1);
});

test('SSE rejects cross-owner reads and reconnects with numbered state events', async (t) => {
  const { app } = await setup(t), alice = await login(app), bob = await login(app, 'bob');
  const threadId = await session(app, alice.token);
  assert.equal((await api(app, `/events?threadId=${threadId}`, { token: bob.token })).status, 404);
  await submit(app, alice.token, threadId, 'sse');
  await taskState(app, alice.token, threadId, 'sse', 'waiting');
  const controller = new AbortController();
  const response = await fetch(app.baseUrl + `/events?threadId=${threadId}`, { headers: { authorization: `Bearer ${alice.token}`, 'last-event-id': '999999999' }, signal: controller.signal });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /event-stream/);
  const reader = response.body.getReader(), first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /id: [0-9]+/); assert.match(first, /event: state/); assert.match(first, /"snapshot":true/);
  await reader.cancel(); controller.abort();
});
