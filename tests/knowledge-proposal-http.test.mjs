import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

const id = 'demo-import-review';
const sha = content => createHash('sha256').update(content).digest('hex');
async function setup(t, { provider = createReplayProvider(), nativeFixture = false } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-kb-http-'));
  const app = createApplication({ dataDir, provider, evaluationJobs: null, ...(nativeFixture ? { allowDemoAccounts: true } : {}) });
  await app.listen(); t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function req(route, { token, method = 'GET', body } = {}) {
    const response = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return { status: response.status, data: await response.json() };
  }
  const login = async username => { const response = await req('/auth/login', { method: 'POST', body: { username, password: 'local-demo' } }); assert.equal(response.status, 200); return response.data; };
  const read = async token => { const response = await req(`/knowledgebase/${id}`, { token }); assert.equal(response.status, 200); return response.data.document; };
  const inspect = (filename, operation) => { const db = new DatabaseSync(path.join(dataDir, filename)); try { return operation(db); } finally { db.close(); } };
  const revisions = () => inspect('knowledgebase.sqlite', db => db.prepare('SELECT * FROM kb_revisions WHERE document_id=? ORDER BY revision').all(id));
  async function source(token, taskId) {
    const created = await req('/sessions', { token, method: 'POST', body: { name: 'Synthetic knowledge proposal source' } }); assert.equal(created.status, 201);
    const threadId = created.data.id;
    assert.equal((await req('/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: provider.scenario.prompt } })).status, 202);
    const deadline = performance.now() + 5000;
    let task;
    do { const result = await req(`/state?threadId=${threadId}`, { token }); task = result.data.queue.jobs.find(row => row.id === taskId); if (task?.status === 'waiting') return { threadId, taskId }; assert.ok(!['failed', 'cancelled'].includes(task?.status), JSON.stringify(task?.error)); await new Promise(resolve => setTimeout(resolve, 10)); } while (performance.now() < deadline);
    assert.fail(`Synthetic source did not reach review: ${task?.status}`);
  }
  async function propose(token, source, base, content) {
    const response = await req('/tasks/propose', { token, method: 'POST', body: { threadId: source.threadId, sourceTaskId: source.taskId, workflow: 'kb-submit-revision', params: { id, expectedSha256: base.sha256, expectedRevision: base.revision, content }, reason: 'Synthetic HTTP approval acceptance' } });
    assert.equal(response.status, 201, JSON.stringify(response.data)); assert.equal(response.data.status, 'proposed'); return response.data.taskId;
  }
  const listedProposal = async (token, taskId) => { const result = await req('/admin/proposals', { token }); assert.equal(result.status, 200); const proposal = result.data.proposals.find(row => row.taskId === taskId); assert.ok(proposal); return proposal; };
  const confirm = (token, proposal, proposalHash = proposal.params.proposalHash) => req('/admin/proposals/confirm', { token, method: 'POST', body: { ownerId: proposal.ownerId, taskId: proposal.taskId, proposalHash } });
  return { app, dataDir, req, login, read, inspect, revisions, source, propose, listedProposal, confirm };
}

test('HTTP shared KB reads and user proposals require admin hash confirmation; stale proposals and retries do not add revisions', async t => {
  const s = await setup(t), alice = await s.login('alice'), bob = await s.login('bob'), admin = await s.login('admin');
  assert.equal((await s.req('/knowledgebase')).status, 401);
  const metadata = await s.req('/knowledgebase?q=SHA-256', { token: alice.token }); assert.equal(metadata.status, 200);
  assert.ok(metadata.data.documents.some(row => row.id === id && row.sha256 && row.content === undefined && row.source === 'project-demo-fixture'));
  const base = await s.read(alice.token); assert.equal(base.sha256, sha(base.content)); assert.equal((await s.read(bob.token)).sha256, base.sha256);
  const source = await s.source(alice.token, 'knowledge-http-source');
  const content = base.content + '\nSynthetic HTTP-confirmed clarification.\n';
  const taskId = await s.propose(alice.token, source, base, content), staleId = await s.propose(alice.token, source, base, base.content + '\nA competing synthetic proposal.\n');
  assert.equal((await s.read(alice.token)).sha256, base.sha256); assert.equal(s.revisions().length, 1);
  assert.equal((await s.req('/admin/proposals', { token: alice.token })).status, 403);
  assert.equal((await s.req('/tasks/confirm', { token: alice.token, method: 'POST', body: { threadId: source.threadId, taskId } })).status, 403);
  assert.equal((await s.req('/tasks/confirm', { token: bob.token, method: 'POST', body: { threadId: source.threadId, taskId } })).status, 404);
  const proposal = await s.listedProposal(admin.token, taskId); assert.equal(proposal.ownerId, alice.user.id); assert.equal(proposal.params.proposedBy, alice.user.id); assert.equal(proposal.params.contentSha256, sha(content));
  assert.equal((await s.confirm(alice.token, proposal)).status, 403);
  const wrong = await s.confirm(admin.token, proposal, '0'.repeat(64)); assert.equal(wrong.status, 409); assert.equal(wrong.data.code, 'PROPOSAL_HASH_MISMATCH'); assert.equal(s.revisions().length, 1);
  const approved = await s.confirm(admin.token, proposal); assert.equal(approved.status, 200); assert.equal(approved.data.approved, true); assert.equal(approved.data.document.sha256, sha(content));
  const actual = await s.read(bob.token); assert.equal(actual.content, content); assert.equal(actual.revision, 2); assert.equal(actual.sha256, sha(actual.content)); assert.equal(actual.source, 'human-approved-revision');
  const repeated = await s.confirm(admin.token, proposal); assert.equal(repeated.status, 409); assert.equal(repeated.data.code, 'KNOWLEDGE_PROPOSAL_REQUIRED'); assert.equal(s.revisions().length, 2);
  const stale = await s.listedProposal(admin.token, staleId), conflict = await s.confirm(admin.token, stale); assert.equal(conflict.status, 409); assert.equal(conflict.data.code, 'KB_REVISION_CONFLICT'); assert.equal(s.revisions().length, 2);
  const audit = s.inspect('knowledgebase.sqlite', db => db.prepare("SELECT * FROM kb_audit WHERE document_id=? AND action='apply_revision'").all(id)); assert.equal(audit.length, 1); assert.equal(audit[0].actor_id, admin.user.id);
  assert.equal((await s.req('/knowledgebase/demo-import-review', { token: alice.token, method: 'PUT', body: { actor: admin.user, content: 'forged direct write' } })).status, 404);
});

test('HTTP approval retries recover a real post-KB-write task failure without duplicate knowledge revisions', async t => {
  const s = await setup(t), alice = await s.login('alice'), admin = await s.login('admin'), base = await s.read(alice.token), source = await s.source(alice.token, 'knowledge-recovery-source');
  const content = base.content + '\nSynthetic write acknowledgement recovery.\n';
  const taskId = await s.propose(alice.token, source, base, content), proposal = await s.listedProposal(admin.token, taskId);
  // Fault injection is confined to this ephemeral app DB; all writes and retries use HTTP.
  s.inspect('eval-trace.sqlite', db => db.exec(`CREATE TRIGGER kb_http_fault BEFORE UPDATE OF status ON tasks WHEN OLD.id='${taskId}' AND NEW.status='completed' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_TASK_ACK_FAILURE'); END;`));
  const failed = await s.confirm(admin.token, proposal); assert.equal(failed.status, 500); assert.equal(failed.data.code, 'INTERNAL_ERROR');
  assert.equal((await s.read(alice.token)).sha256, sha(content)); assert.equal(s.revisions().length, 2);
  s.inspect('eval-trace.sqlite', db => db.exec('DROP TRIGGER kb_http_fault'));
  const recovered = await s.confirm(admin.token, proposal); assert.equal(recovered.status, 200); assert.equal(recovered.data.document.sha256, sha(content)); assert.equal(s.revisions().length, 2);
  const retry = await s.confirm(admin.token, proposal); assert.equal(retry.status, 409); assert.equal(s.revisions().length, 2);
  assert.equal(s.inspect('knowledgebase.sqlite', db => db.prepare("SELECT COUNT(*) AS n FROM kb_audit WHERE document_id=? AND action='apply_revision'").get(id).n), 1);
});

test('native parent KB tools resolve the server owner, require an active task and never approve model writes', async t => {
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  const provider = {
    mode: 'native', evidenceMode: 'protocol-fixture',
    async generate(context) { enter(context); await new Promise((resolve, reject) => { const abort = () => reject(Object.assign(new Error('Synthetic cancellation'), { code: 'TASK_CANCELLED' })); if (context.signal.aborted) abort(); else context.signal.addEventListener('abort', abort, { once: true }); }); },
    async close() {},
  };
  const s = await setup(t, { provider, nativeFixture: true }), alice = await s.login('alice'), bob = await s.login('bob'), admin = await s.login('admin');
  const threadId = (await s.req('/sessions', { token: alice.token, method: 'POST', body: {} })).data.id;
  assert.equal((await s.req('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: 'native-kb-guard', text: 'Explicit native protocol fixture; no model request.' } })).status, 202);
  let running, timer;
  try { running = await Promise.race([entered, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Synthetic native provider did not start')), 5000); })]); } finally { clearTimeout(timer); }
  const context = { ownerId: running.ownerId, threadId: running.threadId, taskId: running.taskId, signal: running.signal, actor: admin.user };
  const base = await s.read(alice.token);
  assert.equal((await s.app.handleTool(context, 'kb_read', { id, ownerId: admin.user.id })).document.sha256, base.sha256);
  await assert.rejects(() => s.app.handleTool({ ...context, ownerId: 'not-a-server-user' }, 'kb_read', { id }), { code: 'PARENT_TOOL_UNAVAILABLE' });
  await assert.rejects(() => s.app.handleTool({ ...context, ownerId: bob.user.id }, 'kb_read', { id }), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(() => s.app.handleTool({ ...context, taskId: 'not-an-active-task' }, 'kb_read', { id }), { code: 'TASK_NOT_FOUND' });
  const submitted = await s.app.handleTool(context, 'kb_submit_revision', { id, expectedSha256: base.sha256, content: base.content + '\nSynthetic native parent proposal.\n', reason: 'Native callback must remain a proposal', ownerId: admin.user.id, actor: admin.user });
  assert.equal(submitted.status, 'proposed'); const proposal = await s.listedProposal(admin.token, submitted.taskId); assert.equal(proposal.ownerId, alice.user.id); assert.equal(proposal.params.proposedBy, alice.user.id);
  assert.equal((await s.read(alice.token)).sha256, base.sha256); assert.equal(s.revisions().length, 1);
  assert.equal((await s.req('/tasks/confirm', { token: alice.token, method: 'POST', body: { threadId, taskId: submitted.taskId } })).status, 403);
  assert.equal((await s.req('/tasks/cancel', { token: alice.token, method: 'POST', body: { threadId, taskId: running.taskId } })).status, 202);
  await assert.rejects(() => s.app.handleTool(context, 'kb_read', { id }), { code: 'TASK_CANCELLED' });
  await assert.rejects(() => s.app.handleTool({ ...context, signal: undefined }, 'kb_read', { id }), { code: 'TASK_NOT_RUNNING' });
  assert.equal(s.revisions().length, 1);
});
