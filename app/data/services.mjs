import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SqliteStore } from './sqlite-store.mjs';
import { identifier, number, fail, admin } from './contracts.mjs';
import { OutboxWorker } from '../flywheel/outbox-worker.mjs';

/** Limits active owners while keeping each owner's tasks serial. */
export class RuntimeCapacity {
  constructor(limit = 4) { number(limit, { min: 1, max: 4, integer: true }); this.limit = limit; this.active = new Map(); this.primaryQueueDepth = 0; }
  reserve(ownerId) {
    identifier(ownerId);
    if (this.active.has(ownerId) || this.active.size >= this.limit) return null;
    const token = Symbol(ownerId); this.active.set(ownerId, token);
    return () => { if (this.active.get(ownerId) === token) this.active.delete(ownerId); };
  }
}

/** Durable local facts and optional outbox delivery. */
export function createServices({ dataDir, db = null, instanceId = null, transport = null, capacity = new RuntimeCapacity(), now = Date.now }) {
  if (!instanceId) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const identityPath = path.join(dataDir, 'platform-identity.json');
    try { writeFileSync(identityPath, JSON.stringify({ instanceId: randomUUID() }), { flag: 'wx', mode: 0o600 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    instanceId = JSON.parse(readFileSync(identityPath, 'utf8')).instanceId;
    if (!/^[a-f0-9-]{36}$/.test(instanceId || '')) fail('PLATFORM_IDENTITY_INVALID');
  }
  const store = new SqliteStore({ dataDir, db, instanceId });
  const worker = transport ? new OutboxWorker({ store, transport, now }) : null;
  return {
    store, worker, capacity, instanceId, mode: 'sqlite',
    recordSession: (ownerId, session) => store.recordSessionSync(ownerId, session),
    recordTask: (ownerId, task) => store.recordTaskSync(ownerId, task),
    recordTurn: (ownerId, turn) => store.recordTurnSync(ownerId, turn),
    recordUsage: (ownerId, usage) => store.recordUsageSync(ownerId, usage),
    recordEvent: (ownerId, event) => store.recordEventSync(ownerId, event),
    recordWorkspaceFact: (ownerId, fact) => store.recordWorkspaceFactSync(ownerId, fact),
    budgetUsage: (ownerId) => store.budgetUsage(ownerId),
    async ready() { return { mode: 'sqlite' }; },
    enqueueBadcase: (ownerId, item) => store.enqueueSync(ownerId, item),
    async outbox(actor, ownerId) { admin(actor); return store.outbox(ownerId); },
    async sweep(ownerIds) { if (!worker) return { configured: false, code: 'TELEMETRY_NOT_CONFIGURED' }; return Promise.all(ownerIds.map((owner) => worker.pollOwner(owner))); },
    async close() { await store.close(); },
  };
}
