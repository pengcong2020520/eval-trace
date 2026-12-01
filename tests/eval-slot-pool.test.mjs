import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotPool } from '../app/eval/slot-pool.mjs';

test('parallel tasks never lease the same fixed slot at once; exceptions release it', async () => {
  const pool = new SlotPool(), active = new Set(); let maximum = 0;
  await Promise.all(Array.from({ length: 12 }, (_, i) => pool.withLease(async (name) => {
    assert.equal(active.has(name), false); active.add(name); maximum = Math.max(maximum, active.size);
    await new Promise((r) => setTimeout(r, 3)); active.delete(name);
    if (i === 5) throw new Error('trial failed');
  }).catch((e) => assert.equal(e.message, 'trial failed'))));
  assert.equal(maximum, 4); assert.equal(pool.activeCount, 0); assert.equal(pool.queuedCount, 0); pool.close();
});
test('aborted queued lease does not leak capacity or acquire an active slot', async () => {
  const pool = new SlotPool(['eval_slot_01']); let release;
  const first = pool.withLease(() => new Promise((r) => { release = r; }));
  await new Promise((r) => setImmediate(r));
  const controller = new AbortController();
  const second = pool.withLease(() => assert.fail('aborted task must not start'), { signal: controller.signal });
  controller.abort(); await assert.rejects(second, { code: 'EVAL_CANCELLED' }); release(); await first;
  assert.equal(pool.activeCount, 0); await pool.withLease((name) => assert.equal(name, 'eval_slot_01')); pool.close();
  await assert.rejects(pool.withLease(() => {}), { code: 'EVAL_SLOT_POOL_CLOSED' });
});
