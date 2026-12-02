import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SqliteStore } from './sqlite-store.mjs';
import { PostgresStore } from './postgres.mjs';
import { admin, fail } from './contracts.mjs';
import { RolloutRouter, createPolicy } from '../rollout/router.mjs';
import { OutboxWorker } from '../flywheel/outbox-worker.mjs';
import { RuntimeCapacity, ShadowRunner } from '../rollout/shadow.mjs';
import { GuardrailMonitor } from '../rollout/guardrails.mjs';

/** Platform hooks. The host application must feed its authenticated task/turn facts. */
export function createServices({ dataDir, instanceId = null, postgres = null, transport = null, shadowOwnerId = null, executeShadow = null, capacity = new RuntimeCapacity(), now = Date.now, broadcast }) {
  if (!instanceId) {
    if (postgres) fail('DATABASE_INSTANCE_REQUIRED', 400);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const identityPath = path.join(dataDir, 'platform-identity.json');
    try { writeFileSync(identityPath, JSON.stringify({ instanceId: randomUUID() }), { flag: 'wx', mode: 0o600 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    instanceId = JSON.parse(readFileSync(identityPath, 'utf8')).instanceId;
    if (!/^[a-f0-9-]{36}$/.test(instanceId || '')) fail('PLATFORM_IDENTITY_INVALID');
  }
  const store = postgres ? new PostgresStore({ ...postgres, instanceId }) : new SqliteStore({ dataDir, instanceId });
  const rollout = new RolloutRouter({ store, instanceId, now, broadcast });
  const worker = transport ? new OutboxWorker({ store, transport, now }) : null;
  const shadow = shadowOwnerId && executeShadow ? new ShadowRunner({ shadowOwnerId, capacity, execute: executeShadow, recordUsage: (owner, usage) => store.recordUsage(owner, usage) }) : null;
  const guardrails = new GuardrailMonitor({ router: rollout, store, now });
  return {
    store, rollout, worker, shadow, guardrails, capacity, instanceId, mode: postgres ? 'postgres-fenced' : 'sqlite-demo',
    async configureRollout(actor, input) { admin(actor); if (input.mode && input.mode !== 'off') fail('USE_SERVER_ADVANCE_GATE'); const existing = await store.loadPolicy(input.agentId); if (existing && existing.mode !== 'off') fail('ROLLOUT_ALREADY_ACTIVE'); const policy = await store.setPolicy(createPolicy({ ...input, mode: 'off', weight: 0 })); rollout.cache.delete(policy.agentId); return policy; },
    controlWrite: operation => store.withControlLease(operation),
    recordSession: (ownerId, session) => store.recordSession(ownerId, session),
    recordTask: (ownerId, task) => store.recordTask(ownerId, task),
    recordTurn: (ownerId, turn) => store.recordTurn(ownerId, turn),
    recordUsage: (ownerId, usage) => store.recordUsage(ownerId, usage),
    recordEvent: (ownerId, event) => store.recordEvent(ownerId, event),
    recordWorkspaceFact: (ownerId, fact) => store.recordWorkspaceFact(ownerId, fact),
    budgetUsage: (ownerId) => store.budgetUsage(ownerId),
    async ready() { return postgres ? store.verify() : { mode: 'sqlite-demo' }; },
    enqueueBadcase: (ownerId, item) => store.enqueue(ownerId, item),
    async outbox(actor, ownerId) { admin(actor); return store.outbox(ownerId); },
    async sweep(ownerIds) { if (!worker) return { configured: false, code: 'TELEMETRY_NOT_CONFIGURED' }; return Promise.all(ownerIds.map((owner) => worker.pollOwner(owner))); },
    async close() { await store.close?.(); },
  };
}
