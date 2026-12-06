import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { SqliteStore } from '../app/data/sqlite-store.mjs';
import { snapshotJson, sha256 } from '../app/data/contracts.mjs';
import { OutboxWorker, createLangfuseTransport } from '../app/flywheel/outbox-worker.mjs';
import { createServices } from '../app/data/services.mjs';

async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-data-')), instanceId = randomUUID();
  const store = new SqliteStore({ dataDir, instanceId });
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const owner = randomUUID();
  await store.recordSession(owner, { id: 'thread' });
  await store.recordTask(owner, { taskId: 'task', threadId: 'thread', agentHash: sha256('stable'), variant: 'stable', status: 'completed', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() });
  await store.recordTurn(owner, { id: 'turn', taskId: 'task', traceId: 'a'.repeat(32), stepIndex: 1, snapshot: { reply: 'safe summary' }, elapsedMs: 1 });
  const item = { threadId: 'thread', taskId: 'task', traceId: 'a'.repeat(32), stepIndex: 1, queueId: 'triage', snapshot: { reply: 'safe summary' } };
  return { store, owner, item, dataDir, instanceId };
}
test('owner composite references and immutable task bindings reject mixed facts', async (t) => {
  const { store, owner, item } = await setup(t);
  await assert.rejects(store.recordTask('other-owner', { taskId: 'foreign', threadId: 'thread' }), /FOREIGN KEY/);
  await assert.rejects(store.recordTurn('other-owner', { id: 'turn', taskId: 'task', traceId: 'b'.repeat(32), snapshot: { reply: 'safe' } }), /FOREIGN KEY/);
  await assert.rejects(store.recordTask(owner, { taskId: 'task', threadId: 'thread', agentHash: sha256('candidate'), variant: 'candidate' }), /TASK_BINDING_IMMUTABLE/);
  await store.recordSession(owner, { id: 'different-thread' });
  await assert.rejects(store.enqueue(owner, { ...item, threadId: 'different-thread' }), /OUTBOX_TASK_THREAD_MISMATCH/);
  assert.deepEqual(await store.outbox('other-owner'), []);
});
test('concurrent durable stores claim one step cluster once and reject stale acknowledgements', async (t) => {
  const { store, owner, item, dataDir, instanceId } = await setup(t);
  const second = new SqliteStore({ dataDir, instanceId }); t.after(() => second.close());
  const queued = await Promise.all(Array.from({ length: 8 }, () => store.enqueue(owner, item)));
  assert.equal(queued.filter(Boolean).length, 1);
  const now = Date.now() + 10;
  const claims = await Promise.all([store.claim(owner, { now, leaseMs: 100 }), second.claim(owner, { now, leaseMs: 100 })]);
  assert.equal(claims.filter(Boolean).length, 1);
  const first = claims.find(Boolean), reclaimed = await second.claim(owner, { now: now + 101, leaseMs: 100 });
  assert.equal(reclaimed.id, first.id); assert.notEqual(reclaimed.claimToken, first.claimToken);
  await assert.rejects(store.ack(owner, first, { now: now + 102 }), /OUTBOX_LEASE_LOST/);
  await second.ack(owner, reclaimed, { now: now + 102 });
  assert.equal((await store.outbox(owner))[0].status, 'completed');
});
test('outbox retries use stable external idempotency keys and do not ack failed hydration', async (t) => {
  const { store, owner, item } = await setup(t); await store.enqueue(owner, item);
  let now = Date.now() + 20, hydrations = 0, deliveries = 0, key;
  const worker = new OutboxWorker({ store, now: () => now, transport: {
    async traceExists() { return false; }, async hydrate() { hydrations++; return hydrations > 1; },
    async deliver(row) { deliveries++; key = row.idempotencyKey; return true; },
  } });
  const first = await worker.pollOwner(owner); assert.equal(first.delivered, false); assert.equal(deliveries, 0);
  const retry = (await store.outbox(owner))[0]; assert.equal(retry.status, 'queued'); assert.equal(retry.hydrated, false);
  now = retry.nextAttempt + 1;
  const done = await worker.pollOwner(owner); assert.equal(done.delivered, true); assert.equal(done.hydrated, true);
  assert.equal(key, retry.idempotencyKey); assert.equal((await store.outbox(owner))[0].hydrated, true);
});
test('unrelated workflow runs in one thread remain distinct from revisions of one run', async (t) => {
  const { store, owner, item } = await setup(t);
  await store.enqueue(owner, item);
  await store.recordTurn(owner, { id: 'revision-turn', taskId: 'task', traceId: 'c'.repeat(32), stepIndex: 1, snapshot: { reply: 'revision' } });
  assert.equal(await store.enqueue(owner, { ...item, traceId: 'c'.repeat(32) }), null);
  await store.recordTask(owner, { taskId: 'task-next', threadId: 'thread', agentHash: sha256('stable'), variant: 'stable' });
  await store.recordTurn(owner, { id: 'next-turn', taskId: 'task-next', traceId: 'd'.repeat(32), stepIndex: 1, snapshot: { reply: 'next run' } });
  await store.enqueue(owner, { ...item, taskId: 'task-next', traceId: 'd'.repeat(32) });
  const rows = await store.outbox(owner); assert.equal(rows.length, 2); assert.notEqual(rows[0].idempotencyKey, rows[1].idempotencyKey);
});
test('removed shadow facts are rejected and ordinary usage counts toward the SQLite budget', async (t) => {
  const { store, owner } = await setup(t);
  await assert.rejects(store.recordUsage(owner, { taskId: 'task', cost: 0.1, currency: 'CNY', source: 'fixture', isShadow: true }), /SHADOW_USAGE_UNSUPPORTED/);
  await assert.rejects(store.recordTask(owner, { taskId: 'shadow-task', threadId: 'thread', agentHash: sha256('stable'), variant: 'stable', isShadow: true }), /SHADOW_TASK_UNSUPPORTED/);
  await store.recordUsage(owner, { taskId: 'task', cost: 0.1, currency: 'CNY', source: 'fixture' });
  assert.deepEqual((await store.budgetUsage(owner)).byCurrency, { CNY: 0.1 });
});
test('real HTTP transport hydrates only 404; 401 and 503 retain distinct failure semantics', async (t) => {
  let responseStatus = 404, hydrateCalls = 0, lastKey;
  const server = http.createServer((request, response) => {
    if (request.method === 'GET') { response.writeHead(responseStatus); response.end(); }
    else { lastKey = request.headers['idempotency-key']; response.writeHead(200); response.end('{}'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise((resolve) => server.close(resolve)));
  const transport = createLangfuseTransport({ baseUrl: `http://127.0.0.1:${server.address().port}`, basicAuth: 'local-contract-only', hydrate: async () => { hydrateCalls++; return true; } });
  const { store, owner, item } = await setup(t); await store.enqueue(owner, item);
  let now = Date.now() + 20; const worker = new OutboxWorker({ store, transport, now: () => now });
  responseStatus = 503;
  assert.equal((await worker.pollOwner(owner)).code, 'TELEMETRY_HTTP_503'); assert.equal(hydrateCalls, 0);
  now = (await store.outbox(owner))[0].nextAttempt + 1; responseStatus = 404;
  assert.equal((await worker.pollOwner(owner)).delivered, true); assert.equal(hydrateCalls, 1); assert.match(lastKey, /^[a-f0-9]{64}$/);
  await store.recordSession(owner, { id: 'second' });
  await store.recordTask(owner, { taskId: 'task2', threadId: 'second', agentHash: sha256('stable'), variant: 'stable' });
  await store.recordTurn(owner, { id: 'turn2', taskId: 'task2', traceId: 'b'.repeat(32), snapshot: { reply: 'safe' } });
  await store.enqueue(owner, { ...item, threadId: 'second', taskId: 'task2', traceId: 'b'.repeat(32) }); responseStatus = 401;
  assert.equal((await worker.pollOwner(owner)).terminal, true); assert.equal(hydrateCalls, 1);
  assert.equal((await store.outbox(owner))[1].status, 'dead');
});
test('snapshot boundary rejects cycles, large Unicode frames and credential-bearing objects', () => {
  const cycle = {}; cycle.self = cycle;
  assert.throws(() => snapshotJson(cycle), /SNAPSHOT_INVALID/);
  assert.throws(() => snapshotJson({ reply: '字'.repeat(6000) }), /SNAPSHOT_TOO_LARGE/);
  assert.throws(() => snapshotJson({ authorization: 'unredacted credential' }), /SNAPSHOT_SECRET_REJECTED/);
  assert.match(snapshotJson({ authorization: '[redacted]', tools: [{ args: { password: '[REDACTED]' } }] }), /REDACTED/);
  assert.throws(() => snapshotJson({ reply: `Bearer ${'a'.repeat(40)}` }), /SNAPSHOT_SECRET_REJECTED/);
  assert.match(snapshotJson({ reply: 'A redacted review summary.' }), /summary/);
});
test('a hydrated trace remains counted when annotation delivery fails then retries', async (t) => {
  const { store, owner, item } = await setup(t); await store.enqueue(owner, item);
  let now = Date.now() + 20, present = false, deliveryAttempts = 0;
  const worker = new OutboxWorker({ store, now: () => now, transport: { async traceExists() { return present; }, async hydrate() { present = true; return true; }, async deliver() { deliveryAttempts++; return deliveryAttempts > 1; } } });
  assert.equal((await worker.pollOwner(owner)).delivered, false);
  const first = (await store.outbox(owner))[0]; assert.equal(first.hydrated, true); assert.equal(first.status, 'queued');
  now = first.nextAttempt + 1;
  assert.equal((await worker.pollOwner(owner)).delivered, true);
  assert.equal((await store.outbox(owner))[0].hydrated, true);
});
test('service identity persists across a restart and missing transport stays unconfigured', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'eval-trace-services-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const first = createServices({ dataDir: dir }), id = first.instanceId;
  assert.equal((await first.ready()).mode, 'sqlite'); assert.deepEqual(await first.sweep([]), { configured: false, code: 'TELEMETRY_NOT_CONFIGURED' });
  await first.close(); const second = createServices({ dataDir: dir }); assert.equal(second.instanceId, id); await second.close();
});

test('legacy platform rows and queued outbox items migrate into the shared database', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'eval-trace-platform-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacyPath = path.join(dir, 'platform.sqlite'), old = new DatabaseSync(legacyPath);
  old.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE sessions(owner TEXT,id TEXT,data TEXT,PRIMARY KEY(owner,id));
    CREATE TABLE tasks(owner TEXT,id TEXT,thread TEXT,data TEXT,PRIMARY KEY(owner,id),FOREIGN KEY(owner,thread) REFERENCES sessions(owner,id));
    CREATE TABLE turns(owner TEXT,id TEXT,task TEXT,trace TEXT,data TEXT,PRIMARY KEY(owner,id),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
    CREATE TABLE usage(owner TEXT,id TEXT,task TEXT,data TEXT,PRIMARY KEY(owner,id),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
    CREATE TABLE events(owner TEXT,task TEXT,key TEXT,data TEXT,PRIMARY KEY(owner,task,key),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
    CREATE TABLE workspace_facts(owner TEXT,path TEXT,data TEXT,PRIMARY KEY(owner,path));
    CREATE TABLE outbox(owner TEXT,id TEXT,thread TEXT,step INTEGER,queue TEXT,task TEXT,trace TEXT,status TEXT,next INTEGER,lease INTEGER,data TEXT,PRIMARY KEY(owner,id));`);
  const session = { id: 'thread' }, task = { taskId: 'task', threadId: 'thread' }, turn = { id: 'turn', taskId: 'task', traceId: 'a'.repeat(32) };
  const queued = { ownerId: 'alice', id: 'queued', threadId: 'thread', taskId: 'task', traceId: turn.traceId, stepIndex: 0, queueId: 'review', status: 'queued' };
  old.prepare('INSERT INTO sessions VALUES(?,?,?)').run('alice', 'thread', JSON.stringify(session));
  old.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run('alice', 'task', 'thread', JSON.stringify(task));
  old.prepare('INSERT INTO turns VALUES(?,?,?,?,?)').run('alice', 'turn', 'task', turn.traceId, JSON.stringify(turn));
  old.prepare('INSERT INTO usage VALUES(?,?,?,?)').run('alice', 'usage', 'task', JSON.stringify({ cost: 1, currency: 'CNY' }));
  old.prepare('INSERT INTO events VALUES(?,?,?,?)').run('alice', 'task', 'rating:0', JSON.stringify({ taskId: 'task', type: 'rating_down' }));
  old.prepare('INSERT INTO workspace_facts VALUES(?,?,?)').run('alice', 'outputs/a.md', JSON.stringify({ path: 'outputs/a.md', size: 1, sha256: 'a'.repeat(64) }));
  old.prepare('INSERT INTO outbox VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('alice', 'queued', 'thread', 0, 'review', 'task', turn.traceId, 'queued', Date.now(), null, JSON.stringify(queued));
  old.close();
  const store = new SqliteStore({ dataDir: dir, instanceId: randomUUID() });
  t.after(() => store.close());
  assert.equal(existsSync(legacyPath), false);
  assert.equal(store.rows('SELECT data FROM platform_sessions').length, 1);
  assert.equal(store.rows('SELECT data FROM platform_tasks').length, 1);
  assert.equal(store.rows('SELECT data FROM platform_turns').length, 1);
  assert.equal(store.rows('SELECT data FROM platform_usage').length, 1);
  assert.equal(store.rows('SELECT data FROM platform_events').length, 1);
  assert.equal(store.rows('SELECT data FROM workspace_facts').length, 1);
  assert.equal((await store.outbox('alice'))[0].id, 'queued');
});

test('optional transport drains the SQLite outbox through createServices', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'eval-trace-delivery-'));
  const delivered = [];
  const services = createServices({ dataDir: dir, transport: {
    async traceExists() { return true; },
    async deliver(item) { delivered.push(item.idempotencyKey); return true; },
  } });
  t.after(async () => { await services.close(); await rm(dir, { recursive: true, force: true }); });
  await services.recordSession('alice', { id: 'thread' });
  await services.recordTask('alice', { taskId: 'task', threadId: 'thread', agentHash: sha256('stable'), variant: 'stable' });
  await services.recordTurn('alice', { id: 'turn', taskId: 'task', traceId: 'a'.repeat(32), snapshot: { reply: 'safe' } });
  await services.enqueueBadcase('alice', { threadId: 'thread', taskId: 'task', traceId: 'a'.repeat(32), stepIndex: 0, queueId: 'review', snapshot: { reply: 'safe' } });
  const [result] = await services.sweep(['alice']);
  assert.equal(result.delivered, true);
  assert.equal(delivered.length, 1);
  assert.equal((await services.store.outbox('alice'))[0].status, 'completed');
});
