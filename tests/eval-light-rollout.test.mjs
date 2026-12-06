import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';

const catalogue = loadVersionedCatalogue();
const replayProvider = () => createReplayProvider({ catalogue });

async function setup(t, provider = replayProvider()) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-light-rollout-'));
  const app = createApplication({ dataDir, provider });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const req = async (endpoint, { token, method = 'GET', body } = {}) => {
    const response = await fetch(app.baseUrl + endpoint, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  };
  const login = async (username) => (await req('/auth/login', { method: 'POST', body: { username, password: 'local-demo' } })).data.token;
  return { app, dataDir, provider, req, login };
}

async function waitFor(s, token, threadId, taskId, wanted) {
  const deadline = Date.now() + 10000;
  do {
    const job = (await s.req(`/state?threadId=${threadId}`, { token })).data.queue.jobs.find((item) => item.id === taskId);
    if (job?.status === wanted) return job;
    if (job?.status === 'failed' && wanted !== 'failed') assert.fail(JSON.stringify(job.error));
    await new Promise((resolve) => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  assert.fail(`task ${taskId} did not reach ${wanted}`);
}

async function finalTask(s, token, threadId, id) {
  assert.equal((await s.req('/messages', { token, method: 'POST', body: { threadId, clientMessageId: id, text: s.provider.scenario.prompt } })).status, 202);
  await waitFor(s, token, threadId, id, 'waiting');
  assert.equal((await s.req('/tasks/confirm', { token, method: 'POST', body: { threadId, taskId: id } })).status, 202);
  return waitFor(s, token, threadId, id, 'completed');
}

const canaryPolicy = (overrides = {}) => ({ experimentId: 'exp-canary', mode: 'canary', canaryWeightPct: 100, currency: 'CNY', ...overrides });

test('deterministic bucketing, sticky sessions and whitelist exclusion from the A/B cohort', async (t) => {
  const s = await setup(t);
  const admin = await s.login('admin'), alice = await s.login('alice'), bob = await s.login('bob');
  const aliceId = (await s.req('/auth/me', { token: alice })).data.user.id;
  const bobId = (await s.req('/auth/me', { token: bob })).data.user.id;
  const configured = await s.req('/admin/rollout', { token: admin, method: 'POST', body: canaryPolicy({ canaryWeightPct: 50, whitelistUsers: [aliceId] }) });
  assert.equal(configured.status, 200);
  assert.equal(configured.data.mode, 'canary');
  assert.equal(configured.data.canaryWeightPct, 50);

  const aliceSession = (await s.req('/sessions', { token: alice, method: 'POST', body: { name: 'whitelist' } })).data;
  assert.equal(aliceSession.variant, configured.data.canaryVersion);
  assert.equal(aliceSession.isWhitelist, true);
  const listedAlice = (await s.req('/sessions', { token: alice })).data.sessions;
  assert.equal(listedAlice[0].isWhitelist, true);
  assert.equal(listedAlice[0].agentVariant, configured.data.canaryVersion);

  const bobSessions = [];
  for (const name of ['sticky-a', 'sticky-b']) bobSessions.push((await s.req('/sessions', { token: bob, method: 'POST', body: { name } })).data);
  assert.equal(bobSessions[0].variant, bobSessions[1].variant);
  assert.equal(bobSessions[0].isWhitelist, false);
  assert.equal(bobSessions[0].experimentId, 'exp-canary');
  assert.ok([configured.data.stableVersion, configured.data.canaryVersion].includes(bobSessions[0].variant));

  await finalTask(s, alice, aliceSession.id, 'whitelist-task');
  await finalTask(s, bob, bobSessions[0].id, 'stable-or-canary-task');
  const cohort = (await s.req('/admin/rollout', { token: admin })).data.cohort;
  assert.equal(cohort.whitelistExcluded, 1);
  assert.equal(cohort.stable + cohort.canary, 1);
  assert.equal((await s.req('/admin/rollout', { token: alice })).status, 403);
  void bobId;
});

test('emergency rollback increments the epoch and halts an existing canary session before dispatch', async (t) => {
  const s = await setup(t);
  const admin = await s.login('admin'), alice = await s.login('alice');
  assert.equal((await s.req('/admin/rollout', { token: admin, method: 'POST', body: canaryPolicy() })).status, 200);
  const session = (await s.req('/sessions', { token: alice, method: 'POST', body: {} })).data;
  assert.equal(session.isWhitelist, false);
  assert.equal((await s.req('/messages', { token: alice, method: 'POST', body: { threadId: session.id, clientMessageId: 'waiting-task', text: s.provider.scenario.prompt } })).status, 202);
  await waitFor(s, alice, session.id, 'waiting-task', 'waiting');

  const rolledBack = await s.req('/admin/rollout/rollback', { token: admin, method: 'POST', body: {} });
  assert.equal(rolledBack.status, 200);
  assert.equal(rolledBack.data.mode, 'off');
  assert.equal(rolledBack.data.canaryWeightPct, 0);
  assert.equal(rolledBack.data.rollbackEpoch, 1);
  assert.ok(rolledBack.data.blockedHashes.includes(rolledBack.data.canaryHash));
  assert.ok(rolledBack.data.elapsedMs < 1000);

  const halted = await s.req('/tasks/confirm', { token: alice, method: 'POST', body: { threadId: session.id, taskId: 'waiting-task' } });
  assert.equal(halted.status, 409);
  assert.equal(halted.data.error, 'CANARY_ROLLED_BACK');
  assert.equal(halted.data.stableVersion, rolledBack.data.stableVersion);

  const fresh = (await s.req('/sessions', { token: alice, method: 'POST', body: {} })).data;
  assert.equal(fresh.variant, undefined);
  assert.equal((await s.req('/messages', { token: alice, method: 'POST', body: { threadId: fresh.id, clientMessageId: 'stable-task', text: s.provider.scenario.prompt } })).status, 202);
  await waitFor(s, alice, fresh.id, 'stable-task', 'waiting');
});

test('a guardrail breach triggers automatic rollback before the next dispatch', async (t) => {
  const base = replayProvider();
  const provider = {
    ...base, mode: 'native',
    async generate(args) { const result = await base.generate(args); return { ...result, usage: { ...result.usage, source: 'live', estimatedCost: 0.1, currency: 'CNY', priceKnown: true } }; },
  };
  const s = await setup(t, provider);
  const admin = await s.login('admin'), alice = await s.login('alice');
  const configured = await s.req('/admin/rollout', { token: admin, method: 'POST', body: canaryPolicy({ thresholds: { minSamples: 5, maxAvgCost: 0.05 } }) });
  assert.equal(configured.status, 200);
  const threadId = (await s.req('/sessions', { token: alice, method: 'POST', body: {} })).data.id;
  for (let i = 0; i < 5; i++) await finalTask(s, alice, threadId, `cost-task-${i}`);

  const sixth = await s.req('/messages', { token: alice, method: 'POST', body: { threadId, clientMessageId: 'breach-task', text: s.provider.scenario.prompt } });
  assert.equal(sixth.status, 409);
  assert.equal(sixth.data.error, 'CANARY_ROLLED_BACK');
  const policy = (await s.req('/admin/rollout', { token: admin })).data;
  assert.equal(policy.mode, 'off');
  assert.equal(policy.rollbackEpoch, 1);
  assert.equal(policy.guardrails.status, 'measured');
  assert.equal(policy.guardrails.report.breached, true);
});

test('simulated A/B analysis exercises Wilson intervals, permutation significance and ROI without promotion', async (t) => {
  const s = await setup(t);
  const admin = await s.login('admin');
  const simulated = await s.req('/admin/ab-metrics/simulate', { token: admin, method: 'POST', body: {} });
  assert.equal(simulated.status, 200);
  assert.equal(simulated.data.status, 'measured');
  const evidence = simulated.data.evidence;
  assert.equal(evidence.provenance, 'fixture-analysis-only');
  assert.equal(evidence.canPromote, false);
  assert.equal(evidence.arms.length, 2);
  for (const arm of evidence.arms) {
    assert.ok(arm.users >= 15);
    assert.ok(arm.taskAdoptionInterval.low >= 0 && arm.taskAdoptionInterval.high <= 1);
    assert.ok(arm.taskAdoptionInterval.low <= arm.taskAdoptionInterval.rate && arm.taskAdoptionInterval.rate <= arm.taskAdoptionInterval.high);
    assert.ok(arm.roi > 0);
  }
  assert.ok(evidence.significance.pValue < 0.05);
  assert.equal(evidence.significance.unit, 'independent-user-average');
  assert.ok(evidence.arms[1].roi > evidence.arms[0].roi);
  assert.match(evidence.digest, /^[a-f0-9]{64}$/);

  const insufficient = await s.req('/admin/ab-metrics/simulate', { token: admin, method: 'POST', body: { tasks: [] , stableUsers: 3, canaryUsers: 3 } });
  assert.equal(insufficient.status, 200);
  assert.equal(insufficient.data.status, 'insufficient');
  assert.equal(insufficient.data.evidence, null);
  assert.deepEqual(insufficient.data.reasonCodes, ['AB_SAMPLE_UNDERPOWERED']);
  assert.equal((await s.req('/admin/ab-metrics/simulate', { token: await s.login('alice'), method: 'POST', body: {} })).status, 403);
});
