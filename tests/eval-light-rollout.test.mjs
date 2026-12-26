import { DatabaseSync } from 'node:sqlite';
import { createRolloutEngine } from '../app/server/rollout.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';

const catalogue = loadVersionedCatalogue();
const replayProvider = () => createReplayProvider({ catalogue });

async function setup(t, provider = replayProvider(), appOptions = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-light-rollout-'));
  const app = createApplication({ dataDir, provider, ...appOptions });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const req = async (endpoint, { token, method = 'GET', body, raw } = {}) => {
    const response = await fetch(app.baseUrl + endpoint, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined && raw === undefined ? { 'content-type': 'application/json' } : {}) }, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  };
  const login = async (username, password = 'local-demo') => (await req('/auth/login', { method: 'POST', body: { username, password } })).data.token;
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

// Create specific bucket and failure conditions directly in this disposable
// database. The public controller can no longer force a weight or skip a stage.
async function seedCohort(s, token, input) {
  const db = new DatabaseSync(path.join(s.dataDir, 'eval-trace.sqlite'));
  try {
    const engine = createRolloutEngine({ db, provider:s.provider, instanceId:'fixture' });
    engine.configure(input);
    await engine.close();
  } finally { db.close(); }
  return s.req('/admin/rollout', { token });
}

const canaryPolicy = (overrides = {}) => ({ experimentId: 'exp-canary', mode: 'canary', canaryWeightPct: 100, currency: 'CNY', ...overrides });

test('deterministic bucketing, sticky sessions and whitelist exclusion from the A/B cohort', async (t) => {
  const s = await setup(t);
  const admin = await s.login('admin'), alice = await s.login('alice'), bob = await s.login('bob');
  const aliceId = (await s.req('/auth/me', { token: alice })).data.user.id;
  const bobId = (await s.req('/auth/me', { token: bob })).data.user.id;
  const configured = await seedCohort(s, admin, canaryPolicy({ canaryWeightPct: 50, whitelistUsers: [aliceId] }));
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
  assert.equal((await seedCohort(s, admin, canaryPolicy())).status, 200);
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

test('a guardrail breach triggers automatic rollback with native-provider live-model usage and fails closed when unpriced', async (t) => {
  const base = replayProvider();
  const provider = {
    ...base, mode: 'native',
    async generate(args) {
      const result = await base.generate(args);
      return { ...result, usage: { ...result.usage, source: 'live-model', estimatedCost: 0.1, currency: 'CNY', priced: true, pricingSource: 'configured-model-rates' } };
    },
  };
  const s = await setup(t, provider);
  const admin = await s.login('admin'), alice = await s.login('alice');
  const configured = await seedCohort(s, admin, canaryPolicy({ thresholds: { minSamples: 5, maxAvgCost: 0.05 } }));
  assert.equal(configured.status, 200);
  const threadId = (await s.req('/sessions', { token: alice, method: 'POST', body: {} })).data.id;
  for (let i = 0; i < 5; i++) await finalTask(s, alice, threadId, `cost-task-${i}`);

  const beforeNextDispatch = await s.req('/api/v1/rollout/overview', { token: admin });
  assert.equal(beforeNextDispatch.data.policy.mode, 'off');
  assert.equal(beforeNextDispatch.data.incidents[0].action, 'auto_rollback');
  assert.equal(beforeNextDispatch.data.incidents[0].snapshot.safety.traces.length, 5);
  const sixth = await s.req('/messages', { token: alice, method: 'POST', body: { threadId, clientMessageId: 'breach-task', text: s.provider.scenario.prompt } });
  assert.equal(sixth.status, 409);
  assert.equal(sixth.data.error, 'CANARY_ROLLED_BACK');
  const policy = (await s.req('/admin/rollout', { token: admin })).data;
  assert.equal(policy.mode, 'off');
  assert.equal(policy.rollbackEpoch, 1);
  assert.equal(policy.guardrails.status, 'measured');
  assert.equal(policy.guardrails.report.breached, true);

  // Unpriced live-model usage must still fail closed with GUARDRAIL_PROVENANCE_UNKNOWN.
  const unpricedBase = replayProvider();
  const unpricedProvider = {
    ...unpricedBase, mode: 'native',
    async generate(args) {
      const result = await unpricedBase.generate(args);
      return { ...result, usage: { ...result.usage, source: 'live-model', estimatedCost: 0.1, currency: 'CNY', priced: false } };
    },
  };
  const s2 = await setup(t, unpricedProvider);
  const admin2 = await s2.login('admin'), alice2 = await s2.login('alice');
  assert.equal((await seedCohort(s2, admin2, canaryPolicy({ thresholds: { minSamples: 5, maxAvgCost: 0.05 } }))).status, 200);
  const thread2 = (await s2.req('/sessions', { token: alice2, method: 'POST', body: {} })).data.id;
  for (let i = 0; i < 5; i++) await finalTask(s2, alice2, thread2, `unpriced-task-${i}`);
  const unpricedPolicy = (await s2.req('/admin/rollout', { token: admin2 })).data;
  assert.equal(unpricedPolicy.guardrails.status, 'unavailable');
  assert.deepEqual(unpricedPolicy.guardrails.reasonCodes, ['GUARDRAIL_PROVENANCE_UNKNOWN']);
});

test('live-model usage produces measured A/B cohort evidence in GET /admin/ab-metrics', async (t) => {
  const base = replayProvider();
  const provider = {
    ...base, mode: 'native',
    async generate(args) {
      const result = await base.generate(args);
      return { ...result, usage: { ...result.usage, source: 'live-model', estimatedCost: 0.05, currency: 'CNY', priced: true, pricingSource: 'configured-model-rates' } };
    },
  };
  const pass = 'ab-test-password-16chars';
  const perArm = 12;
  const accounts = [
    { username: 'admin', role: 'admin', password: pass },
    ...Array.from({ length: perArm * 2 }, (_, i) => ({ username: `ab_user_${String(i).padStart(2, '0')}`, role: 'user', password: pass })),
  ];
  const s = await setup(t, provider, { allowDemoAccounts: false, accounts });
  const admin = await s.login('admin', pass);
  const startIso = new Date(Date.now() - 60000).toISOString();
  const futureEndIso = new Date(Date.now() + 600000).toISOString();
  const configured = await seedCohort(s, admin, {
      experimentId: 'exp-live-ab',
      mode: 'canary',
      canaryWeightPct: 0,
      currency: 'CNY',
      minUsersPerArm: 5,
      minTasksPerArm: 5,
      baselineRate: 0.02,
      mde: 0.5,
      windowStart: startIso,
      windowEnd: futureEndIso,
    });
  assert.equal(configured.status, 200);
  const { stableVersion, canaryVersion } = configured.data;

  // Assign first 12 users deterministically to stable arm (canaryWeightPct: 0), then next 12 to canary arm (canaryWeightPct: 100).
  for (let i = 0; i < perArm * 2; i++) {
    if (i === perArm) {
      assert.equal((await seedCohort(s, admin, { canaryWeightPct: 100 })).status, 200);
    }
    const username = `ab_user_${String(i).padStart(2, '0')}`;
    const tok = await s.login(username, pass);
    const session = (await s.req('/sessions', { token: tok, method: 'POST', body: { name: `ab-${i}` } })).data;
    assert.equal(session.variant, i < perArm ? stableVersion : canaryVersion);
    const taskId = `ab-task-${i}`;
    const job = await finalTask(s, tok, session.id, taskId);
    const armIndex = i < perArm ? i : i - perArm;
    const shouldAdopt = i < perArm ? armIndex < 2 : armIndex < 10;
    if (shouldAdopt) {
      const artifact = job.artifacts[0];
      const adopted = await s.req('/tasks/adopt', { token: tok, method: 'POST', body: { threadId: session.id, taskId, path: artifact.path, sha256: artifact.sha256 } });
      assert.equal(adopted.status, 200);
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 25));
  const frozenEndIso = new Date(Date.now() - 5).toISOString();
  assert.equal((await seedCohort(s, admin, { windowEnd: frozenEndIso })).status, 200);

  const metrics = await s.req('/admin/ab-metrics', { token: admin });
  assert.equal(metrics.status, 200);
  assert.equal(metrics.data.status, 'measured', JSON.stringify(metrics.data));
  assert.equal(metrics.data.guardrails.status, 'insufficient');
  assert.equal(metrics.data.guardrails.samples, perArm, 'the stable arm cannot pad safety samples');
  assert.equal(metrics.data.evidence.provenance, 'live-ledger');
  assert.equal(metrics.data.evidence.arms[0].users, perArm);
  assert.equal(metrics.data.evidence.arms[1].users, perArm);
  assert.ok(metrics.data.evidence.significance.pValue < 0.05);
  assert.equal(metrics.data.evidence.canPromote, false, 'successive canary cohorts are not a randomized experiment');
  assert.ok(metrics.data.reasonCodes.includes('NOT_RANDOMIZED_AB'));
});

test('runShadow obeys native provider contract with isolated identity, staged attachments and shadow_runs telemetry', async (t) => {
  const base = replayProvider();
  const shadowCalls = [];
  const activeOwners = new Set();
  let failNextShadow = false;
  const provider = {
    ...base,
    mode: 'native',
    async generate(args) {
      // Enforce strict native-provider.mjs contract on every call (including shadow).
      if (!args.ownerId || !args.threadId || !args.taskId || typeof args.step !== 'string') {
        throw new TypeError('Trusted owner/thread/task/step identity is required');
      }
      if (activeOwners.has(args.ownerId)) {
        throw Object.assign(new Error('Owner already executing'), { code: 'RUNTIME_BUSY' });
      }
      activeOwners.add(args.ownerId);
      try {
        if (args.isShadow) {
          const stagedOnDisk = await Promise.all((args.attachments || []).map(async (item) => ({
            path: item.path,
            exists: Boolean(args.isolateDir && existsSync(path.join(args.isolateDir, item.path))),
            content: args.isolateDir ? await readFile(path.join(args.isolateDir, item.path), 'utf8') : null,
          })));
          shadowCalls.push({
            ownerId: args.ownerId,
            threadId: args.threadId,
            taskId: args.taskId,
            step: args.step,
            variant: args.variant,
            attachments: args.attachments,
            isolateDir: args.isolateDir,
            stagedOnDisk,
          });
          if (failNextShadow) {
            failNextShadow = false;
            throw Object.assign(new Error('Simulated shadow timeout'), { code: 'NATIVE_SHADOW_TIMEOUT' });
          }
        } else {
          // Hold the main owner lock briefly to ensure shadow runs concurrently with an isolated shadow ownerId.
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return await base.generate(args);
      } finally {
        activeOwners.delete(args.ownerId);
      }
    },
  };
  const s = await setup(t, provider);
  const admin = await s.login('admin'), alice = await s.login('alice');
  const aliceId = (await s.req('/auth/me', { token: alice })).data.user.id;
  const configured = await seedCohort(s, admin, { experimentId: 'exp-shadow', mode: 'shadow', canaryWeightPct: 0, currency: 'CNY' });
  assert.equal(configured.status, 200);

  const ref = base.scenario.attachments[0];
  assert.equal((await s.req(`/workspace/files?path=${encodeURIComponent(ref.path)}`, { token: alice, method: 'PUT', raw: ref.content })).status, 201);

  const session = (await s.req('/sessions', { token: alice, method: 'POST', body: { name: 'shadow-test' } })).data;
  assert.equal((await s.req('/messages', {
    token: alice,
    method: 'POST',
    body: { threadId: session.id, clientMessageId: 'shadow-src-1', text: base.scenario.prompt, attachments: [ref.path] },
  })).status, 202);
  await waitFor(s, alice, session.id, 'shadow-src-1', 'waiting');

  const waitShadowTotal = async (expectedTotal) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rolloutData = (await s.req('/admin/rollout', { token: admin })).data;
      if (rolloutData.shadow?.total >= expectedTotal) return rolloutData;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.fail(`shadow total did not reach ${expectedTotal}`);
  };

  const firstRollout = await waitShadowTotal(1);
  assert.deepEqual(firstRollout.shadow, { total: 1, live: 0, completed: 1, failed: 0, lastErrorCode: null });
  assert.equal(shadowCalls.length, 1);
  assert.equal(shadowCalls[0].ownerId, `shadow:${aliceId}`);
  assert.notEqual(shadowCalls[0].ownerId, aliceId);
  assert.equal(shadowCalls[0].threadId, 'shadow-thread-shadow-src-1');
  assert.equal(shadowCalls[0].taskId, 'shadow-task-shadow-src-1');
  assert.equal(shadowCalls[0].variant, configured.data.canaryVersion);
  assert.equal(shadowCalls[0].attachments.length, 1);
  assert.equal(shadowCalls[0].attachments[0].path, ref.path);
  assert.equal(shadowCalls[0].attachments[0].content, ref.content);
  assert.equal(shadowCalls[0].stagedOnDisk[0].exists, true);
  assert.equal(shadowCalls[0].stagedOnDisk[0].content, ref.content);
  assert.equal(existsSync(shadowCalls[0].isolateDir), false, 'ephemeral shadow dir must be cleaned up');

  // Verify user task table and workspace were not polluted by shadow execution.
  const aliceState = (await s.req(`/state?threadId=${session.id}`, { token: alice })).data;
  assert.equal(aliceState.queue.jobs.length, 1);
  assert.equal(aliceState.queue.jobs[0].id, 'shadow-src-1');

  // Second request triggers a recorded shadow failure without affecting the user task.
  failNextShadow = true;
  assert.equal((await s.req('/messages', {
    token: alice,
    method: 'POST',
    body: { threadId: session.id, clientMessageId: 'shadow-src-2', text: base.scenario.prompt, attachments: [ref.path] },
  })).status, 202);
  await waitFor(s, alice, session.id, 'shadow-src-2', 'waiting');

  const secondRollout = await waitShadowTotal(2);
  assert.deepEqual(secondRollout.shadow, { total: 2, live: 0, completed: 1, failed: 1, lastErrorCode: 'NATIVE_SHADOW_TIMEOUT' });
});

test('simulated A/B analysis exercises Wilson intervals, permutation significance and ROI without promotion', async (t) => {
  const s = await setup(t);
  const admin = await s.login('admin');
  const run = body => s.req('/admin/ab-metrics/simulate', { token: admin, method: 'POST', body });
  const neutral = await run({});
  assert.equal(neutral.data.evidence.significance.difference, 0);
  assert.equal(neutral.data.evidence.significance.significant, false);
  assert.equal(neutral.data.evidence.canPromote, false);
  const simulated = await run({stableAdoptionRate:0.05, canaryAdoptionRate:0.80});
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

test('operations are admin-only, stale actions fail, and rollback history survives restart', async t => {
  const s = await setup(t);
  const admin = await s.login('admin'), ordinary = await s.login('alice');
  const get = () => s.req('/api/v1/rollout/overview', { token: admin });
  const act = body => s.req('/api/v1/rollout/'+body.action, { token: admin, method: 'POST', body });
  assert.equal((await s.req('/api/v1/rollout/overview')).status, 401);
  for (const endpoint of ['overview','trace?id=test','advance','rollback','incidents/1/claim']) {
    assert.equal((await s.req('/api/v1/rollout/' + endpoint, { token: ordinary, method: ['advance','rollback','incidents/1/claim'].includes(endpoint) ? 'POST' : 'GET' })).status, 403);
  }
  assert.equal((await get()).data.revision, 0);
  assert.equal((await act({ action: 'advance', target: 'shadow', revision: 0 })).status, 400);
  const input = { action: 'advance', target: 'shadow', revision: 0, ownerId: 'impostor', reason: 'qa@example.org' };
  const writes = await Promise.all([act(input), act(input)]);
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  assert.equal((await act({ ...input, target: 'canary_5', revision: 1 })).data.code, 'RELEASE_GATE_BLOCKED');
  assert.equal((await s.req('/admin/rollout', { token: admin, method: 'POST', body: canaryPolicy() })).status, 409);
  assert.equal((await act({ action: 'rollback', reason: 'qa', revision: 1 })).status, 200);
  assert.equal((await act({ action: 'rollback', reason: 'qa', revision: 1 })).status, 409);
  const current = (await get()).data;
  assert.equal(current.incidents.length, 1);
  assert.equal(current.history[1].reason, '[REDACTED]');
  assert.equal(current.history[1].actor, 'admin');
  assert.equal(current.policy.rollbackEpoch, 1);
  await s.app.close();
  const next = createApplication({ dataDir: s.dataDir, provider: replayProvider() });
  try {
    await next.listen();
    const res = await fetch(next.baseUrl + '/api/v1/rollout/overview', { headers: { authorization: 'Bearer ' + admin } });
    const restarted = await res.json();
    assert.equal(restarted.revision, 2);
    assert.deepEqual(restarted.history, current.history);
    assert.ok(restarted.step.blockers.includes('CANDIDATE_BLOCKED'));
  } finally { await next.close(); }
});

test('queued tasks are checked again after rollback and runtime traces omit other users’ text', async t => {
  const base = replayProvider();
  const hold = Promise.withResolvers(), entered = Promise.withResolvers();
  let calls = 0;
  const provider = { ...base, async generate(args) {
    calls++;
    entered.resolve();
    await hold.promise;
    return base.generate(args);
  } };
  const s = await setup(t, provider);
  const admin = await s.login('admin'), alice = await s.login('alice');
  const post = (url, token, body) => s.req(url, { token, method: 'POST', body });
  await seedCohort(s, admin, canaryPolicy());
  const threadId = (await post('/sessions', alice, {})).data.id;
  const send = id => post('/messages', alice, { threadId, clientMessageId: id, text: base.scenario.prompt });
  try {
    assert.equal((await send('first')).status, 202);
    await entered.promise;
    assert.equal((await send('queued')).status, 202);
    assert.equal((await post('/admin/rollout/rollback', admin, {})).status, 200);
  } finally { hold.resolve(); }
  await waitFor(s, alice, threadId, 'queued', 'failed');
  assert.equal(calls, 1);
  const overview = (await s.req('/api/v1/rollout/overview', { token: admin })).data;
  const trace = (await s.req('/api/v1/rollout/trace?id=' + overview.recent[0].traceId, { token: admin })).data;
  assert.equal(trace.steps[0].error, 'CANARY_ROLLED_BACK');
  assert.ok(trace.steps[0].spans.length > 0);
  assert.ok(!JSON.stringify(trace).includes(base.scenario.prompt));
});
