import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail, identifier, number, sha256, snapshotJson, validatePolicy } from './contracts.mjs';

/** Local durable adapter. It has no PostgreSQL role, shard or OS-uid enforcement. */
export class SqliteStore {
  constructor({ dataDir, instanceId }) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.instanceId = instanceId;
    this.db = new DatabaseSync(path.join(dataDir, 'platform.sqlite'));
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS sessions(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id));
      CREATE TABLE IF NOT EXISTS tasks(owner TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,thread) REFERENCES sessions(owner,id));
      CREATE TABLE IF NOT EXISTS turns(owner TEXT NOT NULL,id TEXT NOT NULL,task TEXT NOT NULL,trace TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),UNIQUE(owner,trace),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
      CREATE TABLE IF NOT EXISTS usage(owner TEXT NOT NULL,id TEXT NOT NULL,task TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
      CREATE TABLE IF NOT EXISTS events(owner TEXT NOT NULL,task TEXT NOT NULL,key TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,task,key),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id));
      CREATE TABLE IF NOT EXISTS policies(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_facts(owner TEXT NOT NULL,path TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,path));
      CREATE TABLE IF NOT EXISTS outbox(owner TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,step INTEGER NOT NULL,queue TEXT NOT NULL,task TEXT NOT NULL,trace TEXT NOT NULL,status TEXT NOT NULL,next INTEGER NOT NULL,lease INTEGER,data TEXT NOT NULL,PRIMARY KEY(owner,id),UNIQUE(owner,thread,task,step,queue),FOREIGN KEY(owner,thread) REFERENCES sessions(owner,id),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id),FOREIGN KEY(owner,trace) REFERENCES turns(owner,trace));`);
  }
  transaction(operation) { this.db.exec('BEGIN IMMEDIATE'); try { const result = operation(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } }
  rows(sql, ...params) { return this.db.prepare(sql).all(...params).map((row) => JSON.parse(row.data)); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  async recordSession(owner, session) { identifier(owner); identifier(session.id); this.run('INSERT INTO sessions VALUES(?,?,?) ON CONFLICT DO NOTHING', owner, session.id, JSON.stringify(session)); }
  async recordTask(owner, task) {
    identifier(owner); identifier(task.taskId); identifier(task.threadId);
    const old = this.rows('SELECT data FROM tasks WHERE owner=? AND id=?', owner, task.taskId)[0];
    if (old && (old.threadId !== task.threadId || old.agentHash !== task.agentHash || old.experimentId !== task.experimentId || old.variant !== task.variant)) fail('TASK_BINDING_IMMUTABLE');
    this.run('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data', owner, task.taskId, task.threadId, JSON.stringify({ ...task, ownerId: owner }));
  }
  async recordTurn(owner, turn) { snapshotJson(turn.snapshot); this.run('INSERT INTO turns VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', owner, turn.id, turn.taskId, turn.traceId, JSON.stringify(turn)); }
  async recordUsage(owner, usage) {
    number(usage.cost, { max: 999999 }); if (!['CNY', 'USD'].includes(usage.currency) || !['live', 'fixture'].includes(usage.source)) fail('INVALID_USAGE', 400);
    if (usage.source === 'live' && usage.priceKnown !== true) fail('PRICE_UNKNOWN', 400);
    const task = this.rows('SELECT data FROM tasks WHERE owner=? AND id=?', owner, usage.taskId)[0]; if (task && !!task.isShadow !== !!usage.isShadow) fail('USAGE_SHADOW_BINDING_MISMATCH');
    this.run('INSERT INTO usage VALUES(?,?,?,?) ON CONFLICT DO NOTHING', owner, usage.id || randomUUID(), usage.taskId, JSON.stringify(usage));
  }
  async recordEvent(owner, event) {
    if (!['rating_up', 'rating_down', 'artifact_adopted', 'confirm', 'revise', 'cancel'].includes(event.type)) fail('INVALID_EVENT', 400);
    if (event.editDistance !== undefined) number(event.editDistance, { max: 1 });
    this.run('INSERT INTO events VALUES(?,?,?,?) ON CONFLICT(owner,task,key) DO UPDATE SET data=excluded.data', owner, event.taskId, event.key, JSON.stringify({ createdAt: new Date().toISOString(), ...event }));
  }
  async recordWorkspaceFact(owner, fact) {
    identifier(owner); number(fact.size, { integer: true });
    if (!/^(inputs|drafts|outputs)\//.test(fact.path || '') || fact.path.includes('\\') || fact.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') || !/^[a-f0-9]{64}$/.test(fact.sha256 || '')) fail('WORKSPACE_FACT_INVALID', 400);
    this.run('INSERT INTO workspace_facts VALUES(?,?,?) ON CONFLICT DO NOTHING', owner, fact.path, JSON.stringify(fact));
  }
  async enqueue(owner, item) {
    snapshotJson(item.snapshot); number(item.stepIndex, { integer: true });
    return this.transaction(() => {
      const task = this.rows('SELECT data FROM tasks WHERE owner=? AND id=?', owner, item.taskId)[0];
      if (task?.threadId !== item.threadId) fail('OUTBOX_TASK_THREAD_MISMATCH', 400);
      const record = { ...item, ownerId: owner, id: randomUUID(), idempotencyKey: sha256(JSON.stringify([this.instanceId, owner, item.threadId, item.taskId, item.stepIndex, item.queueId])), status: 'queued', attempts: 0, nextAttempt: Date.now(), hydrated: false };
      const inserted = this.run('INSERT INTO outbox VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,thread,task,step,queue) DO NOTHING', owner, record.id, item.threadId, item.stepIndex, item.queueId, item.taskId, item.traceId, record.status, record.nextAttempt, null, JSON.stringify(record));
      return inserted.changes ? record : null;
    });
  }
  async claim(owner, { now = Date.now(), leaseMs = 30000 } = {}) {
    number(leaseMs, { min: 100, max: 300000, integer: true });
    return this.transaction(() => {
      const item = this.rows("SELECT data FROM outbox WHERE owner=? AND next<=? AND (status='queued' OR (status='running' AND lease<=?)) ORDER BY rowid LIMIT 1", owner, now, now)[0];
      if (!item) return null;
      Object.assign(item, { claimToken: randomUUID(), leaseUntil: now + leaseMs, status: 'running', attempts: item.attempts + 1 });
      this.updateOutbox(item); return item;
    });
  }
  updateOutbox(item) { this.run('UPDATE outbox SET status=?,next=?,lease=?,data=? WHERE owner=? AND id=?', item.status, item.nextAttempt, item.leaseUntil || null, JSON.stringify(item), item.ownerId, item.id); }
  currentClaim(owner, item) {
    const current = this.rows('SELECT data FROM outbox WHERE owner=? AND id=?', owner, item.id)[0];
    if (!current || current.claimToken !== item.claimToken || current.status !== 'running') fail('OUTBOX_LEASE_LOST');
    return current;
  }
  async ack(owner, item, { hydrated = false, now = Date.now() } = {}) {
    return this.transaction(() => { const current = this.currentClaim(owner, item); if (current.leaseUntil <= now) fail('OUTBOX_LEASE_LOST'); Object.assign(current, { status: 'completed', hydrated: current.hydrated || hydrated, completedAt: now, claimToken: null, leaseUntil: null }); this.updateOutbox(current); return true; });
  }
  async retry(owner, item, { code, permanent = false, hydrated = false, now = Date.now() }) {
    return this.transaction(() => { const current = this.currentClaim(owner, item), terminal = permanent || current.attempts >= 10;
      if (current.leaseUntil <= now) fail('OUTBOX_LEASE_LOST');
      Object.assign(current, { status: terminal ? 'dead' : 'queued', hydrated: current.hydrated || hydrated, lastCode: /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'DELIVERY_FAILED', nextAttempt: now + Math.min(60000, 1000 * 2 ** Math.min(current.attempts, 6)), claimToken: null, leaseUntil: null }); this.updateOutbox(current); return { terminal }; });
  }
  async outbox(owner) { return this.rows('SELECT data FROM outbox WHERE owner=? ORDER BY rowid', owner); }
  async setPolicy(policy) {
    validatePolicy(policy);
    return this.transaction(() => { const previous = this.rows('SELECT data FROM policies WHERE id=?', policy.agentId)[0]; if (previous && previous.rollbackEpoch !== policy.rollbackEpoch) fail('ROLLOUT_EPOCH_CONFLICT');
      const next = { ...policy, revision: previous ? previous.revision + 1 : policy.revision }; this.run('INSERT INTO policies VALUES(?,?) ON CONFLICT DO UPDATE SET data=excluded.data', policy.agentId, JSON.stringify(next)); return next; });
  }
  async loadPolicy(agent) { return this.rows('SELECT data FROM policies WHERE id=?', agent)[0] || null; }
  async rollback(operation) {
    return this.transaction(() => { const policy = this.rows('SELECT data FROM policies WHERE id=?', operation.agentId)[0]; if (!policy) fail('ROLLOUT_POLICY_MISSING');
      if (this.rows('SELECT data FROM operations WHERE id=?', operation.id).length) return policy;
      policy.mode = 'off'; policy.weight = 0; policy.rollbackEpoch++; policy.revision++; policy.blockedHashes = [...new Set([...policy.blockedHashes, policy.canaryHash])];
      this.run('UPDATE policies SET data=? WHERE id=?', JSON.stringify(policy), operation.agentId); this.run('INSERT INTO operations VALUES(?,?)', operation.id, JSON.stringify(operation)); return policy; });
  }
  cohortIn(policy) {
    return this.rows('SELECT data FROM tasks').filter((task) => task.experimentId === policy.experimentId && Date.parse(task.createdAt) >= Date.parse(policy.windowStart) && Date.parse(task.createdAt) < Date.parse(policy.windowEnd || new Date().toISOString())).map((task) => {
      const usage = this.rows('SELECT data FROM usage WHERE owner=? AND task=?', task.ownerId, task.taskId).filter((row) => !!row.isShadow === !!task.isShadow);
      const events = this.rows('SELECT data FROM events WHERE owner=? AND task=?', task.ownerId, task.taskId).filter((row) => Date.parse(row.createdAt) < Date.parse(policy.windowEnd || new Date().toISOString()));
      const adoption = events.filter((row) => row.type === 'artifact_adopted').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      const currency = new Set(usage.map((row) => row.currency)), source = new Set(usage.map((row) => row.source));
      return { ...task, cost: usage.length ? usage.reduce((sum, row) => sum + row.cost, 0) : null, priceKnown: task.accountingComplete===true && usage.length > 0 && usage.every((row) => row.priceKnown === true), currency: currency.size === 1 ? [...currency][0] : null, costSource: source.size === 1 ? [...source][0] : null, adopted: !!adoption, adoptedAt: adoption?.createdAt, ratingUp: events.some((row) => row.type === 'rating_up'), editDistance: adoption?.editDistance ?? null };
    });
  }
  async cohort(agent) { const policy = await this.loadPolicy(agent); if (!policy) fail('ROLLOUT_POLICY_MISSING'); return this.cohortIn(policy); }
  async promoteAtomic(agent, decide) {
    return this.transaction(() => { const policy = this.rows('SELECT data FROM policies WHERE id=?', agent)[0]; if (!policy) fail('ROLLOUT_POLICY_MISSING');
      const result = decide(policy, this.cohortIn(policy));
      const next = { ...policy, mode: 'full', weight: 100, revision: policy.revision + 1 };
      this.run('UPDATE policies SET data=? WHERE id=?', JSON.stringify(next), agent);
      this.run('INSERT INTO operations VALUES(?,?)', randomUUID(), JSON.stringify({ actorId: result.actorId, reportDigest: result.report.digest, type: 'promote' }));
      return { policy: next, report: result.report }; });
  }
  async audit() { return this.rows('SELECT data FROM operations'); }
  async budgetUsage(owner) {
    const rows = this.rows('SELECT data FROM usage WHERE owner=?', owner).filter((row) => !row.isShadow), byCurrency = {};
    for (const row of rows) byCurrency[row.currency] = (byCurrency[row.currency] || 0) + row.cost;
    return { requests: rows.length, byCurrency, mode: 'sqlite-demo' };
  }
  async changePolicyAtomic(agent, update) {
    return this.transaction(() => { const policy = this.rows('SELECT data FROM policies WHERE id=?', agent)[0]; if (!policy) fail('ROLLOUT_POLICY_MISSING');
      const next = validatePolicy(update(policy, this.cohortIn(policy))); if (next.rollbackEpoch !== policy.rollbackEpoch) fail('ROLLOUT_EPOCH_CONFLICT');
      next.revision = policy.revision + 1; this.run('UPDATE policies SET data=? WHERE id=?', JSON.stringify(next), agent); return next; });
  }
  async withControlLease(operation) { return operation(); }
  async close() { this.db.close(); }
}
