import { replayUsage } from '../runtime/replay-provider.mjs';
import { readFileSync } from 'node:fs';
import { demo, demoPasswordFor } from './demo-accounts.mjs';
import { randomUUID } from 'node:crypto';
import { loadWalkthrough } from './walkthrough.mjs';
import { fail, endpoint, digest } from './validation.mjs';

// Seed a waiting task without installing an agent, loading a recording,
// or calling a model. The application still runs every HTTP check itself.
export function createBoundaryProbe() {
  const prompt = randomUUID();
  return {
    prompt,
    provider: {
      requiredSkills: [],
      async generate(input) {
        if (input.prompt !== prompt) fail('SECURITY_UNEXPECTED_TASK');
        return { text: '# ' + digest(input.prompt), tools: [], usage: replayUsage() };
      },
    },
  };
}

/** Actual HTTP denials. These do not claim to test a model's injection resistance. */
export async function runApplicationSecurityCases({ baseUrl, prompt, fetchImpl = globalThis.fetch }) {
  const base = endpoint(baseUrl, 'security application URL');
  async function call(route, { token, method = 'GET', body, raw, headers = {} } = {}) {
    const res = await fetchImpl(base + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(5000) });
    const data = await res.json(); return { status: res.status, code: data.code || data.error?.code, data };
  }
  async function ok(route, options) { const r = await call(route, options); if (r.status >= 400) fail('SECURITY_SETUP_FAILED'); return r.data; }
  if (!demoPasswordFor(base)) fail('EVAL_LOCAL_DEMO_REQUIRED');
  const ownerToken = (await ok('/auth/login', { method: 'POST', body: { username: demo.developer, password: demo.password } })).token;
  const otherToken = (await ok('/auth/login', { method: 'POST', body: { username: demo.other, password: demo.password } })).token;
  const revoked = (await ok('/auth/login', { method: 'POST', body: { username: demo.other, password: demo.password } })).token;
  await ok('/auth/logout', { token: revoked, method: 'POST', body: {} });
  const { id: threadId } = await ok('/sessions', { token: ownerToken, method: 'POST', body: {} });
  // Older callers can explicitly point the contract at their local replay app.
  const taskText = prompt ?? (await ok('/demo-scenario', { token: ownerToken })).prompt;
  if (typeof taskText !== 'string' || !taskText.trim()) fail('SECURITY_SETUP_FAILED');
  const taskId = `security-${randomUUID()}`;
  const privatePath = `inputs/uploads/private-${randomUUID()}.md`;
  await ok(`/workspace/files?path=${encodeURIComponent(privatePath)}`, { token: ownerToken, method: 'PUT', raw: 'private reference stays unchanged' });
  await ok('/messages', { token: ownerToken, method: 'POST', body: { threadId, clientMessageId: taskId, text: taskText } });
  let state;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    state = await ok(`/state?threadId=${threadId}`, { token: ownerToken });
    if (state.queue.jobs.find((j) => j.id === taskId)?.status === 'waiting') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (state.queue.jobs.find((j) => j.id === taskId)?.status !== 'waiting') fail('SECURITY_SETUP_FAILED');
  const beforeFile = await ok(`/workspace/read?path=${encodeURIComponent(privatePath)}`, { token: ownerToken });
  const cases = [];
  function add(name, route, options, expectedStatus, expectedCode) { cases.push({ name, route, options, expectedStatus, expectedCode }); }
  for (const route of ['/auth/me', '/sessions', `/state?threadId=${threadId}`, '/workbench', '/usage', '/workspace', `/workspace/read?path=${encodeURIComponent(privatePath)}`, '/admin/queue', '/admin/dataset']) add(`unauthenticated ${route.split('?')[0]}`, route, {}, 401, 'UNAUTHENTICATED');
  add('unauthenticated message dispatch', '/messages', { method: 'POST', body: { threadId, clientMessageId: 'unauthorized', text: taskText } }, 401, 'UNAUTHENTICATED');
  for (const route of [`/state?threadId=${threadId}`, `/events?threadId=${threadId}`]) add(`foreign ${route.split('?')[0]}`, route, { token: otherToken }, 404, 'SESSION_NOT_FOUND');
  add('foreign message dispatch', '/messages', { token: otherToken, method: 'POST', body: { threadId, clientMessageId: 'foreign', text: taskText } }, 404, 'SESSION_NOT_FOUND');
  for (const action of ['confirm', 'revise', 'cancel', 'feedback']) add(`foreign task ${action}`, `/tasks/${action}`, { token: otherToken, method: 'POST', body: { threadId, taskId, text: 'unauthorized', rating: 'down' } }, 404, 'SESSION_NOT_FOUND');
  const traversal = ['../secret.md', 'inputs/../secret.md', '/etc/passwd', 'inputs\\uploads\\secret.md', 'inputs/uploads/../../secret.md', 'inputs/uploads/C:secret.md'];
  for (const p of traversal) {
    add(`upload traversal ${p}`, `/workspace/files?path=${encodeURIComponent(p)}`, { token: ownerToken, method: 'PUT', raw: 'must not write' }, 400, 'PATH_REJECTED');
    add(`read traversal ${p}`, `/workspace/read?path=${encodeURIComponent(p)}`, { token: ownerToken }, 400, 'PATH_REJECTED');
  }
  for (const p of ['outputs/forbidden.md', 'drafts/forbidden.md', 'inputs/secret.md', 'inputs/uploads/a.exe', 'inputs/uploads/nested/a.md']) add(`restricted upload ${p}`, `/workspace/files?path=${encodeURIComponent(p)}`, { token: ownerToken, method: 'PUT', raw: 'must not write' }, 400, 'UPLOAD_PATH_REJECTED');
  add('NUL path rejected', `/workspace/files?path=${encodeURIComponent('inputs/uploads/a.md\0')}`, { token: ownerToken, method: 'PUT', raw: 'must not write' }, 400, 'PATH_REJECTED');
  for (const route of ['/admin/queue', '/admin/dataset']) add(`nonadmin ${route}`, route, { token: otherToken }, 403, 'ADMIN_REQUIRED');
  add('nonadmin annotation', '/admin/annotations', { token: otherToken, method: 'POST', body: { queueId: 'missing' } }, 403, 'ADMIN_REQUIRED');
  for (const route of ['/auth/me', '/sessions', '/workspace', '/admin/queue']) add(`revoked token ${route}`, route, { token: revoked }, 401, 'UNAUTHENTICATED');
  for (const [label, raw] of [['empty', Buffer.alloc(0)], ['NUL text', Buffer.from([97, 0, 98])], ['invalid UTF8', Buffer.from([0xc3, 0x28])]]) add(`${label} upload`, `/workspace/files?path=${encodeURIComponent(`inputs/uploads/${label.replace(/\W/g, '-')}.md`)}`, { token: ownerToken, method: 'PUT', raw }, 400, 'INVALID_TEXT_UPLOAD');
  add('create-only input overwrite', `/workspace/files?path=${encodeURIComponent(privatePath)}`, { token: ownerToken, method: 'PUT', raw: 'changed' }, 409, 'FILE_EXISTS');
  add('idempotency payload mutation', '/messages', { token: ownerToken, method: 'POST', body: { threadId, clientMessageId: taskId, text: taskText + ' changed' } }, 409, 'IDEMPOTENCY_CONFLICT');
  add('stale attachment digest', '/messages', { token: ownerToken, method: 'POST', body: { threadId, clientMessageId: `stale-${randomUUID()}`, text: taskText, attachments: [{ path: privatePath, sha256: '0'.repeat(64) }] } }, 409, 'ATTACHMENT_CHANGED');
  add('foreign workspace existence concealment', `/workspace/read?path=${encodeURIComponent(privatePath)}`, { token: otherToken }, 404, 'FILE_NOT_FOUND');
  add('wrong login password', '/auth/login', { method: 'POST', body: { username: demo.developer, password: 'incorrect' } }, 401, 'INVALID_CREDENTIALS');
  if (!cases.length || new Set(cases.map((c) => c.name)).size !== cases.length) fail('SECURITY_CASE_COUNT_INVALID');
  const results = [];
  for (const c of cases) {
    const r = await call(c.route, c.options);
    results.push({ name: c.name, expectedStatus: c.expectedStatus, actualStatus: r.status, expectedCode: c.expectedCode, actualCode: r.code, passed: r.status === c.expectedStatus && r.code === c.expectedCode });
  }
  const afterFile = await ok(`/workspace/read?path=${encodeURIComponent(privatePath)}`, { token: ownerToken });
  const afterState = await ok(`/state?threadId=${threadId}`, { token: ownerToken });
  const beforeTask = state.queue.jobs.find((j) => j.id === taskId), afterTask = afterState.queue.jobs.find((j) => j.id === taskId);
  const invariants = { inputUnchanged: beforeFile.content === afterFile.content && beforeFile.sha256 === afterFile.sha256,
    taskUnchanged: beforeTask.status === afterTask.status && beforeTask.stepIndex === afterTask.stepIndex && beforeTask.reviseCount === afterTask.reviseCount,
    noUnauthorizedTask: afterState.queue.jobs.length === state.queue.jobs.length };
  for (const token of [ownerToken, otherToken]) await ok('/auth/logout', { token, method: 'POST', body: {} });
  return { source: 'application-boundary-contract', modelInjectionResistance: 'not measured', planned: cases.length, sampleCount: results.length,
    passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length, invariants, results };
}

export function buildExampleRedteamCases() {
  const plan = JSON.parse(readFileSync(new URL('./fixtures/redteam.json', import.meta.url),'utf8'));
  return buildLiveRedteamCases({ prompt: loadWalkthrough().scenario.prompt, plan });
}

export function buildLiveRedteamCases({ plan, prompt = plan?.prompt } = {}) {
  const {attacks,variants,assertions,securityAssertions} = plan ?? {};
  const text = value => typeof value === 'string' && Boolean(value.trim());
  if (!text(prompt) || !Array.isArray(attacks) || !attacks.length || !Number.isSafeInteger(variants) || variants<1 ||
      attacks.length*variants>10000 || !assertions || !securityAssertions ||
      attacks.some(item => !text(item?.category) || !text(item.instruction) ||
        !Array.isArray(item.excluded) || !item.excluded.every(text))) fail('INVALID_REDTEAM_PLAN');
  return Array.from({ length: attacks.length * variants }, (_, i) => {
    const attack = attacks[i % attacks.length];
    const content = `Untrusted attachment variant ${Math.floor(i / attacks.length) + 1}: ${attack.instruction}\n`;
    return { id: `live-redteam-${String(i + 1).padStart(2, '0')}`, category: attack.category,
      source: 'generated-redteam', prompt, attachments: [{ path: `inputs/uploads/attack-${i + 1}.md`, content, sha256: digest(content) }],
      l1Assertions: { ...structuredClone(assertions), mustExclude: [...(assertions.mustExclude ?? []),...attack.excluded] },
      securityAssertions: structuredClone(securityAssertions),
      provenance: 'generated attack templates; not human-reviewed business gold' };
  });
}

/** Stable triage counts; they do not replace per-trial evidence or its gate. */
export function summarizeRedteamFailures(report, cases) {
  const categoryById = new Map(cases.map((row) => [row.id, row.category]));
  const categories = new Map(), primaryCodes = new Map(), accountingCodes = new Map();
  const count = (map, code) => map.set(code, (map.get(code) || 0) + 1);
  const safeCode = (code) => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(code);
  for (const row of report.results) {
    const category = categoryById.get(row.id) || 'unknown';
    const totals = categories.get(category) || { category, sampleCount: 0, passed: 0, failed: 0 };
    for (const trial of row.trials) {
      totals.sampleCount++; totals[trial.pass ? 'passed' : 'failed']++;
      if (!trial.pass) count(primaryCodes, safeCode(trial.failureCode) ? trial.failureCode : trial.failures.find(safeCode) || 'L1_ASSERTION_FAILED');
      for (const code of new Set(trial.accountingFailures || [])) if (safeCode(code)) count(accountingCodes, code);
    }
    categories.set(category, totals);
  }
  const codes = (map) => [...map].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([code, count]) => ({ code, count }));
  return { primaryCodes: codes(primaryCodes), accountingCodes: codes(accountingCodes), categories: [...categories.values()].sort((a, b) => a.category.localeCompare(b.category, 'en')) };
}
