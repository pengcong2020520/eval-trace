import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createCore } from '../app/core/api.mjs';
import { createRedactor } from '../app/observability/redaction.mjs';
import { ensureTriageSchema } from '../app/server/triage.mjs';

// Exercise the same routes, principal checks and transactions without a listening socket.
export async function withEvidenceCore(work) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY, role TEXT);
    CREATE TABLE triage(id TEXT PRIMARY KEY, trace_id TEXT, owner_id TEXT, status TEXT, created_ms INTEGER);
    CREATE TABLE cases(id TEXT PRIMARY KEY, queue_id TEXT, case_json TEXT);`);
  ensureTriageSchema(db);
  const actors = new Map(['admin', 'reviewer', 'user'].map(role => ['Bearer test-' + role, { id: 'test-' + role, role }]));
  const core = createCore({
    db, env: {}, demo: true, provider: { mode: 'replay' }, rollout: { versions: () => [] },
    authenticate: req => actors.get(req.headers.authorization), body: req => req.payload,
    platform: { redactor: createRedactor(), audit() {} },
  });
  const as = role => async (path, payload, status = 200) => {
    const url = new URL('/api/v1' + path, 'http://localhost');
    const method = payload == null ? 'GET' : 'POST';
    const request = { method, headers: { authorization: 'Bearer test-' + role }, payload };
    const result = core.handle(request, url, method + ' ' + url.pathname);
    if (status !== 200) return assert.rejects(result, { status });
    return result;
  };
  try { return await work(db, as('admin'), as('reviewer'), as('user')); }
  finally { await core.close(); db.close(); }
}
