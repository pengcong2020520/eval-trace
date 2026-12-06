import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail, identifier, number, sha256, snapshotJson } from './contracts.mjs';

/** Local durable facts and outbox, backed by node:sqlite. */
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
      CREATE TABLE IF NOT EXISTS workspace_facts(owner TEXT NOT NULL,path TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,path));
      CREATE TABLE IF NOT EXISTS outbox(owner TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,step INTEGER NOT NULL,queue TEXT NOT NULL,task TEXT NOT NULL,trace TEXT NOT NULL,status TEXT NOT NULL,next INTEGER NOT NULL,lease INTEGER,data TEXT NOT NULL,PRIMARY KEY(owner,id),UNIQUE(owner,thread,task,step,queue),FOREIGN KEY(owner,thread) REFERENCES sessions(owner,id),FOREIGN KEY(owner,task) REFERENCES tasks(owner,id),FOREIGN KEY(owner,trace) REFERENCES turns(owner,trace));`);
  }
  transaction(operation) { this.db.exec('BEGIN IMMEDIATE'); try { const result = operation(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } }
  rows(sql, ...params) { return this.db.prepare(sql).all(...params).map((row) => JSON.parse(row.data)); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  async recordSession(owner, session) { identifier(owner); identifier(session.id); this.run('INSERT INTO sessions VALUES(?,?,?) ON CONFLICT DO NOTHING', owner, session.id, JSON.stringify(session)); }
  async recordTask(owner, task) {
    identifier(owner); identifier(task.taskId); identifier(task.threadId);
    if (task.isShadow) fail('SHADOW_TASK_UNSUPPORTED', 400);
    const old = this.rows('SELECT data FROM tasks WHERE owner=? AND id=?', owner, task.taskId)[0];
    if (old && (old.threadId !== task.threadId || old.agentHash !== task.agentHash || old.variant !== task.variant)) fail('TASK_BINDING_IMMUTABLE');
    this.run('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data', owner, task.taskId, task.threadId, JSON.stringify({ ...task, ownerId: owner }));
  }
  async recordTurn(owner, turn) { snapshotJson(turn.snapshot); this.run('INSERT INTO turns VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', owner, turn.id, turn.taskId, turn.traceId, JSON.stringify(turn)); }
  async recordUsage(owner, usage) {
    number(usage.cost, { max: 999999 }); if (!['CNY', 'USD'].includes(usage.currency) || !['live', 'fixture'].includes(usage.source)) fail('INVALID_USAGE', 400);
    if (usage.source === 'live' && usage.priceKnown !== true) fail('PRICE_UNKNOWN', 400);
    if (usage.isShadow) fail('SHADOW_USAGE_UNSUPPORTED', 400);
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
  async budgetUsage(owner) {
    const rows = this.rows('SELECT data FROM usage WHERE owner=?', owner), byCurrency = {};
    for (const row of rows) byCurrency[row.currency] = (byCurrency[row.currency] || 0) + row.cost;
    return { requests: rows.length, byCurrency, mode: 'sqlite' };
  }
  async close() { this.db.close(); }
}
