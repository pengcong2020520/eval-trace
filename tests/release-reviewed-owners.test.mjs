import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { createApplication } from '../app/server/application.mjs';
import { request } from '../scripts/test-helpers.mjs';

// Only the L1 evidence join is under test. Use a temporary pack with one
// recorded case and synthetic accounts. No live model or release transition.
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'eval-owner-gates-'));
  const source = fileURLToPath(new URL('../app/agents/', import.meta.url));
  const agentDir = join(root, 'pack');
  let app;
  t.after(async () => {
    try { await app?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  const read = async name => JSON.parse(await readFile(join(source, name), 'utf8'));
  const manifest = await read('catalogue.json');
  const [sample] = await read(manifest.l1Suite);
  for (const name of [manifest.scenario, manifest.stable, manifest.candidate]) {
    await cp(join(source, name), join(agentDir, name), { recursive: true });
  }
  await writeFile(join(agentDir, manifest.l1Suite), JSON.stringify([sample]));
  await writeFile(join(agentDir, 'catalogue.json'), JSON.stringify({ ...manifest, exampleOnly: false }));
  const provider = createReplayProvider({ agentDir, tapeDir: join(source, 'replay-tapes') });
  const accounts = ['alpha', 'beta', 'unrelated', 'review'].map(username => ({
    username, role: username === 'review' ? 'reviewer' : 'admin', password: randomUUID(),
  }));
  app = createApplication({ dataDir: join(root, 'db'), provider, accounts, allowDemoAccounts: false });
  await app.listen(0);
  const clients = await Promise.all(accounts.map(async body => {
    const { token } = await request(app.baseUrl, '/auth/login', { method: 'POST', body });
    return (path, data, status = 200) => request(app.baseUrl,
      path === '/admin/evals' ? path : '/api/v1' + path,
      { token, body: data, status, method: data ? 'POST' : 'GET' });
  }));
  return { clients, prompt: sample.prompt, agentId: provider.agentId };
}

async function execute(api, expected) {
  const { id } = await api('/admin/evals', { stage: 'L1' }, 202);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const run = (await api('/admin/evals')).runs.find(r => r.id === id);
    if (run && !['running', 'queued'].includes(run.status)) {
      assert.equal(run.status, 'passed');
      assert.equal(run.current, true);
      assert.equal(run.scope, 'agent-pack');
      assert.equal(run.modelApiCalls, 0);
      assert.deepEqual(run.details.filter(d => d.type === 'reviewed-regression').map(d => d.id), expected);
      return id;
    }
    await wait(50);
  }
  assert.fail('Owner L1 job did not settle');
}

test('L1 requires every current owner snapshot and keeps individual receipts private', async t => {
  const { clients: [a, b, other, reviewer], prompt, agentId } = await setup(t);
  const gate = async (reason = null) => {
    for (const client of [a, b, other]) {
      const l1 = (await client('/rollout/overview')).stages.find(row => row.stage === 'L1');
      assert.equal(l1.passed, !reason);
      assert.deepEqual(l1.reasons, reason ? [reason] : []);
      assert.equal(l1.runId, null, 'The shared gate must not expose an individual run');
    }
  };
  const decisions = [], paths = [];
  async function afterUndo() {
    const until = Math.max(...decisions.map(d => d.undoUntil));
    while (Date.now() < until) await wait(until - Date.now());
  }
  async function submit(api, path, fields) {
    const { binding, revision } = await api(path);
    const receipt = await api(path + '/submit', { binding, revision, fields });
    decisions.push(receipt);
    return receipt.id;
  }
  async function reviewed(api, traceId) {
    await api('/traces', { traceId, spanId: 'root', agentId, input: prompt, output: 'old answer' });
    const path = '/review/queue/' + (await api('/review/queue', { traceId })).id;
    const id = await submit(api, path, {
      verdict: 'fail', failureId: 'F1', note: 'Missing limit', phrase: '500',
      check: 'include', correctedOutput: '500 files',
    });
    paths.push(path);
    return id;
  }
  const first = await reviewed(a, 'alpha-trace');
  const second = await reviewed(b, 'beta-trace');
  await afterUndo();
  for (const path of paths) await submit(reviewer, path, { verdict: 'fail', note: 'Limit missing' });
  await afterUndo();
  const dataset = (await a('/datasets')).items.find(d => d.slug === 'review-regression');
  const freeze = api => api('/datasets/' + dataset.id + '/versions', {});

  await freeze(a);
  const runA = await execute(a, [first]);
  await gate();
  await freeze(b);
  await gate('L1_REVIEW_RECEIPT_REQUIRED');
  await execute(other, []);
  await gate('L1_REVIEW_RECEIPT_REQUIRED');
  const runB = await execute(b, [second]);
  await gate();

  for (const [owner, own, hidden] of [[a, runA, runB], [b, runB, runA]]) {
    for (const route of ['/admin/evals', '/experiments/gates']) {
      const { runs } = await owner(route);
      assert.ok(runs.some(run => run.id === own && run.current));
      assert.ok(!runs.some(run => run.id === hidden));
    }
  }
  await execute(other, []);
  await gate();
  await freeze(a);
  await gate('L1_REVIEW_RECEIPT_STALE');
  await execute(a, [first]);
  await gate();
});
