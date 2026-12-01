import { fail } from './validation.mjs';

/** Process-local exclusive leases. Cross-process runs require a server-side lease. */
export class SlotPool {
  #available; #waiters = []; #leased = new Set(); #closed = false;
  constructor(names = ['eval_slot_01', 'eval_slot_02', 'eval_slot_03', 'eval_slot_04']) {
    if (!Array.isArray(names) || !names.length || names.length > 4 || new Set(names).size !== names.length || names.some((n) => !/^eval_slot_0[1-4]$/.test(n))) fail('EVAL_SLOT_CONFIG_INVALID');
    this.#available = [...names];
  }
  get activeCount() { return this.#leased.size; }
  get queuedCount() { return this.#waiters.length; }
  async withLease(fn, { signal } = {}) {
    if (typeof fn !== 'function') fail('EVAL_LEASE_CALLBACK_REQUIRED');
    if (this.#closed || signal?.aborted) fail(this.#closed ? 'EVAL_SLOT_POOL_CLOSED' : 'EVAL_CANCELLED');
    const name = await new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal };
      waiter.abort = () => { const i = this.#waiters.indexOf(waiter); if (i >= 0) this.#waiters.splice(i, 1); reject(Object.assign(new Error('EVAL_CANCELLED'), { code: 'EVAL_CANCELLED' })); };
      signal?.addEventListener('abort', waiter.abort, { once: true });
      this.#waiters.push(waiter); this.#drain();
    });
    try { if (signal?.aborted) fail('EVAL_CANCELLED'); return await fn(name); }
    finally { this.#leased.delete(name); this.#available.push(name); this.#drain(); }
  }
  #drain() {
    while (!this.#closed && this.#available.length && this.#waiters.length) {
      const w = this.#waiters.shift(); w.signal?.removeEventListener('abort', w.abort);
      if (w.signal?.aborted) { w.abort(); continue; }
      const name = this.#available.shift(); this.#leased.add(name); w.resolve(name);
    }
  }
  close() {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) { w.signal?.removeEventListener('abort', w.abort); w.reject(Object.assign(new Error('EVAL_SLOT_POOL_CLOSED'), { code: 'EVAL_SLOT_POOL_CLOSED' })); }
  }
}
