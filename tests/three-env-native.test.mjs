import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { nativeGateway } from './fixtures/native-gateway.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('three gateway variables boot native Codex as the current user and complete workflow plus evaluation job', { timeout: 60000 }, async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-three-env-'));
  const gateway = await nativeGateway();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, APP_DATA_DIR: dataDir, APP_PORT: '0',
    AGENT_GATEWAY_URL: gateway.url, AGENT_GATEWAY_KEY: 'local-native-fixture-key', CODEX_MODEL: 'native-fixture-model' };
  const child = spawn(process.execPath, ['app/server/main.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await gateway.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  let baseUrl;
  for (let attempt = 0; attempt < 300; attempt++) {
    baseUrl = stdout.match(/Eval Trace native workbench: (http:\/\/[^\s]+)/)?.[1];
    if (baseUrl && /Local demo accounts enabled\./.test(stdout)) break;
    if (child.exitCode !== null) assert.fail(`Native bootstrap exited: ${stderr}`);
    await sleep(20);
  }
  assert.ok(baseUrl, `Native bootstrap did not listen: ${stderr}`);
  assert.match(stdout, /Local demo accounts enabled\./);
  assert.doesNotMatch(stdout, /\b(?:alice|bob|admin|local-demo)\b/i);
  const request = async (route, { token, method = 'GET', body } = {}) => {
    const response = await fetch(baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  };
  const health = await request('/health'); assert.equal(health.data.mode, 'native'); assert.equal(health.data.capabilities.isolatedTrials, true);
  const auth = await request('/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } });
  assert.equal(auth.status, 200); const token = auth.data.token;
  const session = await request('/sessions', { token, method: 'POST', body: { name: 'three-env native workflow' } });
  const threadId = session.data.id;
  assert.equal((await request('/messages', { token, method: 'POST', body: { threadId, clientMessageId: 'three-env-task', text: 'Write a test specification.' } })).status, 202);
  let task;
  for (let attempt = 0; attempt < 500; attempt++) {
    task = (await request(`/state?threadId=${threadId}`, { token })).data.queue.jobs[0];
    if (task?.status === 'waiting') break;
    if (task?.status === 'failed') assert.fail(JSON.stringify(task.error));
    await sleep(10);
  }
  assert.equal(task?.status, 'waiting', JSON.stringify(task));
  assert.equal((await request('/tasks/confirm', { token, method: 'POST', body: { threadId, taskId: 'three-env-task' } })).status, 202);
  for (let attempt = 0; attempt < 500; attempt++) {
    task = (await request(`/state?threadId=${threadId}`, { token })).data.queue.jobs[0];
    if (task?.status === 'completed') break;
    if (task?.status === 'failed') assert.fail(JSON.stringify(task.error));
    await sleep(10);
  }
  assert.equal(task?.status, 'completed', JSON.stringify(task));
  assert.equal(task.artifacts[0].path.startsWith('outputs/'), true);
  assert.ok(gateway.requests.length >= 4);
  const started = await request('/admin/evals', { token, method: 'POST', body: { stage: 'L1' } });
  assert.equal(started.status, 202);
  let job;
  for (let attempt = 0; attempt < 500; attempt++) {
    job = (await request('/admin/evals', { token })).data.runs.find((row) => row.id === started.data.id);
    if (job && !['queued', 'running'].includes(job.status)) break;
    await sleep(10);
  }
  assert.equal(job?.status, 'passed', JSON.stringify(job));
});
