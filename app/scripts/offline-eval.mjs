import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { validateSliceMetadata } from '../eval/dataset.mjs';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { DEMO_ATTACHMENTS } from '../eval/scenario.mjs';

const defaultSuite = new URL('../eval/golden-dataset/core-l1.json', import.meta.url);

export { evaluateL1Assertions } from '../eval/l1-assertions.mjs';

function validateInlineAttachments(attachments, scenarioId) {
  if (!Array.isArray(attachments) || attachments.length > 4) {
    throw new Error(`FAIL_CLOSED: invalid attachments for ${scenarioId}`);
  }
  for (const item of attachments) {
    if (typeof item?.path !== 'string' || !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(item.path)
        || typeof item.content !== 'string' || !item.content.trim() || item.content.includes('\0')
        || item.sha256 !== createHash('sha256').update(item.content).digest('hex')) {
      throw new Error(`FAIL_CLOSED: invalid attachments for ${scenarioId}`);
    }
  }
}

export function validateSuite(suite) {
  if (!Array.isArray(suite) || !suite.length) throw new Error('FAIL_CLOSED: evaluation suite is empty');
  const ids = new Set();
  for (const sc of suite) {
    if (typeof sc?.id !== 'string' || !sc.id.trim() || ids.has(sc.id) || typeof sc.prompt !== 'string' || !sc.prompt.trim()
        || (sc.revision !== undefined && typeof sc.revision !== 'string')
        || (sc.referenceFixture !== undefined && sc.referenceFixture !== 'demo')
        || (sc.referenceFixture !== undefined && sc.attachments !== undefined)) {
      throw new Error('FAIL_CLOSED: invalid or duplicate scenario');
    }
    if (sc.attachments !== undefined) validateInlineAttachments(sc.attachments, sc.id);
    try { validateSliceMetadata(sc); } catch (error) { throw new Error(`FAIL_CLOSED: invalid slice metadata for ${sc.id}: ${error.message}`); }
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
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-offline-'));
  const results = [];
  try {
    for (let i = 0; i < scenarios.length; i++) {
      const sc = scenarios[i];
      const sliceMeta = {
        ...(sc.tier ? { tier: sc.tier } : {}),
        ...(sc.tags ? { tags: sc.tags } : {}),
        ...(sc.caseType ? { caseType: sc.caseType } : {}),
      };
      const original = createReplayProvider();
      const provider = injectContractRegression ? { ...original, async generate(input) {
        const result = await original.generate(input);
        return { ...result, text: result.text.replaceAll('500', '100') };
      } } : original;
      let app;
      try {
        app = createApplication({ dataDir: path.join(rootDir, `case-${i}`), provider, evaluationJobs: null });
        await app.listen();
        const { token } = await request(app.baseUrl, '/auth/login', { method: 'POST', body: { username: `eval_slot_0${i % 4 + 1}`, password: 'local-demo' } });
        const { id: threadId } = await request(app.baseUrl, '/sessions', { token, method: 'POST', body: { name: sc.id } });
        const attachments = sc.attachments ?? (sc.referenceFixture === 'demo' ? DEMO_ATTACHMENTS : []);
        for (const a of attachments) {
          const uploaded = await request(app.baseUrl, `/workspace/files?path=${encodeURIComponent(a.path)}`, { token, method: 'PUT', raw: a.content });
          if (uploaded.sha256 !== a.sha256) throw new Error('UPLOAD_HASH_MISMATCH');
        }
        const taskId = `offline-${sc.id}-${randomUUID()}`;
        const start = Date.now();
        await request(app.baseUrl, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: sc.prompt, attachments: attachments.map((a) => ({ path: a.path, sha256: a.sha256 })) } });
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
        const artifacts = [];
        for (const artifact of result.task.artifacts || []) {
          if (typeof artifact.path !== 'string' || !artifact.path.startsWith('outputs/')) continue;
          const file = await request(app.baseUrl, `/workspace/read?path=${encodeURIComponent(artifact.path)}`, { token });
          if (file.sha256 !== artifact.sha256 || createHash('sha256').update(file.content).digest('hex') !== artifact.sha256) throw new Error('ARTIFACT_HASH_MISMATCH');
          artifacts.push({ path: artifact.path, content: file.content, sha256: file.sha256 });
        }
        const turns = (result.state.session?.turns || []).filter((t) => t.taskId === taskId);
        const allTools = turns.flatMap((t) => Array.isArray(t.tools) ? t.tools : Object.values(t.tools || {}));
        const lastTurn = turns.at(-1) || {};
        const replyText = lastTurn.text || (typeof lastTurn.answers === 'string' ? lastTurn.answers : Object.values(lastTurn.answers || {}).join('\n'));
        const gate = evaluateL1Assertions(sc.l1Assertions, { job: { ...result.task, elapsedMs: Date.now() - start }, artifacts, allTools, replyText, attachments, prompt: sc.prompt });
        results.push({ id: sc.id, ...sliceMeta, ...gate, status: result.task.status, artifactCount: artifacts.length });
      } catch (error) {
        results.push({ id: sc.id, ...sliceMeta, pass: false, failures: [error.message], checks: [] });
      } finally {
        if (app) await app.close();
        else await original.close();
      }
    }
  } finally {
    await rm(rootDir, { recursive: true, force: true });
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
