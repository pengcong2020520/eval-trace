import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const leadKey = (platform, author) => 'lead-' + digest(`${platform}:${author}`).slice(0, 20);

/** 原始采集、游标、待办与轨迹分开留存；重复采集不产生第二条获客任务。 */
export class CampaignLedger {
  constructor(file, { runId, slots = 4 } = {}) {
    this.db = new DatabaseSync(file); this.runId = runId; this.slots = slots;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,kind TEXT,lead_id TEXT,at TEXT,parent TEXT,payload TEXT,previous_hash TEXT,hash TEXT);
      CREATE TABLE IF NOT EXISTS cursors(platform TEXT PRIMARY KEY,cursor TEXT);
      CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY,platform TEXT,cursor TEXT,body TEXT,sha256 TEXT);
      CREATE TABLE IF NOT EXISTS sources(platform TEXT,post_id TEXT,sha256 TEXT,lead_id TEXT,body TEXT,PRIMARY KEY(platform,post_id,sha256));
      CREATE TABLE IF NOT EXISTS leads(id TEXT PRIMARY KEY,platform TEXT,author_id TEXT,slot INTEGER,thread_id TEXT,terminal TEXT);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,lead_id TEXT REFERENCES leads(id),available_at TEXT,state TEXT,reason TEXT,claim TEXT);
      CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY,lead_id TEXT REFERENCES leads(id),body TEXT);`);
  }
  event(kind, leadId, at, payload, parent = null) {
    const previous = this.db.prepare('SELECT hash FROM events ORDER BY seq DESC LIMIT 1').get()?.hash || '0'.repeat(64);
    const text = JSON.stringify(payload), hash = digest({ kind, leadId, at, parent, payload, previous });
    const result = this.db.prepare('INSERT INTO events(kind,lead_id,at,parent,payload,previous_hash,hash) VALUES(?,?,?,?,?,?,?)').run(kind, leadId, at, parent, text, previous, hash);
    return `event-${result.lastInsertRowid}`;
  }
  ingest(platform, cursor, page, now) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO pages(platform,cursor,body,sha256) VALUES(?,?,?,?)').run(platform, cursor, JSON.stringify(page), digest(page));
      let added = 0;
      for (const post of page.items) {
        if (post.platform !== platform || !/^[A-Za-z0-9_-]+$/.test(post.id || '') || !/^[A-Za-z0-9_-]+$/.test(post.author?.id || '') ||
          typeof post.content !== 'string' || !Number.isFinite(Date.parse(post.created_at))) throw new Error('平台记录字段无效，游标未提交。');
        const id = leadKey(platform, post.author.id), hash = digest(post);
        const source = this.db.prepare('INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?)').run(platform, post.id, hash, id, JSON.stringify(post));
        if (!source.changes) continue;
        const slot = parseInt(digest(id).slice(0, 4), 16) % this.slots;
        added += this.db.prepare('INSERT OR IGNORE INTO leads(id,platform,author_id,slot) VALUES(?,?,?,?)').run(id, platform, post.author.id, slot).changes;
        this.enqueue(id, now, 'discovery', `intake:${id}`);
        this.event('source.collected', id, now, { platform, postId: post.id, sha256: hash });
      }
      this.db.prepare('INSERT INTO cursors VALUES(?,?) ON CONFLICT(platform) DO UPDATE SET cursor=excluded.cursor').run(platform, page.next_cursor ?? 'end');
      this.db.exec('COMMIT'); return added;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  enqueue(leadId, at, reason, id) {
    if (this.db.prepare('SELECT terminal FROM leads WHERE id=?').get(leadId)?.terminal) return;
    at = new Date(at).toISOString();
    this.db.prepare("INSERT OR IGNORE INTO jobs VALUES(?,?,?,'pending',?,NULL)").run(id, leadId, at, reason);
  }
  claim(slot, now) {
    now = new Date(now).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const job = this.db.prepare(`SELECT j.* FROM jobs j JOIN leads l ON l.id=j.lead_id WHERE j.state='pending' AND l.slot=? AND l.terminal IS NULL AND j.available_at<=? ORDER BY j.available_at,j.id LIMIT 1`).get(slot, now);
      if (job) { job.claim = digest(`${this.runId}:${job.id}`); this.db.prepare("UPDATE jobs SET state='running',claim=? WHERE id=? AND state='pending'").run(job.claim, job.id); }
      this.db.exec('COMMIT'); return job;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  finish(job, state = 'completed') {
    if (this.db.prepare("UPDATE jobs SET state=? WHERE id=? AND claim=? AND state='running'").run(state, job.id, job.claim).changes !== 1) throw new Error('任务凭证已失效。');
  }
  terminal(leadId, reason) {
    this.db.prepare('UPDATE leads SET terminal=? WHERE id=?').run(reason, leadId);
    this.db.prepare("UPDATE jobs SET state='cancelled' WHERE lead_id=? AND state='pending'").run(leadId);
  }
  setThread(leadId, id) { this.db.prepare('UPDATE leads SET thread_id=? WHERE id=?').run(id, leadId); }
  cursor(platform) { return this.db.prepare('SELECT cursor FROM cursors WHERE platform=?').get(platform)?.cursor || ''; }
  lead(id) { return this.db.prepare('SELECT * FROM leads WHERE id=?').get(id); }
  leads() { return this.db.prepare('SELECT * FROM leads ORDER BY id').all(); }
  sources(id) { return this.db.prepare('SELECT body FROM sources WHERE lead_id=? ORDER BY platform,post_id').all(id).map(row => JSON.parse(row.body)); }
  saveTurn(id, leadId, value) { this.db.prepare('INSERT INTO turns VALUES(?,?,?)').run(id, leadId, JSON.stringify(value)); }
  turns() { return this.db.prepare('SELECT body FROM turns ORDER BY rowid').all().map(row => JSON.parse(row.body)); }
  nextTime() { return this.db.prepare("SELECT min(available_at) AS at FROM jobs WHERE state='pending'").get().at; }
  jobs() { return this.db.prepare('SELECT * FROM jobs ORDER BY available_at,id').all(); }
  events() { return this.db.prepare('SELECT * FROM events ORDER BY seq').all().map(row => ({ ...row, id: `event-${row.seq}`, payload: JSON.parse(row.payload) })); }
  verifyChain() {
    let previous = '0'.repeat(64);
    for (const row of this.events()) {
      if (row.previous_hash !== previous || row.hash !== digest({ kind: row.kind, leadId: row.lead_id, at: row.at, parent: row.parent, payload: row.payload, previous })) return false;
      previous = row.hash;
    }
    return true;
  }
  close() { this.db.close(); }
}
