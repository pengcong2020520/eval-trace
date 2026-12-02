import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, stat, writeFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createKnowledgebase } from '../app/server/knowledgebase.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const admin = { id: 'fixture-admin', role: 'admin' }, alice = { id: 'fixture-alice', role: 'user' }, bob = { id: 'fixture-bob', role: 'user' };
const id = 'demo-import-review';
async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-shared-kb-'));
  const kb = createKnowledgebase({ dataDir });
  t.after(async () => { kb.close(); await rm(dataDir, { recursive: true, force: true }); });
  const inspect = operation => { const db = new DatabaseSync(path.join(dataDir, 'knowledgebase.sqlite')); try { return operation(db); } finally { db.close(); } };
  const counts = () => inspect(db => ({ revisions: db.prepare('SELECT COUNT(*) AS n FROM kb_revisions').get().n, audit: db.prepare('SELECT COUNT(*) AS n FROM kb_audit').get().n }));
  return { kb, dataDir, inspect, counts };
}

test('shared KB reads actual seeded SQLite content and search remains literal and readonly', async t => {
  const s = await setup(t), before = s.counts(), doc = s.kb.read(id);
  assert.equal(doc.sha256, digest(doc.content)); assert.equal(doc.revision, 1); assert.equal(doc.source, 'project-demo-fixture');
  assert.match(doc.content, /not external production evidence/); assert.match(doc.content, /500/); assert.match(doc.content, /SHA-256/);
  assert.equal(doc.capabilities.expectedSha256, doc.sha256); assert.equal(doc.capabilities.requiresAdminApproval, true);
  assert.ok(s.kb.search('SHA-256').some(row => row.id === id)); assert.equal(s.kb.search('%').length, 0); assert.equal(s.kb.search("'; DROP TABLE kb_documents;").length, 0);
  assert.equal(s.kb.list().length, 2); assert.ok(s.kb.list().every(row => row.content === undefined && row.excerpt === undefined));
  doc.content = 'caller mutation'; assert.notEqual(s.kb.read(id).content, doc.content);
  assert.deepEqual(s.counts(), before); assert.equal((await stat(path.join(s.dataDir, 'knowledgebase.sqlite'))).mode & 0o777, 0o600);
});

test('ordinary users can propose hash-bound revisions but proposals do not write shared documents', async t => {
  const s = await setup(t), base = s.kb.read(id), content = base.content + '\nProposed synthetic clarification.\n', before = s.counts();
  const proposal = s.kb.proposeRevision({ actor: alice, id, expectedSha256: base.sha256, content });
  assert.equal(proposal.kind, 'kb-revision'); assert.equal(proposal.documentId, id); assert.equal(proposal.expectedRevision, 1); assert.equal(proposal.contentSha256, digest(content)); assert.equal(proposal.requiresAdminApproval, true);
  assert.notEqual(proposal.proposalHash, s.kb.proposeRevision({ actor: bob, id, expectedSha256: base.sha256, content: content + 'different bytes' }).proposalHash);
  for (const actor of [alice, bob, null, { id: 'not-an-admin', role: 'model' }]) assert.throws(() => s.kb.applyRevision({ actor, id, expectedSha256: base.sha256, content, proposalHash: proposal.proposalHash }), { code: 'ADMIN_REQUIRED' });
  assert.equal(s.kb.read(id).sha256, base.sha256); assert.deepEqual(s.counts(), before);
});

test('admin confirmation appends immutable revisions and audit atomically and survives reopen', async t => {
  const s = await setup(t), base = s.kb.read(id), content = base.content + '\nSynthetic administrator-approved clarification.\n';
  const proposal = s.kb.proposeRevision({ actor: alice, id, expectedSha256: base.sha256, content });
  const revised = s.kb.applyRevision({ actor: admin, id, expectedSha256: proposal.expectedSha256, expectedRevision: proposal.expectedRevision, content: proposal.content, proposalHash: proposal.proposalHash });
  assert.equal(revised.revision, 2); assert.equal(revised.sha256, digest(content)); assert.equal(revised.source, 'human-approved-revision'); assert.equal(revised.seedSource, 'project-demo-fixture');
  const rows = s.inspect(db => ({ revisions: db.prepare('SELECT * FROM kb_revisions WHERE document_id=? ORDER BY revision').all(id), audit: db.prepare("SELECT * FROM kb_audit WHERE document_id=? AND action='apply_revision'").all(id) }));
  assert.equal(rows.revisions.length, 2); assert.equal(rows.revisions[0].content, base.content); assert.equal(rows.revisions[1].parent_sha256, base.sha256);
  assert.equal(rows.audit.length, 1); assert.equal(rows.audit[0].actor_id, admin.id); assert.equal(rows.audit[0].proposal_hash, proposal.proposalHash); assert.equal(rows.audit[0].new_sha256, revised.sha256);
  s.kb.close(); const reopened = createKnowledgebase({ dataDir: s.dataDir });
  try { assert.equal(reopened.read(id).content, content); assert.equal(reopened.read(id).revision, 2); assert.equal(reopened.list().length, 2); } finally { reopened.close(); }
});

test('separate DB handles enforce optimistic locking, including revision-bound ABA and proposal hashes', async t => {
  const s = await setup(t), other = createKnowledgebase({ dataDir: s.dataDir }); t.after(() => other.close());
  const base = s.kb.read(id), draft = s.kb.proposeRevision({ actor: alice, id, expectedSha256: base.sha256, content: base.content + '\nOne proposal.\n' });
  const revised = other.applyRevision({ actor: admin, id, expectedSha256: base.sha256, content: base.content + '\nDifferent confirmed revision.\n' });
  const after = s.counts();
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: draft.expectedSha256, content: draft.content }), { code: 'KB_REVISION_CONFLICT' }); assert.deepEqual(s.counts(), after);
  other.applyRevision({ actor: admin, id, expectedSha256: revised.sha256, content: base.content });
  assert.equal(s.kb.read(id).sha256, base.sha256);
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: draft.expectedSha256, expectedRevision: draft.expectedRevision, content: draft.content }), { code: 'KB_REVISION_CONFLICT' });
  const head = s.kb.read(id);
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: head.sha256, content: draft.content, proposalHash: 'incorrect-hash' }), { code: 'KB_PROPOSAL_HASH_MISMATCH' });
});

test('SQL history and audit reject mutation; integrity checks reject a corrupted document head', async t => {
  const s = await setup(t);
  s.inspect(db => {
    assert.throws(() => db.prepare('UPDATE kb_revisions SET content=? WHERE document_id=?').run('tampered', id), /KB_REVISION_IMMUTABLE/);
    assert.throws(() => db.prepare('DELETE FROM kb_revisions WHERE document_id=?').run(id), /KB_REVISION_IMMUTABLE/);
    assert.throws(() => db.prepare('UPDATE kb_audit SET actor_id=?').run('tampered'), /KB_AUDIT_IMMUTABLE/);
    assert.throws(() => db.prepare('DELETE FROM kb_audit').run(), /KB_AUDIT_IMMUTABLE/);
    db.prepare('UPDATE kb_documents SET head_sha256=? WHERE id=?').run('0'.repeat(64), id);
  });
  assert.throws(() => s.kb.read(id), { code: 'KB_DOCUMENT_INTEGRITY_FAILED' });
});

test('invalid IDs, content, hashes and storage paths fail without adding revisions', async t => {
  const s = await setup(t), base = s.kb.read(id), before = s.counts();
  for (const bad of ['../secret', '/absolute', 'document.md', 'id 汉字', "id';DELETE", '']) assert.throws(() => s.kb.read(bad), { code: 'KB_DOCUMENT_ID_INVALID' });
  assert.throws(() => s.kb.read('unknown-document'), { code: 'KB_DOCUMENT_NOT_FOUND' });
  for (const content of ['', '  ', 'bad\u0000bytes', '\ud800']) assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: base.sha256, content }), { code: 'KB_CONTENT_INVALID' });
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: base.sha256, content: '汉'.repeat(22000) }), { code: 'KB_CONTENT_TOO_LARGE' });
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: base.sha256, content: 'oc_sk_fixtureOnlyNotARealGatewayCredential' }), { code: 'KB_CONTENT_SECRET_REJECTED' });
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: 'wrong', content: 'new text' }), { code: 'KB_EXPECTED_SHA_INVALID' });
  assert.throws(() => s.kb.applyRevision({ actor: admin, id, expectedSha256: base.sha256, content: base.content }), { code: 'KB_REVISION_UNCHANGED' });
  assert.deepEqual(s.counts(), before);
  const invalidDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-kb-link-')); t.after(() => rm(invalidDir, { recursive: true, force: true }));
  const target = path.join(invalidDir, 'target'); await writeFile(target, 'not a database'); await symlink(target, path.join(invalidDir, 'knowledgebase.sqlite'));
  assert.throws(() => createKnowledgebase({ dataDir: invalidDir }), { code: 'KB_DATABASE_PATH_INVALID' });
  s.kb.close(); s.kb.close(); assert.throws(() => s.kb.read(id), { code: 'KB_CLOSED' });
});
