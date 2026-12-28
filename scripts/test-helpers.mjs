import { demo, demoPasswordFor } from '../app/eval/demo-accounts.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

export async function withApplication(fn,{localJudge}={}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'eval-trace-e2e-'));
  const provider = await createReplayProvider();
  const app = await createApplication({ dataDir, provider, localJudge });
  await app.listen(0);
  try { return await fn({ app, provider, dataDir, baseUrl: app.baseUrl }); }
  finally {
    await app.close();
    await provider.close?.();
    await rm(dataDir, { recursive: true, force: true });
  }
}

export async function request(baseUrl, route, { token, method = 'GET', body, status = 200, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let result;
  try { result = JSON.parse(text); } catch { result = { raw: text }; }
  assert.equal(response.status, status, `${method} ${route}: ${text}`);
  return result;
}

export async function login(baseUrl, username = demo.developer) {
  const password = demoPasswordFor(baseUrl);
  if (!password) throw new Error('Test login requires a loopback application');
  return request(baseUrl, '/auth/login', { method: 'POST', body: { username, password } });
}

export async function waitForTask(baseUrl, token, threadId, taskId, status) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await request(baseUrl, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
    const job = state.queue.jobs.find(item => item.id === taskId);
    if (job?.status === status) return { job, state };
    if (job?.status === 'failed') throw new Error(JSON.stringify(job));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${taskId}: ${status}`);
}

export async function startDemo(baseUrl, token, provider, taskId) {
  const scenario = provider.scenario || await request(baseUrl, '/demo-scenario');
  const session = await request(baseUrl, '/sessions', { token, method: 'POST', body: { name: 'Batch export specification' }, status: 201 });
  await request(baseUrl, '/messages', { token, method: 'POST', body: { threadId: session.id, clientMessageId: taskId, text: scenario.prompt }, status: 202 });
  await waitForTask(baseUrl, token, session.id, taskId, 'waiting');
  return { threadId: session.id, scenario };
}
