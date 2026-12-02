import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { admin, identifier, sha256 } from '../data/contracts.mjs';
import { DEMO_ATTACHMENTS } from '../eval/scenario.mjs';

const source = 'project-demo-fixture';
const seeds = [
  { id: 'demo-import-review', title: 'Demo: knowledgebase import review', content: '# Demo import review\n\nSource: project demo fixture. This is not external production evidence.\n\n' + DEMO_ATTACHMENTS[0].content },
  { id: 'demo-spec-writing-guide', title: 'Demo: specification writing guide', content: '# Demo specification guide\n\nSource: project demo fixture. This is not external production evidence.\n\n' + readFileSync(new URL('../eval/fixtures/spec-writer.md', import.meta.url), 'utf8') },
];
function fail(code, status = 409, details = {}) { throw Object.assign(new Error(code), { code, status, ...details }); }
function documentId(id) { if (typeof id !== 'string' || id.length > 80 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) fail('KB_DOCUMENT_ID_INVALID', 400); return id; }
function contentValue(content) {
  if (typeof content !== 'string' || !content.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(content) || Buffer.from(content, 'utf8').toString('utf8') !== content) fail('KB_CONTENT_INVALID', 400);
  if (Buffer.byteLength(content, 'utf8') > 65536) fail('KB_CONTENT_TOO_LARGE', 413);
  if (/\b(?:oc_sk_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|rtk_[A-Za-z0-9_-]{12,}|gh[op]_[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/i.test(content)) fail('KB_CONTENT_SECRET_REJECTED', 400);
  return content;
}
function expectedHash(value) { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('KB_EXPECTED_SHA_INVALID', 400); return value; }
function proposalHash(id, expectedSha256, baseRevision, contentSha256) { return sha256(JSON.stringify(['kb-revision/v1', id, expectedSha256, baseRevision, contentSha256])); }
function regularFile(filename) {
  try { if (!lstatSync(filename).isFile()) fail('KB_DATABASE_PATH_INVALID', 400); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** Shared server-side data. actor must come from authenticated server context. The model
 * can propose text; it has no write capability. Only the human-confirmation handler calls
 * applyRevision. SQLite protects consistency, not OS identities or remote database roles. */
export function createKnowledgebase({ dataDir }) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) fail('KB_DATA_DIR_REQUIRED', 400);
  const directory = path.resolve(dataDir);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) fail('KB_DATABASE_PATH_INVALID', 400);
  const filename = path.join(directory, 'knowledgebase.sqlite');
  for (const suffix of ['', '-wal', '-shm']) regularFile(filename + suffix);
  try { writeFileSync(filename, '', { flag: 'wx', mode: 0o600 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  chmodSync(filename, 0o600);
  const db = new DatabaseSync(filename);
  let closed = false;
  const active = () => { if (closed) fail('KB_CLOSED'); };
  const transaction = operation => {
    active(); db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (![0, 1].includes(version)) fail('KB_SCHEMA_VERSION_UNSUPPORTED');
    db.exec(`
      CREATE TABLE IF NOT EXISTS kb_documents(
        id TEXT PRIMARY KEY,title TEXT NOT NULL,head_revision INTEGER NOT NULL CHECK(head_revision>=1),head_sha256 TEXT NOT NULL CHECK(length(head_sha256)=64),seed_source TEXT NOT NULL,
        FOREIGN KEY(id,head_revision) REFERENCES kb_revisions(document_id,revision) DEFERRABLE INITIALLY DEFERRED);
      CREATE TABLE IF NOT EXISTS kb_revisions(
        document_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),content TEXT NOT NULL,sha256 TEXT NOT NULL CHECK(length(sha256)=64),parent_sha256 TEXT,actor_id TEXT NOT NULL,source TEXT NOT NULL,created_ms INTEGER NOT NULL,
        PRIMARY KEY(document_id,revision),FOREIGN KEY(document_id) REFERENCES kb_documents(id));
      CREATE TABLE IF NOT EXISTS kb_audit(
        id TEXT PRIMARY KEY,document_id TEXT NOT NULL,revision INTEGER NOT NULL,action TEXT NOT NULL,actor_id TEXT NOT NULL,previous_sha256 TEXT,new_sha256 TEXT NOT NULL,proposal_hash TEXT,created_ms INTEGER NOT NULL,
        FOREIGN KEY(document_id,revision) REFERENCES kb_revisions(document_id,revision));
      CREATE TRIGGER IF NOT EXISTS kb_revisions_no_update BEFORE UPDATE ON kb_revisions BEGIN SELECT RAISE(ABORT,'KB_REVISION_IMMUTABLE'); END;
      CREATE TRIGGER IF NOT EXISTS kb_revisions_no_delete BEFORE DELETE ON kb_revisions BEGIN SELECT RAISE(ABORT,'KB_REVISION_IMMUTABLE'); END;
      CREATE TRIGGER IF NOT EXISTS kb_audit_no_update BEFORE UPDATE ON kb_audit BEGIN SELECT RAISE(ABORT,'KB_AUDIT_IMMUTABLE'); END;
      CREATE TRIGGER IF NOT EXISTS kb_audit_no_delete BEFORE DELETE ON kb_audit BEGIN SELECT RAISE(ABORT,'KB_AUDIT_IMMUTABLE'); END;
      PRAGMA user_version=1;`);
    transaction(() => {
      for (const seed of seeds) {
        if (db.prepare('SELECT 1 FROM kb_documents WHERE id=?').get(seed.id)) continue;
        const hash = sha256(seed.content), now = Date.now();
        db.prepare('INSERT INTO kb_documents VALUES(?,?,1,?,?)').run(seed.id, seed.title, hash, source);
        db.prepare('INSERT INTO kb_revisions VALUES(?,1,?,?,NULL,?,?,?)').run(seed.id, seed.content, hash, 'project-fixture', source, now);
        db.prepare('INSERT INTO kb_audit VALUES(?,?,1,?,?,NULL,?,NULL,?)').run(randomUUID(), seed.id, 'seed_fixture', 'project-fixture', hash, now);
      }
    });
  } catch (error) { db.close(); throw error; }
  const select = `SELECT d.id,d.title,d.seed_source,r.revision,r.content,r.sha256,r.source,r.created_ms,d.head_sha256
    FROM kb_documents d JOIN kb_revisions r ON r.document_id=d.id AND r.revision=d.head_revision`;
  function document(row) {
    if (!row) fail('KB_DOCUMENT_NOT_FOUND', 404);
    if (row.sha256 !== row.head_sha256 || sha256(row.content) !== row.sha256) fail('KB_DOCUMENT_INTEGRITY_FAILED', 500);
    return { id: row.id, title: row.title, content: row.content, sha256: row.sha256, revision: row.revision, source: row.source, seedSource: row.seed_source, updatedAt: row.created_ms,
      capabilities: { canSubmitRevision: true, requiresAdminApproval: true, expectedSha256: row.sha256, expectedRevision: row.revision } };
  }
  function read(id) { active(); return document(db.prepare(`${select} WHERE d.id=?`).get(documentId(id))); }
  function metadata(doc, excerpt = '') { return { id: doc.id, title: doc.title, sha256: doc.sha256, revision: doc.revision, source: doc.source, seedSource: doc.seedSource, ...(excerpt ? { excerpt } : {}) }; }
  function search(query = '') {
    active();
    if (typeof query !== 'string' || Buffer.byteLength(query, 'utf8') > 256 || /[\u0000-\u001f\u007f]/.test(query)) fail('KB_QUERY_INVALID', 400);
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (terms.length > 12) fail('KB_QUERY_INVALID', 400);
    const where = terms.length ? ` WHERE ${terms.map(() => "instr(lower(d.title || char(10) || r.content),lower(?))>0").join(' AND ')}` : '';
    return db.prepare(`${select}${where} ORDER BY d.id LIMIT 50`).all(...terms).map(row => {
      const doc = document(row), lower = doc.content.toLowerCase();
      const first = terms.map(term => lower.indexOf(term.toLowerCase())).find(index => index >= 0) ?? 0;
      const start = Math.max(0, first - 60);
      return metadata(doc, doc.content.slice(start, start + 320));
    });
  }
  function binding({ id, expectedSha256, content, expectedRevision }) {
    const base = read(id);
    expectedHash(expectedSha256); contentValue(content);
    if (base.sha256 !== expectedSha256 || expectedRevision !== undefined && expectedRevision !== base.revision) fail('KB_REVISION_CONFLICT', 409, { currentSha256: base.sha256, currentRevision: base.revision });
    const contentSha256 = sha256(content);
    if (contentSha256 === base.sha256) fail('KB_REVISION_UNCHANGED');
    return { base, contentSha256, hash: proposalHash(id, expectedSha256, base.revision, contentSha256) };
  }
  return {
    read, search,
    list() { return search('').map(({ excerpt, ...entry }) => entry); },
    proposeRevision({ actor, id, expectedSha256, content, expectedRevision }) {
      active(); if (!['admin', 'user'].includes(actor?.role)) fail('KB_AUTHENTICATED_ACTOR_REQUIRED', 403); identifier(actor.id, 'ACTOR');
      const proposed = binding({ id, expectedSha256, content, expectedRevision });
      return { kind: 'kb-revision', documentId: id, expectedSha256, expectedRevision: proposed.base.revision, content, contentSha256: proposed.contentSha256, proposalHash: proposed.hash, proposedBy: actor.id, requiresAdminApproval: true };
    },
    applyRevision({ actor, id, expectedSha256, content, expectedRevision, proposalHash: approvedProposalHash }) {
      active(); const actorId = admin(actor); documentId(id); expectedHash(expectedSha256); contentValue(content);
      return transaction(() => {
        const proposed = binding({ id, expectedSha256, content, expectedRevision }), revision = proposed.base.revision + 1, now = Date.now();
        if (approvedProposalHash !== undefined && approvedProposalHash !== proposed.hash) fail('KB_PROPOSAL_HASH_MISMATCH');
        db.prepare('INSERT INTO kb_revisions VALUES(?,?,?,?,?,?,?,?)').run(id, revision, content, proposed.contentSha256, expectedSha256, actorId, 'human-approved-revision', now);
        const changed = db.prepare('UPDATE kb_documents SET head_revision=?,head_sha256=? WHERE id=? AND head_sha256=? AND head_revision=?').run(revision, proposed.contentSha256, id, expectedSha256, proposed.base.revision);
        if (changed.changes !== 1) fail('KB_REVISION_CONFLICT');
        db.prepare('INSERT INTO kb_audit VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(), id, revision, 'apply_revision', actorId, expectedSha256, proposed.contentSha256, proposed.hash, now);
        return read(id);
      });
    },
    close() { if (closed) return; db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); closed = true; },
  };
}
