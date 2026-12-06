import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createControlPlane } from '../app/server/control-plane.mjs';

async function setup(t, services) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'direct-facts-'));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tasks(id TEXT); CREATE TABLE turns(id TEXT); CREATE TABLE cases(case_json TEXT)');
  const plane = createControlPlane({ dataDir, db, provider: {}, services });
  t.after(async () => { await plane.close(); db.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { db, plane };
}

test('large snapshots are compacted before direct SQLite fact writes without changing trace identity', async t => {
  let received;
  const { db, plane } = await setup(t, { recordTurn(_owner, payload) { received = payload; }, mode: 'sqlite', close() {} });
  const snapshot = { spans: Array.from({ length: 13 }, (_, i) => ({ traceId: 'a'.repeat(32), spanId: i.toString(16).padStart(16, '0'), attributes: Object.fromEntries(Array.from({ length: 10 }, (_, j) => ['field-' + j, 'content '.repeat(500)])) })) };
  plane.queue('owner', 'recordTurn', { id: 'turn', taskId: 'task', traceId: 'a'.repeat(32), snapshot });
  assert.equal(received.traceId, 'a'.repeat(32));
  assert.equal(received.snapshot.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(received.snapshot)) <= 12000);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='platform_journal'").get().n, 0);
});

test('direct fact failure propagates at the write boundary with no delivery queue', async t => {
  const { db, plane } = await setup(t, { recordSession(_owner, payload) { if (payload.id === 'bad') throw new Error('fact failed'); db.prepare('INSERT INTO tasks(id) VALUES(?)').run(payload.id); }, mode: 'sqlite', close() {} });
  plane.queue('owner', 'recordSession', { id: 'first' });
  assert.deepEqual(db.prepare('SELECT id FROM tasks').all().map(row => row.id), ['first']);
  assert.throws(() => plane.queue('owner', 'recordSession', { id: 'bad' }), /fact failed/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='platform_journal'").get().n, 0);
});
