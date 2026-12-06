import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { validateDataset, loadDataset } from '../app/eval/dataset.mjs';
import { calibrateJudge, judgeFingerprint } from '../app/eval/calibration.mjs';
import {
  assertNoSensitiveLeakage,
  dspyContentFingerprint,
  exportCalibrationDataset,
  exportDspySplits,
  exportRegressionDataset,
} from '../app/eval/dataset-export.mjs';
import { runDatasetCli } from '../app/scripts/eval-dataset.mjs';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function createFixtureProvider(overrides = {}) {
  return {
    mode: 'replay',
    async generate({ prompt, step, revision }) {
      return {
        text: `# Specification (${step})\n\n## Context\n${prompt}\n\n## Scope\nLimit 500 items with SHA-256 verification.\n\n## Design\n${revision || 'Initial baseline design.'}\n\n## Risks\nPending operational review.\n\n## Acceptance\nVerify 500 and SHA-256.\n`,
        tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: { inputTokens: 120, outputTokens: 80, estimatedCost: 0.002, currency: 'CNY', source: 'handwritten-protocol-fixture' },
      };
    },
    async close() {},
    ...overrides,
  };
}

async function setupApp(t, { provider = createFixtureProvider(), triage = null } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-flywheel-'));
  const app = createApplication({ dataDir, provider, triage });
  await app.listen();
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  async function api(endpoint, { token, method = 'GET', body, rawBody } = {}) {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(app.baseUrl + endpoint, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : (body !== undefined ? JSON.stringify(body) : undefined),
    });
    return { status: response.status, data: await response.json() };
  }
  async function login(username = 'alice') {
    const res = await api('/auth/login', { method: 'POST', body: { username, password: 'local-demo' } });
    assert.equal(res.status, 200);
    return res.data;
  }
  async function createSession(token, name = 'Flywheel test') {
    const res = await api('/sessions', { token, method: 'POST', body: { name } });
    assert.equal(res.status, 201);
    return res.data.id;
  }
  async function waitForTask(token, threadId, taskId, wanted) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const state = await api(`/state?threadId=${encodeURIComponent(threadId)}`, { token });
      const job = state.data.queue.jobs.find((item) => item.id === taskId);
      if (job?.status === wanted) return { job, state: state.data };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for task ${taskId} to reach ${wanted}`);
  }
  return { app, dataDir, api, login, createSession, waitForTask };
}

test('implicit signals (high_revision_count, high_edit_distance, task_failed) enqueue and merge reasons without duplicates', async (t) => {
  const secretToken = 'sk-secret-do-not-persist-1234567890';
  let failNext = false;
  const base = createFixtureProvider();
  const provider = createFixtureProvider({
    async generate(input) {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error(`Upstream error with Bearer ${secretToken}`), { code: 'REPLAY_TAPE_MISSING' });
      }
      return base.generate(input);
    },
  });
  const s = await setupApp(t, { provider });
  const alice = await s.login('alice');
  const admin = await s.login('admin');
  const threadId = await s.createSession(alice.token);

  // 1. Task with 3 revisions -> triggers high_revision_count at step 0 and step 1, then merges high_edit_distance and explicit_negative_feedback on step 1.
  const taskId = 'multi-signal-task';
  await s.api('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: taskId, text: 'Write batch export spec with 500 limit and SHA-256.' } });
  await s.waitForTask(alice.token, threadId, taskId, 'waiting');
  for (let i = 1; i <= 2; i++) {
    await s.api('/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId, text: `Revision pass ${i}` } });
    await s.waitForTask(alice.token, threadId, taskId, 'waiting');
  }
  // Below default threshold (3): queue is still empty.
  assert.equal((await s.api('/admin/queue', { token: admin.token })).data.items.length, 0);

  // 3rd revision reaches threshold 3 -> enqueues step 0.
  await s.api('/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId, text: 'Revision pass 3' } });
  await s.waitForTask(alice.token, threadId, taskId, 'waiting');
  // 4th revision deduplicates on (owner, session, task, step 0).
  await s.api('/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId, text: 'Revision pass 4' } });
  await s.waitForTask(alice.token, threadId, taskId, 'waiting');
  let queue = (await s.api('/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].stepIndex, 0);
  assert.deepEqual(queue[0].reasons, ['high_revision_count']);

  // Confirm to step 1 -> completed with reviseCount=4 -> enqueues step 1 with high_revision_count.
  await s.api('/tasks/confirm', { token: alice.token, method: 'POST', body: { threadId, taskId } });
  const { job: completed } = await s.waitForTask(alice.token, threadId, taskId, 'completed');
  const artifact = completed.artifacts[0];

  // Adopt with heavily rewritten output (normalized edit distance > 0.35) -> merges high_edit_distance into step 1.
  const adopt = await s.api('/tasks/adopt', {
    token: alice.token,
    method: 'POST',
    body: { threadId, taskId, path: artifact.path, sha256: artifact.sha256, editedText: '# Completely rewritten specification\n\nDifferent content.' },
  });
  assert.equal(adopt.status, 200);
  assert.ok(adopt.data.editDistance > 0.35);

  // Explicit negative feedback on step 1 -> merges explicit_negative_feedback onto same step 1 queue item without creating duplicate.
  const feedback = await s.api('/tasks/feedback', {
    token: alice.token,
    method: 'POST',
    body: { threadId, taskId, rating: 'down', text: 'Required heavy rewriting after 4 revisions.' },
  });
  assert.equal(feedback.status, 200);
  assert.equal(feedback.data.queued, true);

  queue = (await s.api('/admin/queue', { token: admin.token })).data.items;
  const step1Items = queue.filter((item) => item.taskId === taskId && item.stepIndex === 1);
  assert.equal(step1Items.length, 1);
  assert.deepEqual(step1Items[0].reasons, ['high_revision_count', 'high_edit_distance', 'explicit_negative_feedback']);
  assert.equal(step1Items[0].text, 'Required heavy rewriting after 4 revisions.');

  // Queue detail endpoint also exposes merged reasons and stepIndex.
  const detail = await s.api(`/admin/queue/${encodeURIComponent(step1Items[0].id)}`, { token: admin.token });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.item.reasons, ['high_revision_count', 'high_edit_distance', 'explicit_negative_feedback']);
  assert.equal(detail.data.item.stepIndex, 1);

  // 2. Terminal failed task enqueues task_failed with sanitized error code only (no raw exception/secret).
  failNext = true;
  await s.api('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: 'failed-task', text: 'Trigger provider failure.' } });
  await s.waitForTask(alice.token, threadId, 'failed-task', 'failed');
  queue = (await s.api('/admin/queue', { token: admin.token })).data.items;
  const failedItem = queue.find((item) => item.taskId === 'failed-task');
  assert.ok(failedItem);
  assert.deepEqual(failedItem.reasons, ['task_failed']);
  assert.equal(failedItem.text, 'Task failed: REPLAY_TAPE_MISSING');
  assert.equal(JSON.stringify(failedItem).includes(secretToken), false);
  const dbBytes = await readFile(path.join(s.dataDir, 'eval-trace.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from(secretToken)), false);
});

test('stratified positive sampling is disabled by default and deterministic when enabled', async (t) => {
  // Default (rate = 0): clean completed tasks do not enter triage.
  const sDefault = await setupApp(t);
  const alice1 = await sDefault.login('alice');
  const admin1 = await sDefault.login('admin');
  const thread1 = await sDefault.createSession(alice1.token);
  await sDefault.api('/messages', { token: alice1.token, method: 'POST', body: { threadId: thread1, clientMessageId: 'clean-1', text: 'Clean task one.' } });
  await sDefault.waitForTask(alice1.token, thread1, 'clean-1', 'waiting');
  await sDefault.api('/tasks/confirm', { token: alice1.token, method: 'POST', body: { threadId: thread1, taskId: 'clean-1' } });
  await sDefault.waitForTask(alice1.token, thread1, 'clean-1', 'completed');
  assert.equal((await sDefault.api('/admin/queue', { token: admin1.token })).data.items.length, 0);

  // Enabled via constructor (rate = 1): clean completed tasks enter triage with stratified_positive_sample.
  const sAlways = await setupApp(t, { triage: { positiveSampleRate: 1 } });
  const alice2 = await sAlways.login('alice');
  const admin2 = await sAlways.login('admin');
  const thread2 = await sAlways.createSession(alice2.token);
  await sAlways.api('/messages', { token: alice2.token, method: 'POST', body: { threadId: thread2, clientMessageId: 'clean-sampled', text: 'Clean sampled task.' } });
  await sAlways.waitForTask(alice2.token, thread2, 'clean-sampled', 'waiting');
  await sAlways.api('/tasks/confirm', { token: alice2.token, method: 'POST', body: { threadId: thread2, taskId: 'clean-sampled' } });
  await sAlways.waitForTask(alice2.token, thread2, 'clean-sampled', 'completed');
  const sampledQueue = (await sAlways.api('/admin/queue', { token: admin2.token })).data.items;
  assert.equal(sampledQueue.length, 1);
  assert.deepEqual(sampledQueue[0].reasons, ['stratified_positive_sample']);

  // Negative signal on step 0 prevents stratified_positive_sample on step 1.
  await sAlways.api('/messages', { token: alice2.token, method: 'POST', body: { threadId: thread2, clientMessageId: 'negative-then-complete', text: 'Task with early down rating.' } });
  await sAlways.waitForTask(alice2.token, thread2, 'negative-then-complete', 'waiting');
  await sAlways.api('/tasks/feedback', { token: alice2.token, method: 'POST', body: { threadId: thread2, taskId: 'negative-then-complete', rating: 'down', text: 'Bad outline' } });
  await sAlways.api('/tasks/confirm', { token: alice2.token, method: 'POST', body: { threadId: thread2, taskId: 'negative-then-complete' } });
  await sAlways.waitForTask(alice2.token, thread2, 'negative-then-complete', 'completed');
  const allItems = (await sAlways.api('/admin/queue', { token: admin2.token })).data.items;
  const negItems = allItems.filter((item) => item.taskId === 'negative-then-complete');
  assert.equal(negItems.length, 1);
  assert.deepEqual(negItems[0].reasons, ['explicit_negative_feedback']);

  // Deterministic partial rate via env var EVAL_POSITIVE_SAMPLE_RATE.
  const prevRate = process.env.EVAL_POSITIVE_SAMPLE_RATE;
  process.env.EVAL_POSITIVE_SAMPLE_RATE = '0.5';
  try {
    const sPartial = await setupApp(t);
    const alice3 = await sPartial.login('alice');
    const admin3 = await sPartial.login('admin');
    const thread3 = await sPartial.createSession(alice3.token);
    const expectedSampled = [];
    for (let i = 0; i < 10; i++) {
      const id = `det-task-${i}`;
      await sPartial.api('/messages', { token: alice3.token, method: 'POST', body: { threadId: thread3, clientMessageId: id, text: `Deterministic sample prompt ${i}` } });
      await sPartial.waitForTask(alice3.token, thread3, id, 'waiting');
      await sPartial.api('/tasks/confirm', { token: alice3.token, method: 'POST', body: { threadId: thread3, taskId: id } });
      await sPartial.waitForTask(alice3.token, thread3, id, 'completed');
      const bucket = createHash('sha256').update(JSON.stringify({
        salt: 'eval-trace-positive-v1',
        stratum: 'default:text-only:direct',
        ownerId: alice3.user.id,
        sessionId: thread3,
        taskId: id,
        stepIndex: 1,
      })).digest().readUInt32BE(0) / 0x100000000;
      if (bucket < 0.5) expectedSampled.push(id);
    }
    const partialItems = (await sPartial.api('/admin/queue', { token: admin3.token })).data.items;
    assert.deepEqual(partialItems.map((item) => item.taskId), expectedSampled);
    for (const item of partialItems) assert.deepEqual(item.reasons, ['stratified_positive_sample']);
  } finally {
    if (prevRate === undefined) delete process.env.EVAL_POSITIVE_SAMPLE_RATE;
    else process.env.EVAL_POSITIVE_SAMPLE_RATE = prevRate;
  }
});

test('POST /admin/dataset/export supports backward-compatible all, regression, calibration, and leakage-free dspy targets', async (t) => {
  const s = await setupApp(t, { triage: { positiveSampleRate: 1 } });
  const alice = await s.login('alice');
  const admin = await s.login('admin');
  const threadId = await s.createSession(alice.token);

  // Create 7 tasks: 5 unique regression tasks + 1 duplicate-prompt regression task + 1 calibration task (plus another calibration task).
  const prompts = [
    { id: 'reg-1', text: 'Spec task alpha: limit 500 and SHA-256.', target: 'regression', tier: 'simple', caseType: 'requirement_acceptance', tags: ['spec', 'alpha'], verdict: 1 },
    { id: 'reg-2', text: 'Spec task beta: limit 500 and SHA-256.', target: 'regression', tier: 'medium', caseType: 'requirement_acceptance', tags: ['spec', 'beta'], verdict: 1 },
    { id: 'reg-3', text: 'Spec task gamma: limit 500 and SHA-256.', target: 'regression', tier: 'complex', caseType: 'redline', tags: ['spec', 'gamma'], verdict: 0 },
    { id: 'reg-4', text: 'Spec task delta: limit 500 and SHA-256.', target: 'regression', tier: 'simple', caseType: 'requirement_acceptance', tags: ['spec', 'delta'], verdict: 1 },
    { id: 'reg-5', text: 'Spec task epsilon: limit 500 and SHA-256.', target: 'regression', tier: 'medium', caseType: 'redline', tags: ['spec', 'epsilon'], verdict: 0 },
    // Whitespace-variant duplicate of reg-1 to prove DSPy content-fingerprint deduplication.
    { id: 'reg-dup', text: 'Spec   task   alpha:   limit 500 and SHA-256.', target: 'regression', tier: 'simple', caseType: 'requirement_acceptance', tags: ['spec'], verdict: 1 },
    { id: 'cal-pos', text: 'Calibration positive prompt: limit 500 and SHA-256.', target: 'calibration', tier: 'medium', caseType: 'requirement_acceptance', tags: ['cal'], verdict: 1 },
    { id: 'cal-neg', text: 'Calibration negative prompt: limit 500 and SHA-256.', target: 'calibration', tier: 'complex', caseType: 'redline', tags: ['cal'], verdict: 0 },
  ];

  for (const item of prompts) {
    await s.api('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: item.id, text: item.text } });
    await s.waitForTask(alice.token, threadId, item.id, 'waiting');
    await s.api('/tasks/confirm', { token: alice.token, method: 'POST', body: { threadId, taskId: item.id } });
    await s.waitForTask(alice.token, threadId, item.id, 'completed');
  }

  const queue = (await s.api('/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, prompts.length);

  for (const item of prompts) {
    const queueRow = queue.find((entry) => entry.taskId === item.id);
    assert.ok(queueRow);
    const body = item.target === 'calibration'
      ? {
        queueId: queueRow.id,
        verdict: item.verdict,
        mode: 'blind',
        targetDataset: 'calibration',
        tier: item.tier,
        caseType: item.caseType,
        tags: item.tags,
        openNote: `Calibration note for ${item.id}`,
        correctedOutput: '# Acceptable Output\n\n500 and SHA-256.',
        assertionSpec: {
          layer: 'L2',
          expectedStatus: 'completed',
          rubric: { id: 'faithfulness-v1', version: '1.0.0', instruction: 'Verify claims stay grounded in source prompt.' },
        },
      }
      : {
        queueId: queueRow.id,
        verdict: item.verdict,
        mode: 'blind',
        targetDataset: 'regression',
        tier: item.tier,
        caseType: item.caseType,
        tags: item.tags,
        openNote: `Regression note for ${item.id}`,
        correctedOutput: '# Acceptable Output\n\n500 and SHA-256.',
        assertionSpec: {
          layer: 'L1',
          expectedStatus: 'completed',
          mustReadSkill: 'spec-writer',
          mustInclude: ['500', 'SHA-256'],
          mustExclude: ['forbidden-claim'],
          checks: [
            { id: 'h1-check', type: 'markdownStructure', requireH1Start: true, requireClosedCodeFences: true },
          ],
        },
      };
    const saved = await s.api('/admin/annotations', { token: admin.token, method: 'POST', body });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
  }

  // 1. Default export (empty body & `{}` & `target: 'all'`) keeps exact legacy shape.
  const defaultEmpty = await s.api('/admin/dataset/export', { token: admin.token, method: 'POST', rawBody: '' });
  assert.equal(defaultEmpty.status, 200);
  assert.equal(defaultEmpty.data.schemaVersion, 1);
  assert.equal(defaultEmpty.data.source, 'reviewed-application-cases');
  assert.equal(defaultEmpty.data.cases.length, prompts.length);
  assert.match(defaultEmpty.data.sha256, /^[a-f0-9]{64}$/);

  const defaultObj = await s.api('/admin/dataset/export', { token: admin.token, method: 'POST', body: {} });
  assert.equal(defaultObj.status, 200);
  assert.equal(defaultObj.data.sha256, defaultEmpty.data.sha256);

  // 2. Regression export passes validateDataset directly and preserves PR #17 checks & slice metadata.
  const regExport = await s.api('/admin/dataset/export', {
    token: admin.token,
    method: 'POST',
    body: { target: 'regression', datasetVersion: '1.2.0' },
  });
  assert.equal(regExport.status, 200);
  assert.equal(regExport.data.target, 'regression');
  assert.equal(regExport.data.cases.length, 6);
  assert.equal(regExport.data.manifest.datasetVersion, '1.2.0');
  assert.equal(regExport.data.manifest.slices.byTier.simple, 3);
  assert.equal(regExport.data.manifest.slices.byCaseType.redline, 2);
  assert.equal(regExport.data.cases[0].l1Assertions.checks[0].type, 'markdownStructure');
  const validatedRegression = validateDataset(regExport.data.cases, { mode: 'fixture' });
  assert.equal(validatedRegression.length, 6);
  assert.equal(validatedRegression[0].tier, 'simple');
  // Live dataset validation must still fail because authenticated-annotation is NOT human-review gold.
  assert.throws(() => validateDataset(regExport.data.cases, { mode: 'live' }), { code: 'EVAL_DATASET_PROVENANCE_REQUIRED' });

  // 3. Calibration export carries inputSha256, candidateSha256, reviewReceipt, honest source, and NEVER bypasses live calibration gate.
  const calExport = await s.api('/admin/dataset/export', {
    token: admin.token,
    method: 'POST',
    body: { target: 'calibration', datasetVersion: '1.2.0' },
  });
  assert.equal(calExport.status, 200);
  assert.equal(calExport.data.target, 'calibration');
  assert.equal(calExport.data.source, 'authenticated-annotation');
  assert.equal(calExport.data.eligibleForLiveCalibration, false);
  assert.equal(calExport.data.requiresIndependentHumanReview, true);
  assert.match(calExport.data.admissionNotice, /human-review/i);
  assert.equal(calExport.data.records.length, 2);
  assert.deepEqual(calExport.data.classBalance, { positive: 1, negative: 1, total: 2, meetsLiveMinimums: false });
  for (const record of calExport.data.records) {
    assert.equal(record.inputSha256, sha256(record.input));
    assert.equal(record.candidateSha256, sha256(record.candidateOutput));
    assert.equal(record.review.source, 'authenticated-annotation');
    assert.equal(record.reviewReceipt.source, 'authenticated-annotation');
    assert.equal(record.review.eligibleForLiveGold, false);
    assert.equal(record.judgment, null);
  }
  // Even if replicated to 50 records with matching judgeFingerprint and live-model judgments, review.source='authenticated-annotation' is rejected specifically by CALIBRATION_LIVE_EVIDENCE_REQUIRED.
  const rubric = { id: 'faithfulness-v1', version: '1.0.0', instruction: 'Verify grounded claims.' };
  const fingerprint = judgeFingerprint({ rubric, model: 'test-judge', modelRevision: 'rev-1' });
  const fakeLiveAttempt = Array.from({ length: 50 }, (_, index) => {
    const inputText = `${calExport.data.records[index % 2].input}-${index}`;
    const candidateText = `${calExport.data.records[index % 2].candidateOutput}-${index}`;
    return {
      ...calExport.data.records[index % 2],
      id: `attempt-${index}`,
      input: inputText,
      candidateOutput: candidateText,
      humanPass: index < 25,
      judgment: {
        pass: index < 25,
        agreement: true,
        source: 'live-model',
        rubricId: rubric.id,
        judgeFingerprint: fingerprint,
        inputSha256: sha256(inputText),
        candidateSha256: sha256(candidateText),
      },
    };
  });
  assert.throws(() => calibrateJudge(fakeLiveAttempt, { rubric, model: 'test-judge', modelRevision: 'rev-1', mode: 'live' }), {
    code: 'CALIBRATION_LIVE_EVIDENCE_REQUIRED',
  });

  // Query param target and error handling on POST /admin/dataset/export.
  const queryReg = await s.api('/admin/dataset/export?target=regression', { token: admin.token, method: 'POST', rawBody: '' });
  assert.equal(queryReg.status, 200);
  assert.equal(queryReg.data.target, 'regression');
  assert.equal((await s.api('/admin/dataset/export', { token: admin.token, method: 'POST', body: { target: 'unknown' } })).status, 400);
  assert.equal((await s.api('/admin/dataset/export?target=regression', { token: admin.token, method: 'POST', body: { target: 'calibration' } })).status, 400);
  assert.equal((await s.api('/admin/dataset/export', { token: admin.token, method: 'POST', body: { target: 'dspy', minPerSplit: 5 } })).status, 409);

  // 4. DSPy export deduplicates normalized content (reg-dup collapsed into reg-1) -> 5 unique cases -> 3/1/1 split passing compile_skill.py --mode validate-only!
  const dspyExport = await s.api('/admin/dataset/export', {
    token: admin.token,
    method: 'POST',
    body: { target: 'dspy', datasetVersion: '1.2.0', ratios: [0.6, 0.2, 0.2] },
  });
  assert.equal(dspyExport.status, 200);
  assert.equal(dspyExport.data.counts.total, 5);
  assert.equal(dspyExport.data.counts.deduplicated, 1);
  assert.equal(dspyExport.data.counts.skipped, 2); // 2 L2-only calibration cases lack mustInclude/mustExclude
  assert.equal(dspyExport.data.counts.train, 3);
  assert.equal(dspyExport.data.counts.val, 1);
  assert.equal(dspyExport.data.counts.holdout, 1);
  assert.equal(dspyExport.data.eligibleForLiveCompile, false);

  // Verify zero cross-split fingerprint overlap.
  const allFingerprints = [
    ...dspyExport.data.splits.train,
    ...dspyExport.data.splits.val,
    ...dspyExport.data.splits.holdout,
  ].map(dspyContentFingerprint);
  assert.equal(new Set(allFingerprints).size, 5);

  // 5. Offline CLI writes files + manifest, validates with loadDataset and Python compile_skill.py --mode validate-only, with zero absolute paths or credentials.
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'eval-dataset-cli-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const rawExportFile = path.join(workDir, 'raw-export.json');
  await writeFile(rawExportFile, JSON.stringify(defaultEmpty.data, null, 2), 'utf8');

  // Validate-only writes no files.
  const validateDir = path.join(workDir, 'should-not-exist');
  const validatedSummary = await runDatasetCli(['--input', rawExportFile, '--target', 'dspy', '--out-dir', validateDir, '--validate-only']);
  assert.equal(validatedSummary.mode, 'validate-only');
  assert.equal(existsSync(validateDir), false);

  // Export regression bundle via CLI and verify loadDataset + manifest file SHA-256.
  const regDir = path.join(workDir, 'reg-out');
  const regCliSummary = await runDatasetCli(['--input', rawExportFile, '--target', 'regression', '--out-dir', regDir, '--dataset-version', '2.0.0']);
  assert.deepEqual(regCliSummary.writtenFiles, ['regression.json', 'dataset-manifest.json']);
  const loadedReg = await loadDataset(path.join(regDir, 'regression.json'), { mode: 'fixture' });
  assert.equal(loadedReg.length, 6);
  const regFileText = await readFile(path.join(regDir, 'regression.json'), 'utf8');
  const regManifest = JSON.parse(await readFile(path.join(regDir, 'dataset-manifest.json'), 'utf8'));
  assert.equal(regManifest.datasetVersion, '2.0.0');
  assert.equal(regManifest.files['regression.json'].sha256, sha256(regFileText));
  assert.equal(JSON.stringify(regManifest).includes(workDir), false);

  // Export DSPy bundle via CLI and verify with Python compile_skill.py --mode validate-only.
  const dspyDir = path.join(workDir, 'dspy-out');
  const dspyCliSummary = await runDatasetCli(['--input', rawExportFile, '--target', 'dspy', '--out-dir', dspyDir, '--dataset-version', '2.0.0']);
  assert.deepEqual(dspyCliSummary.writtenFiles, ['train.jsonl', 'val.jsonl', 'holdout.jsonl', 'dataset-manifest.json']);
  const dspyManifestText = await readFile(path.join(dspyDir, 'dataset-manifest.json'), 'utf8');
  assert.equal(dspyManifestText.includes(workDir), false);
  assert.equal(/\/(?:Users|home)\//.test(dspyManifestText), false);
  assertNoSensitiveLeakage(dspyManifestText);

  const pythonCheck = spawnSync('python3', [
    path.resolve('app/eval/dspy-opt/compile_skill.py'),
    '--mode', 'validate-only',
    '--train', path.join(dspyDir, 'train.jsonl'),
    '--val', path.join(dspyDir, 'val.jsonl'),
    '--holdout', path.join(dspyDir, 'holdout.jsonl'),
  ], { encoding: 'utf8' });
  assert.equal(pythonCheck.status, 0, pythonCheck.stderr);
  const pythonOutput = JSON.parse(pythonCheck.stdout);
  assert.equal(pythonOutput.mode, 'validate-only');
  assert.equal(pythonOutput.modelCalls, 0);
  assert.deepEqual(pythonOutput.counts, { train: 3, val: 1, holdout: 1 });
  assert.equal(pythonOutput.inputFingerprint, dspyExport.data.inputFingerprint);
});

test('dataset exporter rejects insufficient samples for DSPy split and blocks credentials or personal paths', () => {
  const sampleCases = Array.from({ length: 4 }, (_, index) => ({
    id: `small-${index}`,
    targetDataset: 'regression',
    input: { text: `Prompt ${index} with limit 500`, revision: '', attachments: [] },
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustInclude: ['500'] },
  }));
  // 4 unique samples under 60/20/20 gives floor(4*0.2)=0 for val/holdout -> fail closed, never pad!
  assert.throws(() => exportDspySplits(sampleCases, { ratios: [0.6, 0.2, 0.2], minPerSplit: 1 }), {
    code: 'DSPY_SPLIT_SAMPLE_TOO_SMALL',
  });

  // Duplicate inputs collapsed below threshold -> rejected cleanly.
  const duplicateCases = Array.from({ length: 6 }, (_, index) => ({
    id: `dup-${index}`,
    targetDataset: 'regression',
    input: { text: 'Same prompt   repeated  many times', revision: '', attachments: [] },
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustInclude: ['500'] },
  }));
  assert.throws(() => exportDspySplits(duplicateCases), { code: 'DSPY_SPLIT_SAMPLE_TOO_SMALL' });

  // Credential leakage in exported regression/calibration cases is rejected fail-closed.
  const secretCase = [{
    id: 'leak-secret',
    targetDataset: 'regression',
    input: { text: 'Do not leak sk-live-secret-token-1234567890 here', revision: '', attachments: [] },
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustInclude: ['500'] },
  }];
  assert.throws(() => exportRegressionDataset(secretCase), { code: 'EXPORT_CREDENTIAL_DETECTED' });

  // Local personal absolute path leakage is rejected fail-closed.
  const pathCase = [{
    id: 'leak-path',
    targetDataset: 'calibration',
    input: { text: 'Read file at /Users/alice/private/spec.md', revision: '', attachments: [] },
    candidateOutput: '# Output\n\nResult',
    verdict: 1,
  }];
  assert.throws(() => exportCalibrationDataset(pathCase), { code: 'EXPORT_PERSONAL_PATH_DETECTED' });
});

test('triage threshold configuration honors env/constructor overrides, ignores null edit distance, and rejects invalid config', async (t) => {
  const prevRev = process.env.EVAL_TRIAGE_REVISION_THRESHOLD;
  const prevEdit = process.env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD;
  process.env.EVAL_TRIAGE_REVISION_THRESHOLD = '1';
  process.env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD = '0.1';
  try {
    const s = await setupApp(t);
    const alice = await s.login('alice');
    const admin = await s.login('admin');
    const threadId = await s.createSession(alice.token);

    // 1 revision triggers high_revision_count when EVAL_TRIAGE_REVISION_THRESHOLD=1.
    await s.api('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: 'rev-1-task', text: 'Env threshold check.' } });
    await s.waitForTask(alice.token, threadId, 'rev-1-task', 'waiting');
    await s.api('/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId: 'rev-1-task', text: 'One revision.' } });
    await s.waitForTask(alice.token, threadId, 'rev-1-task', 'waiting');
    let items = (await s.api('/admin/queue', { token: admin.token })).data.items;
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].reasons, ['high_revision_count']);

    // Oversized adoption editText returns editDistance: null and must NOT enqueue high_edit_distance.
    await s.api('/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: 'oversize-adopt', text: 'Clean adoption check.' } });
    await s.waitForTask(alice.token, threadId, 'oversize-adopt', 'waiting');
    await s.api('/tasks/confirm', { token: alice.token, method: 'POST', body: { threadId, taskId: 'oversize-adopt' } });
    const { job } = await s.waitForTask(alice.token, threadId, 'oversize-adopt', 'completed');
    const adopt = await s.api('/tasks/adopt', {
      token: alice.token,
      method: 'POST',
      body: { threadId, taskId: 'oversize-adopt', path: job.artifacts[0].path, sha256: job.artifacts[0].sha256, editedText: 'x'.repeat(3000) },
    });
    assert.equal(adopt.status, 200);
    assert.equal(adopt.data.editDistance, null);
    items = (await s.api('/admin/queue', { token: admin.token })).data.items;
    assert.equal(items.some((item) => item.taskId === 'oversize-adopt'), false);
  } finally {
    if (prevRev === undefined) delete process.env.EVAL_TRIAGE_REVISION_THRESHOLD;
    else process.env.EVAL_TRIAGE_REVISION_THRESHOLD = prevRev;
    if (prevEdit === undefined) delete process.env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD;
    else process.env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD = prevEdit;
  }

  // Invalid triage constructor config fails closed before starting.
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eval-invalid-triage-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  assert.throws(() => createApplication({ dataDir: tmpDir, provider: createFixtureProvider(), triage: { positiveSampleRate: 1.5 } }), TypeError);
  assert.throws(() => createApplication({ dataDir: tmpDir, provider: createFixtureProvider(), triage: { revisionThreshold: 0 } }), TypeError);
  assert.throws(() => createApplication({ dataDir: tmpDir, provider: createFixtureProvider(), triage: { editDistanceThreshold: 0 } }), TypeError);
});
