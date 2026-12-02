import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { openPostgres, migratePostgres, PostgresStore } from '../app/data/postgres.mjs';
import { createPolicy, RolloutRouter } from '../app/rollout/router.mjs';
import { sha256 } from '../app/data/contracts.mjs';
import { mkdir, writeFile, readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNativeProvider } from '../app/runtime/native-provider.mjs';
import { createNativeShadowExecutor } from '../app/rollout/native-shadow.mjs';
import { RuntimeCapacity } from '../app/rollout/shadow.mjs';
import { nativeGateway } from '../tests/fixtures/native-gateway.mjs';

const command = promisify(execFile);
const container = `eval-trace-pg-${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('hex'); // Ephemeral test credential; never printed.
const image = 'postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73';
let pool, runtimePool, passed = false;
const startedAt = new Date().toISOString();
const sourceCommit = (await command('git', ['rev-parse', 'HEAD']).catch(() => ({ stdout: '' }))).stdout.trim() || null;
const sourceDirty = !!(await command('git', ['status', '-s']).catch(() => ({ stdout: '' }))).stdout.trim();
const sourceFiles = (await command('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard']).catch(() => ({ stdout: '' }))).stdout.split('\0').filter(Boolean).sort();
const sourceTreeDigest = sourceFiles.length ? sha256(JSON.stringify(await Promise.all(sourceFiles.map(async (file) => [file, sha256(await readFile(file))])))) : null;
let checks = 0;
async function check(label, operation) { await operation(); checks++; console.log(`POSTGRES PASS: ${label}`); }
const rejectsCode = (promise, code) => assert.rejects(promise, (error) => error.code === code);
try {
  await command('docker', ['run', '--rm', '-d', '--name', container, '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=eval_trace_test', '-p', '127.0.0.1::5432', image]);
  const ports = JSON.parse((await command('docker', ['inspect', '--format', '{{json .NetworkSettings.Ports}}', container])).stdout);
  const port = Number(ports['5432/tcp'][0].HostPort);
  pool = openPostgres(`postgresql://postgres:${password}@127.0.0.1:${port}/eval_trace_test`);
  const deadline = Date.now() + 45000;
  while (true) { try { await pool.query('SELECT 1'); break; } catch { if (Date.now() > deadline) throw new Error('PostgreSQL readiness timed out'); await delay(100); } }
  await check('checksummed migrations apply once and remain unchanged', async () => {
    assert.deepEqual(await migratePostgres(pool), { migrations: 3, applied: 3 });
    assert.deepEqual(await migratePostgres(pool), { migrations: 3, applied: 0 });
    const checksum = (await pool.query('SELECT checksum FROM eval_trace.migrations WHERE version=1')).rows[0].checksum;
    await pool.query("UPDATE eval_trace.migrations SET checksum='tampered' WHERE version=1");
    await rejectsCode(migratePostgres(pool), 'MIGRATION_CHECKSUM_MISMATCH');
    await pool.query('UPDATE eval_trace.migrations SET checksum=$1 WHERE version=1', [checksum]);
  });
  const instanceId = randomUUID(), alice = randomUUID(), bob = randomUUID(), actor = { id: randomUUID(), role: 'admin' };
  await pool.query('INSERT INTO eval_trace.shards VALUES($1,$2,$3,$4),($1,$5,$6,$4)', [instanceId, '0', 'node-a', 1, '1', 'node-b']);
  await pool.query('INSERT INTO eval_trace.control_terms VALUES($1,$2,$3)', [instanceId, 'node-a', 1]);
  await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4),($1,$5,$6,$4)', [instanceId, alice, '0', 'user', bob, '1']);
  let epoch = 1;
  const store = new PostgresStore({ pool, instanceId, nodeId: 'node-a', role: 'eval_trace_node_a', shardEpoch: () => epoch, controlEpoch: 1 });
  const wrongNode = new PostgresStore({ pool, instanceId, nodeId: 'node-b', role: 'eval_trace_node_b', shardEpoch: 1, controlEpoch: 1 });
  await check('NOSUPERUSER roles cannot provision owners or migrate', async () => {
    const roles = (await pool.query("SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname='eval_trace_node_a'")).rows[0];
    assert.deepEqual(roles, { rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    await rejectsCode(store.transaction(alice, (client) => client.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4)', [instanceId, randomUUID(), '0', 'user'])), '42501');
    await rejectsCode(store.transaction(alice, (client) => client.query("UPDATE eval_trace.migrations SET checksum='x'")), '42501');
  });
  await check('current shard owner writes; wrong node and missing owner context fail SH001', async () => {
    await store.recordSession(alice, { id: 'alice-thread' });
    await rejectsCode(store.recordSession(bob, { id: 'foreign-thread' }), 'SH001');
    await rejectsCode(wrongNode.recordSession(alice, { id: 'foreign-node' }), 'SH001');
    await rejectsCode(store.transaction(null, (client) => client.query('INSERT INTO eval_trace.sessions(instance_id,owner_id,id) VALUES($1,$2,$3)', [instanceId, alice, 'no-owner-context'])), 'SH001');
  });
  await check('stale shard epochs fail without blocking the new owner lease', async () => {
    await pool.query('UPDATE eval_trace.shards SET epoch=2 WHERE instance_id=$1 AND shard_id=$2', [instanceId, '0']);
    await rejectsCode(store.recordSession(alice, { id: 'stale' }), 'SH001'); epoch = 2;
    await store.recordSession(alice, { id: 'new-epoch' });
  });
  await check('production readiness rejects an admin connection and accepts a restricted principal', async () => {
    await rejectsCode(store.verify(), 'DATABASE_RUNTIME_ROLE_UNSAFE');
    await pool.query(`CREATE ROLE eval_trace_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
    await pool.query('GRANT eval_trace_node_a TO eval_trace_runtime');
    runtimePool = openPostgres(`postgresql://eval_trace_runtime:${password}@127.0.0.1:${port}/eval_trace_test`);
    const runtimeStore = new PostgresStore({ pool: runtimePool, instanceId, nodeId: 'node-a', role: 'eval_trace_node_a', shardEpoch: 2, controlEpoch: 1 });
    assert.equal((await runtimeStore.verify()).mode, 'postgres-fenced');
    await runtimeStore.recordSession(alice, { id: 'restricted-principal' });
    await rejectsCode(runtimeStore.recordSession(bob, { id: 'restricted-foreign' }), 'SH001');
  });
  const task = { taskId: 'task', threadId: 'alice-thread', agentHash: sha256('stable'), variant: 'v1', experimentId: 'exp', accountingComplete:true,status: 'completed', createdAt: '2026-01-01T01:00:00Z', finishedAt: '2026-01-01T02:00:00Z' };
  await store.recordTask(alice, task);
  await store.recordTurn(alice, { id: 'turn', taskId: 'task', traceId: 'a'.repeat(32), stepIndex: 1, snapshot: { reply: 'redacted summary' }, elapsedMs: 20 });
  await check('composite foreign keys reject another owner and mismatched task thread', async () => {
    await rejectsCode(store.recordTask(alice, { ...task, taskId: 'wrong', threadId: 'missing' }), '23503');
    await store.recordSession(alice, { id: 'second-thread' });
    await rejectsCode(store.enqueue(alice, { threadId: 'second-thread', taskId: 'task', stepIndex: 1, queueId: 'q', traceId: 'a'.repeat(32), snapshot: { reply: 'safe' } }), '23503');
    await rejectsCode(store.recordUsage(alice, { taskId: 'task', cost: 0, currency: 'CNY', source: 'live' }), 'PRICE_UNKNOWN');
    await rejectsCode(store.recordUsage(alice, { taskId: 'task', cost: NaN, currency: 'CNY', source: 'live', priceKnown: true }), 'INVALID_NUMBER');
  });
  const outboxItem = { threadId: 'alice-thread', taskId: 'task', traceId: 'a'.repeat(32), stepIndex: 1, queueId: 'triage', snapshot: { reply: 'safe summary' } };
  await check('concurrent workers claim one cluster; expired leases cannot acknowledge', async () => {
    const queued = await Promise.all(Array.from({ length: 6 }, () => store.enqueue(alice, outboxItem)));
    assert.equal(queued.filter(Boolean).length, 1);
    const now = Date.now() + 20;
    const claims = await Promise.all(Array.from({ length: 6 }, () => store.claim(alice, { now, leaseMs: 100 })));
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean), reclaimed = await store.claim(alice, { now: now + 101, leaseMs: 100 });
    assert.equal(first.idempotencyKey, reclaimed.idempotencyKey);
    await rejectsCode(store.ack(alice, first, { now: now + 102 }), 'OUTBOX_LEASE_LOST');
    await store.ack(alice, reclaimed, { now: now + 102, hydrated: true });
    assert.equal((await store.outbox(alice))[0].status, 'completed');
  });
  await check('different task runs in the same thread do not collapse into one cluster', async () => {
    await store.recordTask(alice, { ...task, taskId: 'next-task', experimentId: null });
    await store.recordTurn(alice, { id: 'next-turn', taskId: 'next-task', traceId: 'b'.repeat(32), stepIndex: 1, snapshot: { reply: 'next task' }, elapsedMs: 20 });
    await store.enqueue(alice, { ...outboxItem, taskId: 'next-task', traceId: 'b'.repeat(32) });
    assert.equal((await store.outbox(alice)).length, 2);
  });
  const p = createPolicy({unitValueKnown:true,unitValue:5, agentId: 'writer', experimentId: 'exp', stableHash: sha256('stable'), canaryHash: sha256('canary'), stableVersion: 'v1', canaryVersion: 'v2', mode: 'ab_50_50', weight: 50, minUsersPerArm: 20, minTasksPerArm: 20, baselineRate: 0.1, mde: 0.4, windowStart: '2026-01-01T00:00:00Z', windowEnd: '2026-01-02T00:00:00Z' });
  await store.setPolicy(p);
  await check('global policy writes require the control node and current control epoch', async () => {
    await rejectsCode(wrongNode.setPolicy(p), 'SH001');
    const staleControl = new PostgresStore({ pool, instanceId, nodeId: 'node-a', role: 'eval_trace_node_a', shardEpoch: 2, controlEpoch: 0 });
    await rejectsCode(staleControl.setPolicy(p), 'SH001');
    await rejectsCode(store.transaction(null, (client) => client.query("UPDATE eval_trace.rollout_policies SET policy=jsonb_set(policy,'{weight}','100') WHERE instance_id=$1", [instanceId])), '23514');
  });
  // Synthetic rows test SQL accounting. They are not evidence of live model quality or business uplift.
  for (let arm = 0; arm < 2; arm++) for (let i = 0; i < 30; i++) {
    const owner = randomUUID();
    await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4)', [instanceId, owner, '0', 'user']);
    await store.recordSession(owner, { id: 'thread' });
    await store.recordTask(owner, { ...task, threadId: 'thread', variant: arm ? 'v2' : 'v1', agentHash: arm ? p.canaryHash : p.stableHash });
    // Two usage rows per task verify preaggregation avoids multiplying cost by event count.
    for (let usage = 0; usage < 2; usage++) await store.recordUsage(owner, { taskId: 'task', cost: 0.05, currency: 'CNY', source: 'live', priceKnown: true });
    if (i < (arm ? 27 : 9)) {
      await store.recordEvent(owner, { taskId: 'task', key: 'artifact-1', type: 'artifact_adopted', createdAt: '2026-01-01T03:00:00Z', editDistance: 0.2 });
      await store.recordEvent(owner, { taskId: 'task', key: 'artifact-2', type: 'artifact_adopted', createdAt: '2026-01-01T04:00:00Z', editDistance: 0.1 });
    }
  }
  // The setup task would otherwise have unknown cost and must not disappear silently from the cohort.
  await store.recordUsage(alice, { taskId: 'task', cost: 0.1, currency: 'CNY', source: 'live', priceKnown: true });
  const router = new RolloutRouter({ store, instanceId });
  await check('SQL cohort preaggregates costs and retains the final adoption edit distance', async () => {
    const cohort = await store.cohort('writer'); assert.equal(cohort.length, 61);
    assert.ok(Math.abs(cohort.reduce((sum, row) => sum + row.cost, 0) - 6.1) < 1e-9);
    assert.equal(cohort.filter((row) => row.adopted).length, 36);
    assert.ok(cohort.filter((row) => row.adopted).every((row) => row.editDistance === 0.1));
    const report = await router.evidence('writer'); assert.equal(report.canPromote, true);
  });
  await check('promotion and rollback serialize on the policy; blocked candidates stay off', async () => {
    await router.policy('writer');
    const promotion = router.promote({ agentId: 'writer', actor });
    const rollback = router.emergencyRollback({ agentId: 'writer', actor, reason: 'concurrent_test' });
    await Promise.allSettled([promotion, rollback.persistence]);
    assert.equal((await store.loadPolicy('writer')).mode, 'off');
    await rejectsCode(router.assertDispatchAllowed({ agentId: 'writer', agentHash: p.canaryHash }), 'CANARY_ROLLED_BACK');
    assert.equal((await router.resolve({ agentId: 'writer', ownerId: alice })).agentHash, p.stableHash);
  });
  await check('partial priced receipts do not attest a whole task cost',async()=>{const owner=randomUUID();await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4)',[instanceId,owner,'0','user']);await store.recordSession(owner,{id:'partial-thread'});const partial={...task,taskId:'partial-task',threadId:'partial-thread',accountingComplete:false};await store.recordTask(owner,partial);await store.recordUsage(owner,{taskId:'partial-task',cost:0.1,currency:'CNY',source:'live',priceKnown:true});const row=(await store.cohort('writer')).find(item=>item.taskId==='partial-task');assert.equal(row.priceKnown,false);assert.equal(row.accountingComplete,false);});
  await check('real native shadow writes UUID usage and integer latency through fenced PostgreSQL', async () => {
    const shadowOwnerId=randomUUID(),dataDir=await mkdtemp(path.join(os.tmpdir(),'native-shadow-pg-')),gateway=await nativeGateway();
    const provider=createNativeProvider({dataDir,upstreamBaseUrl:gateway.url,gatewayApiKey:'pg-native-shadow-protocol-fixture',model:'native-shadow-fixture',shadowOwnerId,requireIsolation:false,usageSource:'native-protocol-fixture',pricing:{inputPerMillion:3,cachedInputPerMillion:0.3,outputPerMillion:12,currency:'CNY'},timeoutMs:15000});
    try {
      await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4)',[instanceId,shadowOwnerId,'0','shadow']);
      const catalogue=provider.catalogue;
      await store.setPolicy(createPolicy({agentId:catalogue.agentId,experimentId:'native-shadow-exp',stableHash:catalogue.hashFor(catalogue.stable),canaryHash:catalogue.hashFor(catalogue.candidate),stableVersion:catalogue.stable,canaryVersion:catalogue.candidate,mode:'shadow',weight:0}));
      const services={store,capacity:new RuntimeCapacity(),rollout:new RolloutRouter({store,instanceId}),...Object.fromEntries(['recordSession','recordTask','recordTurn','recordUsage'].map(method=>[method,(owner,payload)=>store[method](owner,payload)]))};
      const result=await createNativeShadowExecutor({provider,services,shadowOwnerId}).run({sourceOwnerId:alice,taskId:'primary-for-shadow',canaryHash:catalogue.hashFor(catalogue.candidate),inputSnapshot:{text:'Write a short Markdown outline.',files:[]}});
      assert.equal(result.contractPassed,true);
      const taskRow=(await pool.query('SELECT * FROM eval_trace.tasks WHERE instance_id=$1 AND owner_id=$2',[instanceId,shadowOwnerId])).rows[0];
      assert.equal(taskRow.is_shadow,true);assert.equal(taskRow.status,'completed');assert.equal(taskRow.contract_passed,true);assert.equal(taskRow.variant,catalogue.candidate);assert.ok(Number.isInteger(taskRow.elapsed_ms));
      const usageRow=(await pool.query('SELECT * FROM eval_trace.usage WHERE instance_id=$1 AND owner_id=$2',[instanceId,shadowOwnerId])).rows[0];
      assert.match(usageRow.id,/^[a-f0-9-]{36}$/);assert.equal(usageRow.is_shadow,true);assert.equal(usageRow.source,'fixture');
      const turnRow=(await pool.query('SELECT * FROM eval_trace.turns WHERE instance_id=$1 AND owner_id=$2',[instanceId,shadowOwnerId])).rows[0];assert.ok(Number.isInteger(turnRow.elapsed_ms));
      assert.equal((await store.budgetUsage(shadowOwnerId)).requests,0);assert.equal((await store.cohort(catalogue.agentId))[0].isShadow,true);assert.equal(services.capacity.active.size,0);
    } finally {await provider.close();await gateway.close();await rm(dataDir,{recursive:true,force:true});}
  });
  console.log(`POSTGRES INTEGRATION PASS: ${checks} real database scenarios; synthetic cohort accounting and native protocol fixture`);
  passed = true;
} finally {
  await runtimePool?.end();
  await pool?.end();
  await command('docker', ['rm', '-f', container]).catch(() => {});
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/postgres-integration.json', JSON.stringify({ passed, checks, startedAt, finishedAt: new Date().toISOString(), sourceCommit, sourceDirty, sourceTreeDigest, nodeVersion: process.version, image, database: 'ephemeral PostgreSQL', evidence: 'real roles, migrations, fences and leases; synthetic cohort accounting' }, null, 2) + '\n');
}
