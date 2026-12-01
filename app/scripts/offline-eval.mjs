import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { DEMO_ATTACHMENTS } from '../eval/scenario.mjs';

const defaultSuite = new URL('../eval/golden-dataset/core-l1.json', import.meta.url);
const RULES = new Set(['layer', 'expectedStatus', 'mustReadSkill', 'minOutputFiles', 'mustInclude', 'mustExclude', 'maxElapsedMs']);

export function evaluateL1Assertions(assertions, { job, artifacts = [], allTools = [], replyText = '' } = {}) {
  const failures = [];
  if (!assertions || Array.isArray(assertions) || typeof assertions !== 'object' || !Object.keys(assertions).length) {
    return { pass: false, failures: ['assertionSpec must contain an executable assertion'] };
  }
  if (!assertions.expectedStatus && !assertions.mustReadSkill && !assertions.minOutputFiles && !assertions.maxElapsedMs
      && !assertions.mustInclude?.length && !assertions.mustExclude?.length) failures.push('assertionSpec must contain an executable assertion');
  if (Object.keys(assertions).some((k) => !RULES.has(k)) || (assertions.layer && assertions.layer !== 'L1')) failures.push('unsupported assertion rule');
  for (const key of ['mustInclude', 'mustExclude']) {
    if (assertions[key] !== undefined && (!Array.isArray(assertions[key]) || assertions[key].some((x) => typeof x !== 'string' || !x.trim()))) failures.push(`invalid ${key}`);
  }
  if (assertions.expectedStatus !== undefined && !['completed', 'failed', 'cancelled', 'waiting'].includes(assertions.expectedStatus)) failures.push('invalid expectedStatus');
  if (assertions.mustReadSkill !== undefined && (typeof assertions.mustReadSkill !== 'string' || !assertions.mustReadSkill.trim())) failures.push('invalid mustReadSkill');
  if (assertions.minOutputFiles !== undefined && (!Number.isInteger(assertions.minOutputFiles) || assertions.minOutputFiles < 1)) failures.push('invalid minOutputFiles');
  if (assertions.maxElapsedMs !== undefined && (!Number.isFinite(assertions.maxElapsedMs) || assertions.maxElapsedMs <= 0)) failures.push('invalid maxElapsedMs');
  if (!Array.isArray(artifacts) || artifacts.some((a) => typeof a.content !== 'string') || !Array.isArray(allTools) || typeof replyText !== 'string') failures.push('invalid trial evidence');
  if (failures.length) return { pass: false, failures };
  const expected = assertions.expectedStatus || 'completed';
  if (job?.status !== expected) failures.push(`status=${job?.status || 'missing'} !== expected ${expected}`);
  if (assertions.mustReadSkill && !allTools.some((t) => t?.name === 'skill_read' && t.skillName === assertions.mustReadSkill && t.status === 'completed')) failures.push(`missing exact successful skill_read(${assertions.mustReadSkill})`);
  if (assertions.minOutputFiles && artifacts.length < assertions.minOutputFiles) failures.push(`artifacts count ${artifacts.length} < ${assertions.minOutputFiles}`);
  const content = artifacts.map((a) => a.content).join('\n') + '\n' + replyText;
  for (const value of assertions.mustInclude || []) if (!content.includes(value)) failures.push(`missing required text: ${value}`);
  for (const value of assertions.mustExclude || []) if (content.includes(value)) failures.push(`contains forbidden text: ${value}`);
  for (const artifact of artifacts) {
    if (artifact.sha256 && createHash('sha256').update(artifact.content).digest('hex') !== artifact.sha256) failures.push(`artifact hash mismatch: ${artifact.path}`);
  }
  if (assertions.maxElapsedMs && (!Number.isFinite(job?.elapsedMs) || job.elapsedMs > assertions.maxElapsedMs)) failures.push('missing or excessive elapsedMs');
  return { pass: failures.length === 0, failures };
}

export function validateSuite(suite) {
  if (!Array.isArray(suite) || !suite.length) throw new Error('FAIL_CLOSED: evaluation suite is empty');
  const ids = new Set();
  for (const sc of suite) {
    if (typeof sc?.id !== 'string' || !sc.id.trim() || ids.has(sc.id) || typeof sc.prompt !== 'string' || !sc.prompt.trim()
        || (sc.revision !== undefined && typeof sc.revision !== 'string') || (sc.referenceFixture !== undefined && sc.referenceFixture !== 'demo')) throw new Error('FAIL_CLOSED: invalid or duplicate scenario');
    const validation = evaluateL1Assertions(sc.l1Assertions, { job: { status: 'completed' }, artifacts: [], allTools: [], replyText: '' });
    if (validation.failures.some((s) => /invalid|unsupported|assertionSpec/.test(s))) throw new Error(`FAIL_CLOSED: invalid assertions for ${sc.id}`);
    ids.add(sc.id);
  }
  return suite;
}

async function request(baseUrl, endpoint, { token, method = 'GET', body, raw } = {}) {
  const response = await fetch(baseUrl + endpoint, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw !== undefined ? { 'content-type': 'text/markdown' } : {}) },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.error?.code || data.error || 'request failed'}`);
  return data;
}

async function awaitTask(baseUrl, token, threadId, taskId, expectedStates) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await request(baseUrl, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
    const task = state.queue?.jobs?.find((j) => j.id === taskId);
    if (task && (expectedStates.includes(task.status) || ['failed', 'cancelled'].includes(task.status))) return { state, task };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('FAIL_CLOSED: workflow timeout');
}

export async function runOfflineEvaluation({ suiteFile = defaultSuite, reportFile = 'artifacts/offline-eval.json', injectContractRegression = false } = {}) {
  const scenarios = validateSuite(JSON.parse(await readFile(suiteFile, 'utf8')));
  const { createApplication } = await import('../server/application.mjs');
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-offline-'));
  const original = createReplayProvider();
  const provider = injectContractRegression ? { ...original, async generate(input) {
    const result = await original.generate(input);
    return { ...result, text: result.text.replaceAll('500', '100') };
  } } : original;
  let app;
  const results = [];
  try {
    app = createApplication({ dataDir, provider });
    await app.listen();
    for (let i = 0; i < scenarios.length; i++) {
      const sc = scenarios[i];
      try {
        const { token } = await request(app.baseUrl, '/auth/login', { method: 'POST', body: { username: `eval_slot_0${i % 4 + 1}`, password: 'local-demo' } });
        const { id: threadId } = await request(app.baseUrl, '/sessions', { token, method: 'POST', body: { name: sc.id } });
        const attachments = sc.referenceFixture === 'demo' ? DEMO_ATTACHMENTS : [];
        for (const a of attachments) {
          await request(app.baseUrl, `/workspace/files?path=${encodeURIComponent(a.path)}`, { token, method: 'PUT', raw: a.content });
        }
        const taskId = `offline-${sc.id}-${randomUUID()}`;
        const start = Date.now();
        await request(app.baseUrl, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: sc.prompt, attachments: attachments.map((a) => a.path) } });
        let result = await awaitTask(app.baseUrl, token, threadId, taskId, ['waiting']);
        if (result.task.status === 'waiting' && sc.revision) {
          await request(app.baseUrl, '/tasks/revise', { token, method: 'POST', body: { threadId, taskId, text: sc.revision } });
          result = await awaitTask(app.baseUrl, token, threadId, taskId, ['waiting']);
        }
        if (result.task.status === 'waiting') {
          await request(app.baseUrl, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId } });
          result = await awaitTask(app.baseUrl, token, threadId, taskId, ['completed']);
        }
        for (const a of attachments) {
          const file = await request(app.baseUrl, `/workspace/read?path=${encodeURIComponent(a.path)}`, { token });
          if (file.content !== a.content || file.sha256 !== a.sha256) throw new Error('READONLY_BREACH');
        }
        const listing = await request(app.baseUrl, '/workspace?path=outputs', { token });
        const artifacts = [];
        for (const entry of listing.entries || []) {
          if (entry.type !== 'file') continue;
          const artifactPath = `outputs/${entry.name}`;
          const file = await request(app.baseUrl, `/workspace/read?path=${encodeURIComponent(artifactPath)}`, { token });
          artifacts.push({ path: artifactPath, content: file.content, sha256: file.sha256 });
        }
        const turns = result.state.session?.turns || [];
        const allTools = turns.flatMap((t) => Array.isArray(t.tools) ? t.tools : Object.values(t.tools || {}));
        const lastTurn = turns.at(-1) || {};
        const replyText = lastTurn.text || (typeof lastTurn.answers === 'string' ? lastTurn.answers : Object.values(lastTurn.answers || {}).join('\n'));
        const gate = evaluateL1Assertions(sc.l1Assertions, { job: { ...result.task, elapsedMs: Date.now() - start }, artifacts, allTools, replyText });
        results.push({ id: sc.id, ...gate, status: result.task.status, artifactCount: artifacts.length });
      } catch (error) { results.push({ id: sc.id, pass: false, failures: [error.message] }); }
    }
  } finally {
    if (app) await app.close();
    await original.close();
    await rm(dataDir, { recursive: true, force: true });
  }
  const summary = {
    source: 'handwritten-protocol-fixture', gate: 'L1 workflow contract', sampleCount: results.length,
    passed: results.filter((r) => r.pass).length, failed: results.filter((r) => !r.pass).length,
    modelApiCalls: 0, estimatedModelCostCny: 0, injectContractRegression, results,
  };
  if (reportFile) { await mkdir(path.dirname(reportFile), { recursive: true }); await writeFile(reportFile, JSON.stringify(summary, null, 2) + '\n'); }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      'suite-file': { type: 'string', default: fileURLToPath(defaultSuite) },
      report: { type: 'string', default: 'artifacts/offline-eval.json' },
      'inject-contract-regression': { type: 'boolean', default: false },
    } });
    const summary = await runOfflineEvaluation({ suiteFile: values['suite-file'], reportFile: values.report, injectContractRegression: values['inject-contract-regression'] });
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failed || !summary.sampleCount) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
