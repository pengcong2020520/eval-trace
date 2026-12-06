import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail, identifier, number, sha256, snapshotJson } from './contracts.mjs';

/** The application and its local drivers share this connection and one file. */
export function openDatabase(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filename = path.join(dataDir, 'eval-trace.sqlite');
  const db = new DatabaseSync(filename);
  try {
    chmodSync(filename, 0o600);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
  } catch (error) { db.close(); throw error; }
  return db;
}

/** Copy an older sidecar store once, then retire its files after commit. */
export function migrateLegacyTables(db, dataDir, legacyName, tables) {
  const filename = path.join(dataDir, legacyName);
  if (!existsSync(filename)) return;
  const legacy = new DatabaseSync(filename, { readOnly: true });
  let begun = false;
  try {
    db.exec('BEGIN IMMEDIATE'); begun = true;
    for (const [source, destination, columns] of tables) {
      if (!legacy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(source)) throw new Error(`Legacy SQLite table missing: ${source}`);
      const names = columns.split(',');
      const insert = db.prepare(`INSERT INTO ${destination}(${columns}) VALUES(${names.map(() => '?').join(',')}) ON CONFLICT DO NOTHING`);
      for (const row of legacy.prepare(`SELECT ${columns} FROM ${source}`).iterate()) insert.run(...names.map(name => row[name]));
    }
    db.exec('COMMIT'); begun = false;
  } catch (error) { if (begun) db.exec('ROLLBACK'); throw error; }
  finally { legacy.close(); }
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(filename + suffix)) unlinkSync(filename + suffix);
}

/** Local durable platform facts and outbox, backed by node:sqlite. */
export class SqliteStore {
  constructor({ dataDir, instanceId, db = null }) {
    this.instanceId = instanceId;
    this.ownsDb = !db;
    this.db = db || openDatabase(dataDir);
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS platform_sessions(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id));
        CREATE TABLE IF NOT EXISTS platform_tasks(owner TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,thread) REFERENCES platform_sessions(owner,id));
        CREATE TABLE IF NOT EXISTS platform_turns(owner TEXT NOT NULL,id TEXT NOT NULL,task TEXT NOT NULL,trace TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),UNIQUE(owner,trace),FOREIGN KEY(owner,task) REFERENCES platform_tasks(owner,id));
        CREATE TABLE IF NOT EXISTS platform_usage(owner TEXT NOT NULL,id TEXT NOT NULL,task TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,task) REFERENCES platform_tasks(owner,id));
        CREATE TABLE IF NOT EXISTS platform_events(owner TEXT NOT NULL,task TEXT NOT NULL,key TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,task,key),FOREIGN KEY(owner,task) REFERENCES platform_tasks(owner,id));
        CREATE TABLE IF NOT EXISTS workspace_facts(owner TEXT NOT NULL,path TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,path));
        CREATE TABLE IF NOT EXISTS outbox(owner TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,step INTEGER NOT NULL,queue TEXT NOT NULL,task TEXT NOT NULL,trace TEXT NOT NULL,status TEXT NOT NULL,next INTEGER NOT NULL,lease INTEGER,data TEXT NOT NULL,PRIMARY KEY(owner,id),UNIQUE(owner,thread,task,step,queue),FOREIGN KEY(owner,thread) REFERENCES platform_sessions(owner,id),FOREIGN KEY(owner,task) REFERENCES platform_tasks(owner,id),FOREIGN KEY(owner,trace) REFERENCES platform_turns(owner,trace));
        CREATE TABLE IF NOT EXISTS known_l1_errors(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,step_index INTEGER NOT NULL,error_code TEXT NOT NULL,trace_id TEXT,created_ms INTEGER NOT NULL);`);
      migrateLegacyTables(this.db, dataDir, 'platform.sqlite', [
        ['sessions', 'platform_sessions', 'owner,id,data'],
        ['tasks', 'platform_tasks', 'owner,id,thread,data'],
        ['turns', 'platform_turns', 'owner,id,task,trace,data'],
        ['usage', 'platform_usage', 'owner,id,task,data'],
        ['events', 'platform_events', 'owner,task,key,data'],
        ['workspace_facts', 'workspace_facts', 'owner,path,data'],
        ['outbox', 'outbox', 'owner,id,thread,step,queue,task,trace,status,next,lease,data'],
      ]);
    } catch (error) { if (this.ownsDb) this.db.close(); throw error; }
  }
  useConnection(db) {
    if (this.db === db) return;
    if (!this.ownsDb) throw new Error('SQLite store already shares a connection');
    this.db.close(); this.db = db; this.ownsDb = false;
  }
  transaction(operation) { this.db.exec('SAVEPOINT platform_store'); try { const result = operation(); this.db.exec('RELEASE platform_store'); return result; } catch (error) { this.db.exec('ROLLBACK TO platform_store; RELEASE platform_store'); throw error; } }
  rows(sql, ...params) { return this.db.prepare(sql).all(...params).map((row) => JSON.parse(row.data)); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  recordSessionSync(owner, session) { identifier(owner); identifier(session.id); this.run('INSERT INTO platform_sessions VALUES(?,?,?) ON CONFLICT DO NOTHING', owner, session.id, JSON.stringify(session)); }
  async recordSession(owner, session) { return this.recordSessionSync(owner, session); }
  recordTaskSync(owner, task) {
    identifier(owner); identifier(task.taskId); identifier(task.threadId);
    if (task.isShadow) fail('SHADOW_TASK_UNSUPPORTED', 400);
    const old = this.rows('SELECT data FROM platform_tasks WHERE owner=? AND id=?', owner, task.taskId)[0];
    if (old && (old.threadId !== task.threadId || old.agentHash !== task.agentHash || old.variant !== task.variant)) fail('TASK_BINDING_IMMUTABLE');
    this.run('INSERT INTO platform_tasks VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data', owner, task.taskId, task.threadId, JSON.stringify({ ...task, ownerId: owner }));
  }
  async recordTask(owner, task) { return this.recordTaskSync(owner, task); }
  recordTurnSync(owner, turn) { snapshotJson(turn.snapshot); this.run('INSERT INTO platform_turns VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', owner, turn.id, turn.taskId, turn.traceId, JSON.stringify(turn)); }
  async recordTurn(owner, turn) { return this.recordTurnSync(owner, turn); }
  recordUsageSync(owner, usage) {
    number(usage.cost, { max: 999999 }); if (!['CNY', 'USD'].includes(usage.currency) || !['live', 'fixture', 'external-agent'].includes(usage.source)) fail('INVALID_USAGE', 400);
    if (usage.source === 'live' && usage.priceKnown !== true) fail('PRICE_UNKNOWN', 400);
    if (usage.isShadow) fail('SHADOW_USAGE_UNSUPPORTED', 400);
    this.run('INSERT INTO platform_usage VALUES(?,?,?,?) ON CONFLICT DO NOTHING', owner, usage.id || randomUUID(), usage.taskId, JSON.stringify(usage));
  }
  async recordUsage(owner, usage) { return this.recordUsageSync(owner, usage); }
  recordEventSync(owner, event) {
    if (!['rating_up', 'rating_down', 'artifact_adopted', 'confirm', 'revise', 'cancel'].includes(event.type)) fail('INVALID_EVENT', 400);
    if (event.editDistance !== undefined) number(event.editDistance, { max: 1 });
    this.run('INSERT INTO platform_events VALUES(?,?,?,?) ON CONFLICT(owner,task,key) DO UPDATE SET data=excluded.data', owner, event.taskId, event.key, JSON.stringify({ createdAt: new Date().toISOString(), ...event }));
  }
  async recordEvent(owner, event) { return this.recordEventSync(owner, event); }
  recordWorkspaceFactSync(owner, fact) {
    identifier(owner); number(fact.size, { integer: true });
    if (!/^(inputs|drafts|outputs)\//.test(fact.path || '') || fact.path.includes('\\') || fact.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') || !/^[a-f0-9]{64}$/.test(fact.sha256 || '')) fail('WORKSPACE_FACT_INVALID', 400);
    this.run('INSERT INTO workspace_facts VALUES(?,?,?) ON CONFLICT DO NOTHING', owner, fact.path, JSON.stringify(fact));
  }
  async recordWorkspaceFact(owner, fact) { return this.recordWorkspaceFactSync(owner, fact); }
  recordKnownL1ErrorSync(owner, { taskId, sessionId, stepIndex, errorCode, traceId = null, now = Date.now() }) {
    identifier(owner); identifier(taskId); identifier(sessionId); number(stepIndex, { integer: true });
    if (typeof errorCode !== 'string' || !/^[A-Z][A-Z0-9_]{1,80}$/.test(errorCode)) fail('INVALID_ERROR_CODE', 400);
    this.run('INSERT INTO known_l1_errors(id,owner_id,task_id,session_id,step_index,error_code,trace_id,created_ms) VALUES(?,?,?,?,?,?,?,?)', randomUUID(), owner, taskId, sessionId, stepIndex, errorCode, traceId, now);
  }
  knownL1ErrorsSummary() {
    const rows = this.db.prepare('SELECT error_code, COUNT(*) AS count FROM known_l1_errors GROUP BY error_code ORDER BY error_code').all();
    const byCode = {}; let total = 0;
    for (const row of rows) { byCode[row.error_code] = row.count; total += row.count; }
    return { total, byCode };
  }
  enqueueSync(owner, item) {
    snapshotJson(item.snapshot); number(item.stepIndex, { integer: true });
    return this.transaction(() => {
      const task = this.rows('SELECT data FROM platform_tasks WHERE owner=? AND id=?', owner, item.taskId)[0];
      if (task?.threadId !== item.threadId) fail('OUTBOX_TASK_THREAD_MISMATCH', 400);
      const record = { ...item, ownerId: owner, id: randomUUID(), idempotencyKey: sha256(JSON.stringify([this.instanceId, owner, item.threadId, item.taskId, item.stepIndex, item.queueId])), status: 'queued', attempts: 0, nextAttempt: Date.now(), hydrated: false };
      const inserted = this.run('INSERT INTO outbox VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,thread,task,step,queue) DO NOTHING', owner, record.id, item.threadId, item.stepIndex, item.queueId, item.taskId, item.traceId, record.status, record.nextAttempt, null, JSON.stringify(record));
      return inserted.changes ? record : null;
    });
  }
  async enqueue(owner, item) { return this.enqueueSync(owner, item); }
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
    const rows = this.rows('SELECT data FROM platform_usage WHERE owner=?', owner), byCurrency = {};
    for (const row of rows) byCurrency[row.currency] = (byCurrency[row.currency] || 0) + row.cost;
    return { requests: rows.length, byCurrency, mode: 'sqlite' };
  }
  async close() { if (this.ownsDb) this.db.close(); }
}
