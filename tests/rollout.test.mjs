import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, symlink, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPolicy, RolloutRouter } from '../app/rollout/router.mjs';
import { computeABEvidence, clusterPermutation, requiredUsersPerArm, wilson } from '../app/rollout/statistics.mjs';
import { SqliteStore } from '../app/data/sqlite-store.mjs';
import { RuntimeCapacity, ShadowRunner } from '../app/rollout/shadow.mjs';
import { summarizeGuardrails } from '../app/rollout/guardrails.mjs';
import { sha256 } from '../app/data/contracts.mjs';

const actor = { id: 'admin', role: 'admin' };
const policy = () => createPolicy({unitValueKnown:true,unitValue:5, agentId: 'writer', experimentId: 'exp-1', stableHash: sha256('stable'), canaryHash: sha256('canary'), stableVersion: 'v1', canaryVersion: 'v2', mode: 'ab_50_50', weight: 50, minUsersPerArm: 20, minTasksPerArm: 20, baselineRate: 0.1, mde: 0.4, windowStart: '2026-01-01T00:00:00Z', windowEnd: '2026-01-02T00:00:00Z' });
function cohort() {
  const p = policy();
  return [0, 1].flatMap((i) => Array.from({ length: 30 }, (_, n) => ({ ownerId: `${i}-owner-${n}`, taskId: `task-${n}`, variant: i ? p.canaryVersion : p.stableVersion, agentHash: i ? p.canaryHash : p.stableHash, experimentId: p.experimentId,
    accountingComplete:true,status: 'completed', createdAt: '2026-01-01T01:00:00Z', finishedAt: '2026-01-01T02:00:00Z', adoptedAt: '2026-01-01T03:00:00Z', cost: 0.1, costSource: 'live', priceKnown: true, currency: 'CNY', adopted: i ? n < 27 : n < 9, ratingUp: false, elapsedMs: 100, editDistance: 0 }))); // Synthetic ledgers exercise the gate, not observed live traffic.
}
test('user-level statistics reject overlap, illegal counts and invalid power parameters', () => {
  assert.equal(requiredUsersPerArm(), 392);
  assert.throws(() => createPolicy({ ...policy(), mode: 'off', weight: 100 }), /MODE_WEIGHT/);
  assert.throws(() => createPolicy({ ...policy(), mode: 'shadow', weight: 5 }), /MODE_WEIGHT/);
  for (const mde of [0, NaN, Infinity, -1]) assert.throws(() => requiredUsersPerArm({ mde }));
  assert.throws(() => wilson(2, 1)); assert.throws(() => wilson(0, 0));
  const a = Array.from({ length: 5 }, (_, i) => ({ ownerId: String(i), totalCount: 1, adoptedCount: 1 }));
  assert.throws(() => clusterPermutation(a, a), /OVERLAPPING/);
  assert.throws(() => clusterPermutation(a, a.map((x) => ({ ...x, ownerId: `b-${x.ownerId}`, adoptedCount: -1 }))), /INVALID_NUMBER/);
  assert.throws(() => clusterPermutation(a, a.map((x) => ({ ...x, ownerId: `b-${x.ownerId}` })), { iterations: 0 }));
});
test('server A/B evidence binds identity, epoch, hashes, mature window and live costs', () => {
  const p = policy(), tasks = cohort(), report = computeABEvidence(p, tasks);
  assert.equal(report.canPromote, true); assert.equal(report.arms[0].users, 30); assert.equal(report.arms[0].tasks, 30); assert.equal(report.significance.unit, 'independent-user-average'); assert.match(report.digest, /^[a-f0-9]{64}$/);
  const changes = [{ ownerId: tasks[0].ownerId }, { cost: NaN }, { cost: 0, currency: 'USD' }, { costSource: 'fixture' }, { agentHash: sha256('foreign') }, { experimentId: 'wrong' }, { finishedAt: null }, { adopted: undefined }, { currency: null }];
  for (const change of changes) { const bad = structuredClone(tasks); Object.assign(bad[30], change); assert.throws(() => computeABEvidence(p, bad)); }
  assert.throws(() => computeABEvidence({ ...p, windowEnd: null }, tasks), /WINDOW/);
  assert.throws(() => computeABEvidence(p, tasks.slice(0, 40)), /UNDERPOWERED/);
  assert.equal(computeABEvidence(p, tasks.map((task) => ({ ...task, costSource: 'fixture' })), { allowFixtures: true }).canPromote, false);
});
test('late adoption and failed/cancelled work remain visible in the cost denominator', () => {
  const tasks = cohort(); tasks[0].status = 'failed'; tasks[0].adopted = false; tasks[0].cost = 2;
  tasks[31].adoptedAt = '2026-01-03T00:00:00Z'; tasks[32].status = 'cancelled'; tasks[32].adopted = false;
  const report = computeABEvidence(policy(), tasks);
  assert.equal(report.arms[0].tasks, 30); assert.equal(report.arms[0].adopted, 8);
  assert.ok(Math.abs(report.arms[0].cost - 4.9) < 1e-10); assert.equal(report.arms[1].adopted, 25);
});
async function storeFixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-rollout-'));
  const store = new SqliteStore({ dataDir, instanceId: 'instance' });
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const p = await store.setPolicy(policy());
  for (const task of cohort()) {
    await store.recordSession(task.ownerId, { id: 'thread' }); await store.recordTask(task.ownerId, { ...task, threadId: 'thread' });
    await store.recordUsage(task.ownerId, { taskId: task.taskId, cost: task.cost, source: task.costSource, currency: task.currency, priceKnown: true });
    if (task.adopted) await store.recordEvent(task.ownerId, { taskId: task.taskId, key: 'artifact', type: 'artifact_adopted', createdAt: task.adoptedAt, editDistance: 0 });
  }
  return { store, p };
}
test('routing is sticky, recycles only at idle, and promotion recomputes stored evidence', async (t) => {
  const { store, p } = await storeFixture(t), router = new RolloutRouter({ store, instanceId: 'instance' });
  assert.deepEqual(await router.resolve({ agentId: p.agentId, ownerId: 'owner' }), await router.resolve({ agentId: p.agentId, ownerId: 'owner' }));
  const otherNode = new RolloutRouter({ store, instanceId: 'a-different-node' });
  assert.equal(router.bucket(p.experimentId, 'owner'), otherNode.bucket(p.experimentId, 'owner'));
  assert.equal(await router.shouldRecycle({ agentId: p.agentId, ownerId: 'owner', currentHash: sha256('old'), hasActiveTurn: true }), false);
  assert.equal(await router.shouldRecycle({ agentId: p.agentId, ownerId: 'owner', currentHash: sha256('old'), hasActiveTurn: false }), true);
  await assert.rejects(router.promote({ agentId: p.agentId, actor: { id: 'user', role: 'user' }, abReport: { significant: true } }), /ADMIN_REQUIRED/);
  const promoted = await router.promote({ agentId: p.agentId, actor }); assert.equal(promoted.policy.mode, 'full'); assert.equal(promoted.report.canPromote, true);
});
test('rollback blocks old turns and routes stable immediately during database outage', async (t) => {
  const { store, p } = await storeFixture(t);
  let outage = false;
  const router = new RolloutRouter({ store: { loadPolicy: (...args) => outage ? Promise.reject(new Error('db unavailable')) : store.loadPolicy(...args), rollback: (...args) => outage ? Promise.reject(new Error('db unavailable')) : store.rollback(...args) }, instanceId: 'instance' });
  await router.policy(p.agentId); outage = true;
  const start = performance.now(), rollback = router.emergencyRollback({ agentId: p.agentId, actor, reason: 'test_outage' });
  assert.ok(performance.now() - start < 100);
  await assert.rejects(router.assertDispatchAllowed({ agentId: p.agentId, agentHash: p.canaryHash }), /CANARY_ROLLED_BACK/);
  assert.equal((await router.resolve({ agentId: p.agentId, ownerId: 'owner' })).agentHash, p.stableHash);
  assert.equal((await rollback.persistence).persisted, false);
  outage = false; assert.equal((await router.flushRollbacks())[0].persisted, true); assert.equal((await store.loadPolicy(p.agentId)).mode, 'off');
});
test('promotion cannot override a rollback arriving while its ledger read is pending', async (t) => {
  const { store, p } = await storeFixture(t);
  let resume; const pause = new Promise((resolve) => { resume = resolve; });
  const router = new RolloutRouter({ instanceId: 'instance', store: { loadPolicy: (...args) => store.loadPolicy(...args), rollback: (...args) => store.rollback(...args), async promoteAtomic(agent, decide) { await pause; return store.promoteAtomic(agent, decide); } } });
  await router.policy(p.agentId);
  const promotion = router.promote({ agentId: p.agentId, actor });
  const rollback = router.emergencyRollback({ agentId: p.agentId, actor }); await rollback.persistence; resume();
  await assert.rejects(promotion, /CANARY_ROLLED_BACK/); assert.equal((await store.loadPolicy(p.agentId)).mode, 'off');
});
test('guardrails exclude shadow and evaluation ledgers and reject missing live provenance', () => {
  const tasks = cohort().slice(0, 25).map((task) => ({ ...task, status: 'failed' }));
  const report = summarizeGuardrails([...tasks, { isShadow: true, cost: NaN }]); assert.equal(report.samples, 25); assert.equal(report.breached, true);
  assert.throws(() => summarizeGuardrails(tasks.map((task) => ({ ...task, costSource: 'fixture' }))), /PROVENANCE/);
  assert.equal(summarizeGuardrails(tasks.slice(0, 3)).sufficient, false);
});
test('progressive rollout requires each dwell, shadow contract and canary guard', async (t) => {
  const { store } = await storeFixture(t);
  let now = Date.parse('2026-02-01T00:00:00Z');
  const p = await store.setPolicy({ ...policy(), agentId: 'progressive', experimentId: 'progressive-exp', mode: 'off', weight: 0, stageStartedAt: new Date(now).toISOString(), windowStart: new Date(now).toISOString(), windowEnd: null });
  const router = new RolloutRouter({ store, instanceId: 'instance', now: () => now });
  assert.equal((await router.advance({ agentId: p.agentId, actor })).mode, 'shadow');
  await assert.rejects(router.advance({ agentId: p.agentId, actor }), /DWELL/);
  now += 86400001;
  await assert.rejects(router.advance({ agentId: p.agentId, actor }), /SHADOW_SAMPLE/);
  for (let i = 0; i < 50; i++) {
    const task = { taskId: `shadow-${i}`, threadId: 'thread', agentHash: p.canaryHash, variant: p.canaryVersion, experimentId: p.experimentId, status: 'completed', isShadow: true, contractPassed: true, createdAt: '2026-02-01T01:00:00Z', finishedAt: '2026-02-01T02:00:00Z', elapsedMs: 100 };
    await store.recordSession('shadow-owner', { id: 'thread' }); await store.recordTask('shadow-owner', task); await store.recordUsage('shadow-owner', { taskId: task.taskId, cost: 0.1, currency: 'CNY', source: 'live', priceKnown: true, isShadow: true });
  }
  assert.equal((await router.advance({ agentId: p.agentId, actor })).weight, 5);
  now += 86400001;
  await assert.rejects(router.advance({ agentId: p.agentId, actor }), /GUARDRAIL/);
  for (let i = 0; i < 20; i++) {
    const task = { taskId: `canary-${i}`, threadId: 'thread', agentHash: p.canaryHash, variant: p.canaryVersion, experimentId: p.experimentId, accountingComplete:true,status: 'completed', createdAt: '2026-02-02T01:00:00Z', finishedAt: '2026-02-02T02:00:00Z', elapsedMs: 100 };
    await store.recordSession('canary-owner', { id: 'thread' }); await store.recordTask('canary-owner', task); await store.recordUsage('canary-owner', { taskId: task.taskId, cost: 0.1, currency: 'CNY', source: 'live', priceKnown: true });
  }
  assert.equal((await router.advance({ agentId: p.agentId, actor })).weight, 20);
  await assert.rejects(router.advance({ agentId: p.agentId, actor }), /DWELL/);
});
test('shadow reserves capacity and denies unknown tools, input writes and symlink escapes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-shadow-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  const outside = path.join(root, 'real-workspace.md'); await writeFile(outside, 'unchanged');
  const capacity = new RuntimeCapacity(2), usage = [];
  const runner = new ShadowRunner({ shadowOwnerId: 'shadow', capacity, scratchParent: root, recordUsage: async (owner, row) => usage.push({ owner, ...row }), execute: async (context) => {
    assert.equal(context.ownerId, 'shadow'); assert.equal(context.otelEnvironment, 'shadow');
    assert.equal((await context.tools('read_file', { path: 'inputs/uploads/reference.md' })).content, 'source');
    assert.equal((await lstat(path.join(context.workspace, 'inputs/uploads/reference.md'))).mode & 0o222, 0);
    let invoked = false;
    await assert.rejects(context.tools('send_email', {}, () => { invoked = true; }), /SHADOW_TOOL_DENIED/); assert.equal(invoked, false);
    await assert.rejects(context.tools('write_file', { path: 'inputs/uploads/reference.md', content: 'changed' }), /PATH_REJECTED/);
    await symlink(outside, path.join(context.workspace, 'outputs', 'escape.md'));
    await assert.rejects(context.tools('write_file', { path: 'outputs/escape.md', content: 'changed' }), /SYMLINK/);
    await context.tools('write_file', { path: 'outputs/result.md', content: 'shadow only' });
    await assert.rejects(context.tools('write_file', { path: 'outputs/result.md', content: 'overwrite' }), /EEXIST/);
    return { usage: { cost: 0.1, currency: 'CNY', source: 'fixture' } };
  } });
  const input = { sourceOwnerId: 'real', taskId: 'source-task', canaryHash: sha256('canary'), inputSnapshot: { text: 'test', files: [{ path: 'inputs/uploads/reference.md', content: 'source', sha256: sha256('source') }] } };
  const release = capacity.reserve('real'); assert.equal((await runner.run(input)).ran, false); release();
  capacity.primaryQueueDepth = 1; assert.equal((await runner.run(input)).ran, false); capacity.primaryQueueDepth = 0;
  const result = await runner.run(input); assert.equal(result.ran, true); assert.equal(result.osIsolated, false); assert.equal(capacity.active.size, 0);
  assert.equal(usage[0].owner, 'shadow'); assert.equal(usage[0].isShadow, true); assert.equal(await readFile(outside, 'utf8'), 'unchanged');
  await assert.rejects(runner.run({ ...input, sourceOwnerId: 'shadow' }), /IDENTITY/);
  assert.equal(new RuntimeCapacity(1).reserve('shadow', { shadow: true }), null);
});

test('USD evidence remains typed and unknown business value or zero ROI denominator never promotes',()=>{const p={...policy(),currency:'USD'};const rows=cohort().map(row=>({...row,currency:'USD'}));assert.equal(computeABEvidence(p,rows,{now:Date.parse('2026-01-03')} ).arms[0].currency,'USD');assert.throws(()=>computeABEvidence({...p,unitValueKnown:false},rows,{now:Date.parse('2026-01-03')}),/UNIT_VALUE_UNKNOWN/);assert.throws(()=>computeABEvidence(p,rows.map(row=>({...row,cost:0})),{now:Date.parse('2026-01-03')}),/ROI_UNKNOWN/);});
