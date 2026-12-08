import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { MAX_ARTIFACT_PREVIEW_BYTES, MAX_OUTPUT_BYTES } from '../app/server/comparisons.mjs';

async function api(baseUrl, route, { token = null, method = 'GET', body = undefined, rawBody = undefined } = {}) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined || rawBody !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: response.status, ok: response.ok, data };
}

async function login(baseUrl, username, password = 'local-demo') {
  const res = await api(baseUrl, '/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(res.status, 200);
  return res.data.token;
}

async function bootApp(t, dataDir = null) {
  const dir = dataDir || (await mkdtemp(path.join(os.tmpdir(), 'eval-cmp-api-')));
  const provider = createReplayProvider();
  const app = createApplication({ dataDir: dir, provider, evaluationJobs: null });
  await app.listen(0);
  t.after(async () => {
    await app.close();
    if (!dataDir) await rm(dir, { recursive: true, force: true });
  });
  return { app, dir };
}

function sampleComparePayload() {
  const datasetSha256 = 'a'.repeat(64);
  return {
    schemaVersion: 1,
    kind: 'eval-compare',
    agentId: 'feishu-ai-team',
    datasetId: 'feishu-core-6',
    datasetSha256,
    provider: 'external',
    provenance: 'external-agent',
    repeat: 1,
    gitRef: 'be2a922',
    baselineLabel: 'feishu-team v1 (before)',
    candidateLabel: 'feishu-team v2 (after)',
    baseline: {
      variant: 'feishu-ai-team@1.0.0',
      caseCount: 5,
      sampleCount: 5,
      passed: 3,
      failed: 2,
      l1PassRate: 0.6,
      passAllK: 0.6,
      passAtK: 0.6,
      p95LatencyMs: 2400,
      totalInputTokens: 5000,
      totalOutputTokens: 1500,
      totalCost: 0.15,
      costPerValid: 0.05,
      currency: 'CNY',
      reviseMetrics: { reviseRetentionRate: 0.5 },
      cases: [
        {
          id: 'case-passing-a',
          title: 'Passing case A',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1100,
          usage: { inputTokens: 1000, outputTokens: 300, estimatedCost: 0.03, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'c1', label: 'Format ok', pass: true, reason: 'ok' }],
          output: '# Passing A before',
          roleSteps: [{ role: 'product', stage: 'prd', status: 'completed', elapsedMs: 1100, output: 'PRD A' }],
        },
        {
          id: 'case-fixed-b',
          title: 'Fixed case B',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 1800,
          usage: { inputTokens: 1000, outputTokens: 300, estimatedCost: 0.03, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['check no-code-in-note failed'],
          checks: [{ id: 'no-code-in-note', label: 'No function names', pass: false, reason: 'found renderGoal()' }],
          output: '# Walkthrough before: renderGoal() missing empty state',
          roleSteps: [
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 1800, output: 'renderGoal()' },
          ],
        },
        {
          id: 'case-still-fail-c',
          title: 'Still failing case C',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 2400,
          usage: { inputTokens: 1000, outputTokens: 300, estimatedCost: 0.03, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['missing CHK014'],
          checks: [{ id: 'chk014', label: 'CHK014 present', pass: false, reason: 'missing' }],
          output: '# Still failing before',
          roleSteps: [{ role: 'product', stage: 'prd', status: 'completed', elapsedMs: 2400, output: 'PRD C' }],
        },
        {
          id: 'case-regressed-z',
          title: 'Regressed case Z',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1200,
          usage: { inputTokens: 1000, outputTokens: 300, estimatedCost: 0.03, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'theme-tokens', label: 'All 12 tokens', pass: true, reason: 'ok' }],
          output: '# Regressed Z before (valid)',
          roleSteps: [{ role: 'designer', stage: 'design', status: 'completed', elapsedMs: 1200, output: 'Design Z ok' }],
        },
        {
          id: 'case-regressed-a',
          title: 'Regressed case A',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1300,
          usage: { inputTokens: 1000, outputTokens: 300, estimatedCost: 0.03, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'walkthrough-ok', label: 'Walkthrough ok', pass: true, reason: 'ok' }],
          output: '# Regressed A before (valid)',
          roleSteps: [
            { role: 'developer', stage: 'build', status: 'completed', elapsedMs: 700, output: 'Site A ok' },
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 600, output: 'Walkthrough A ok' },
          ],
        },
      ],
    },
    candidate: {
      variant: 'feishu-ai-team@2.0.0',
      caseCount: 5,
      sampleCount: 5,
      passed: 2,
      failed: 3,
      l1PassRate: 0.4,
      passAllK: 0.4,
      passAtK: 0.4,
      p95LatencyMs: 2000,
      totalInputTokens: 4600,
      totalOutputTokens: 1400,
      totalCost: 0.12,
      costPerValid: 0.06,
      currency: 'CNY',
      reviseMetrics: { reviseRetentionRate: 1.0 },
      cases: [
        {
          id: 'case-passing-a',
          title: 'Passing case A',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1000,
          usage: { inputTokens: 900, outputTokens: 280, estimatedCost: 0.024, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'c1', label: 'Format ok', pass: true, reason: 'ok' }],
          output: '# Passing A after',
          roleSteps: [{ role: 'product', stage: 'prd', status: 'completed', elapsedMs: 1000, output: 'PRD A v2' }],
        },
        {
          id: 'case-fixed-b',
          title: 'Fixed case B',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1500,
          usage: { inputTokens: 920, outputTokens: 280, estimatedCost: 0.024, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'no-code-in-note', label: 'No function names', pass: true, reason: 'clean' }],
          output: '# Walkthrough after: user sees empty state prompt',
          roleSteps: [
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 1500, output: 'clean note' },
          ],
        },
        {
          id: 'case-still-fail-c',
          title: 'Still failing case C',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 2000,
          usage: { inputTokens: 920, outputTokens: 280, estimatedCost: 0.024, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['missing CHK014'],
          checks: [{ id: 'chk014', label: 'CHK014 present', pass: false, reason: 'still missing' }],
          output: '# Still failing after',
          roleSteps: [{ role: 'product', stage: 'prd', status: 'completed', elapsedMs: 2000, output: 'PRD C v2' }],
        },
        {
          id: 'case-regressed-z',
          title: 'Regressed case Z',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 1400,
          usage: { inputTokens: 930, outputTokens: 280, estimatedCost: 0.024, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['missing accent token'],
          checks: [{ id: 'theme-tokens', label: 'All 12 tokens', pass: false, reason: '11/12' }],
          output: '# Regressed Z after (broken)',
          roleSteps: [{ role: 'designer', stage: 'design', status: 'completed', elapsedMs: 1400, output: 'Design Z broken' }],
        },
        {
          id: 'case-regressed-a',
          title: 'Regressed case A',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 1600,
          usage: { inputTokens: 930, outputTokens: 280, estimatedCost: 0.024, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['walkthrough contradiction'],
          checks: [{ id: 'walkthrough-ok', label: 'Walkthrough ok', pass: false, reason: 'mismatch' }],
          output: '# Regressed A after (broken)',
          roleSteps: [
            { role: 'developer', stage: 'build', status: 'completed', elapsedMs: 900, output: 'Site A v2' },
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 700, output: 'Walkthrough A broken' },
          ],
        },
      ],
    },
  };
}

test('admin authorization is enforced on all 5 /admin/evals/* comparison endpoints', async (t) => {
  const { app } = await bootApp(t);
  const aliceToken = await login(app.baseUrl, 'alice');

  const endpoints = [
    ['GET', '/admin/evals/runs'],
    ['POST', '/admin/evals/runs/import', { kind: 'eval-run', cases: [] }],
    ['GET', '/admin/evals/compare?baselineRunId=a&candidateRunId=b'],
    ['GET', '/admin/evals/compare/case?baselineRunId=a&candidateRunId=b&caseId=c'],
    ['POST', '/admin/evals/compare/review', { baselineRunId: 'a', candidateRunId: 'b', caseId: 'c', decision: 'same', note: 'ok' }],
  ];

  for (const [method, route, body] of endpoints) {
    const unauth = await api(app.baseUrl, route, { method, body });
    assert.equal(unauth.status, 401, `expected 401 for unauthenticated ${method} ${route}`);

    const nonAdmin = await api(app.baseUrl, route, { method, token: aliceToken, body });
    assert.equal(nonAdmin.status, 403, `expected 403 for non-admin ${method} ${route}`);
    assert.equal(nonAdmin.data.code, 'ADMIN_REQUIRED');
  }
});

test('import supports eval-compare and eval-run, rejects >8MiB payloads, redacts secrets, and bounds output/preview sizes', async (t) => {
  const { app, dir } = await bootApp(t);
  const adminToken = await login(app.baseUrl, 'admin');

  // 1. Oversized payload (> 8 MiB) must be rejected cleanly with 413
  const hugeString = 'x'.repeat(8 * 1024 * 1024 + 4096);
  const oversized = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    rawBody: `{"kind":"eval-run","variant":"big@1.0.0","cases":[{"id":"c1","passed":true,"output":"${hugeString}"}]}`,
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.data.code, 'BODY_TOO_LARGE');

  // 2. Import eval-compare with secrets and oversized output / roleStep.output / artifact.preview
  const secretKey = 'sk-testsecretkey1234567890';
  const longCaseOutput = `Bearer ${secretKey}\n` + 'A'.repeat(MAX_OUTPUT_BYTES + 2048);
  const longStepOutput = `api_key="${secretKey}"\n` + 'B'.repeat(MAX_OUTPUT_BYTES + 4096);
  const longPreview = `owner@example.com\n` + 'C'.repeat(MAX_ARTIFACT_PREVIEW_BYTES + 2048);

  const comparePayload = sampleComparePayload();
  comparePayload.baselineLabel = `baseline with ${secretKey}`;
  comparePayload.baseline.cases[0].output = longCaseOutput;
  comparePayload.baseline.cases[0].roleSteps[0].output = longStepOutput;
  comparePayload.baseline.cases[0].roleSteps[0].artifacts = [
    { path: 'docs/prd.md', sha256: 'b'.repeat(64), preview: longPreview },
  ];

  const importedCompare = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    body: comparePayload,
  });
  assert.equal(importedCompare.status, 201);
  assert.equal(importedCompare.data.kind, 'eval-compare');
  assert.ok(importedCompare.data.baselineRunId);
  assert.ok(importedCompare.data.candidateRunId);
  assert.notEqual(importedCompare.data.baselineRunId, importedCompare.data.candidateRunId);

  // 3. Import single eval-run snapshot
  const importedSingle = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    body: {
      kind: 'eval-run',
      agentId: 'doc-architect',
      variant: 'doc-architect@2.0.0',
      label: 'doc-architect single snapshot',
      provider: 'replay',
      provenance: 'replay-fixture',
      datasetId: 'core-l1',
      datasetSha256: 'd'.repeat(64),
      repeatK: 1,
      cases: [
        {
          id: 'case-passing-a',
          title: 'Single run case',
          passed: true,
          passAllK: 1,
          elapsedMs: 90,
          usage: { inputTokens: 200, outputTokens: 100, estimatedCost: 0.001, currency: 'CNY' },
          output: '# Single output',
          checks: [{ id: 'c1', pass: true, reason: 'ok' }],
          failures: [],
        },
      ],
    },
  });
  assert.equal(importedSingle.status, 201);
  assert.equal(importedSingle.data.kind, 'eval-run');
  assert.ok(importedSingle.data.runId);

  // 4. List runs omits heavy cases_json and supports agentId & datasetSha256 filters
  const allRuns = await api(app.baseUrl, '/admin/evals/runs', { token: adminToken });
  assert.equal(allRuns.status, 200);
  assert.equal(allRuns.data.runs.length, 3);
  for (const run of allRuns.data.runs) {
    assert.equal('cases' in run, false);
    assert.equal('cases_json' in run, false);
  }

  const filteredByAgent = await api(app.baseUrl, '/admin/evals/runs?agentId=feishu-ai-team', { token: adminToken });
  assert.equal(filteredByAgent.status, 200);
  assert.equal(filteredByAgent.data.runs.length, 2);

  const filteredBySha = await api(app.baseUrl, `/admin/evals/runs?datasetSha256=${'d'.repeat(64)}`, { token: adminToken });
  assert.equal(filteredBySha.status, 200);
  assert.equal(filteredBySha.data.runs.length, 1);
  assert.equal(filteredBySha.data.runs[0].id, importedSingle.data.runId);

  // 5. Verify bounded truncation + secret redaction via case detail AND directly in SQLite
  const detail = await api(
    app.baseUrl,
    `/admin/evals/compare/case?baselineRunId=${encodeURIComponent(importedCompare.data.baselineRunId)}&candidateRunId=${encodeURIComponent(importedCompare.data.candidateRunId)}&caseId=case-passing-a`,
    { token: adminToken },
  );
  assert.equal(detail.status, 200);
  assert.equal(detail.data.before.truncated, true);
  assert.ok(Buffer.byteLength(detail.data.before.output, 'utf8') <= MAX_OUTPUT_BYTES);
  assert.equal(detail.data.before.output.includes(secretKey), false);
  assert.equal(detail.data.before.output.includes('[REDACTED]'), true);

  const beforeStep = detail.data.before.roleSteps[0];
  assert.equal(beforeStep.truncated, true);
  assert.ok(Buffer.byteLength(beforeStep.output, 'utf8') <= MAX_OUTPUT_BYTES);
  assert.equal(beforeStep.output.includes(secretKey), false);
  assert.equal(beforeStep.output.includes('[REDACTED]'), true);

  const beforeArtifact = beforeStep.artifacts[0];
  assert.equal(beforeArtifact.truncated, true);
  assert.ok(Buffer.byteLength(beforeArtifact.preview, 'utf8') <= MAX_ARTIFACT_PREVIEW_BYTES);
  assert.equal(beforeArtifact.preview.includes('owner@example.com'), false);
  assert.equal(beforeArtifact.preview.includes('[REDACTED]'), true);

  // Inspect raw SQLite row to confirm no secrets were persisted
  const rawDb = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'), { readOnly: true });
  try {
    const rawRow = rawDb
      .prepare('SELECT label, cases_json FROM eval_run_records WHERE id=?')
      .get(importedCompare.data.baselineRunId);
    assert.equal(rawRow.label.includes(secretKey), false);
    assert.equal(rawRow.label.includes('[REDACTED]'), true);
    assert.equal(rawRow.cases_json.includes(secretKey), false);
    assert.equal(rawRow.cases_json.includes('owner@example.com'), false);
  } finally {
    rawDb.close();
  }
});

test('pair comparison computes attention order, kpiDelta, compatibility warnings, bucket/role filters, and case drill-down', async (t) => {
  const { app } = await bootApp(t);
  const adminToken = await login(app.baseUrl, 'admin');

  const imported = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    body: sampleComparePayload(),
  });
  assert.equal(imported.status, 201);
  const { baselineRunId, candidateRunId } = imported.data;

  // Full pair comparison
  const cmp = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}`,
    { token: adminToken },
  );
  assert.equal(cmp.status, 200);
  assert.deepEqual(cmp.data.compatibility, {
    sameDataset: true,
    sharedCount: 5,
    baselineOnlyIds: [],
    candidateOnlyIds: [],
    provenanceMismatch: false,
  });
  assert.deepEqual(cmp.data.counts, {
    all: 5,
    regressed: 2,
    stillFailing: 1,
    fixed: 1,
    passing: 1,
  });

  // Strict attention order: regressed (tie-break by id) -> stillFailing -> fixed -> passing
  assert.deepEqual(
    cmp.data.cases.map((c) => [c.id, c.bucket]),
    [
      ['case-regressed-a', 'regressed'],
      ['case-regressed-z', 'regressed'],
      ['case-still-fail-c', 'stillFailing'],
      ['case-fixed-b', 'fixed'],
      ['case-passing-a', 'passing'],
    ],
  );

  // KPI Delta accuracy
  assert.ok(Math.abs(cmp.data.kpiDelta.l1PassRate.delta - -0.2) < 1e-9);
  assert.ok(Math.abs(cmp.data.kpiDelta.passAllK.delta - -0.2) < 1e-9);
  assert.ok(Math.abs(cmp.data.kpiDelta.reviseRetentionRate.delta - 0.5) < 1e-9);
  assert.equal(cmp.data.kpiDelta.p95LatencyMs.before, 2400);
  assert.equal(cmp.data.kpiDelta.p95LatencyMs.after, 2000);
  assert.equal(cmp.data.kpiDelta.p95LatencyMs.delta, -400);
  assert.equal(cmp.data.kpiDelta.totalInputTokens.delta, -400);
  assert.equal(cmp.data.kpiDelta.totalOutputTokens.delta, -100);
  assert.ok(Math.abs(cmp.data.kpiDelta.totalCost.delta - -0.03) < 1e-9);
  assert.ok(Math.abs(cmp.data.kpiDelta.costPerValid.delta - 0.01) < 1e-9);
  assert.deepEqual(cmp.data.kpiDelta.currency, { before: 'CNY', after: 'CNY', delta: null });

  // Bucket filter
  const onlyFixed = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}&bucket=fixed`,
    { token: adminToken },
  );
  assert.equal(onlyFixed.status, 200);
  assert.deepEqual(onlyFixed.data.cases.map((c) => c.id), ['case-fixed-b']);
  assert.equal(onlyFixed.data.counts.all, 5);

  // Role filter
  const onlyWalkthrough = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}&role=walkthrough`,
    { token: adminToken },
  );
  assert.equal(onlyWalkthrough.status, 200);
  assert.deepEqual(
    onlyWalkthrough.data.cases.map((c) => [c.id, c.bucket]),
    [
      ['case-regressed-a', 'regressed'],
      ['case-fixed-b', 'fixed'],
    ],
  );
  assert.deepEqual(onlyWalkthrough.data.counts, {
    all: 2,
    regressed: 1,
    stillFailing: 0,
    fixed: 1,
    passing: 0,
  });

  // Case drill-down returns full left/right payloads
  const detail = await api(
    app.baseUrl,
    `/admin/evals/compare/case?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}&caseId=case-fixed-b`,
    { token: adminToken },
  );
  assert.equal(detail.status, 200);
  assert.equal(detail.data.bucket, 'fixed');
  assert.equal(detail.data.before.output, '# Walkthrough before: renderGoal() missing empty state');
  assert.equal(detail.data.after.output, '# Walkthrough after: user sees empty state prompt');
  assert.equal(detail.data.before.checks[0].pass, false);
  assert.equal(detail.data.after.checks[0].pass, true);
  assert.deepEqual(detail.data.before.failures, ['check no-code-in-note failed']);
  assert.deepEqual(detail.data.after.failures, []);
  assert.equal(detail.data.before.roleSteps[0].role, 'walkthrough');
  assert.equal(detail.data.after.roleSteps[0].role, 'walkthrough');
  assert.deepEqual(detail.data.reviews, []);

  // Compatibility warnings: mismatched dataset + provenanceMismatch
  const mismatchedRun = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    body: {
      kind: 'eval-run',
      agentId: 'feishu-ai-team',
      variant: 'feishu-ai-team@replay',
      provider: 'replay',
      provenance: 'replay-fixture',
      datasetSha256: 'e'.repeat(64),
      cases: [
        { id: 'case-passing-a', passed: true, passAllK: 1, output: 'ok', checks: [], failures: [] },
        { id: 'case-extra-only', passed: true, passAllK: 1, output: 'extra', checks: [], failures: [] },
      ],
    },
  });
  assert.equal(mismatchedRun.status, 201);

  const mismatchCmp = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(mismatchedRun.data.runId)}`,
    { token: adminToken },
  );
  assert.equal(mismatchCmp.status, 200);
  assert.equal(mismatchCmp.data.compatibility.sameDataset, false);
  assert.equal(mismatchCmp.data.compatibility.provenanceMismatch, true);
  assert.equal(mismatchCmp.data.compatibility.sharedCount, 1);
  assert.deepEqual(mismatchCmp.data.compatibility.candidateOnlyIds, ['case-extra-only']);
  assert.equal(mismatchCmp.data.compatibility.baselineOnlyIds.length, 4);
});

test('POST /admin/evals/compare/review upserts review, atomically enqueues triage with comparison context, and supports annotation promotion', async (t) => {
  const { app, dir } = await bootApp(t);
  const adminToken = await login(app.baseUrl, 'admin');

  const imported = await api(app.baseUrl, '/admin/evals/runs/import', {
    method: 'POST',
    token: adminToken,
    body: sampleComparePayload(),
  });
  const { baselineRunId, candidateRunId } = imported.data;

  // Save review with enqueueTriage: true and a secret inside note to verify redaction
  const secretInNote = 'sk-reviewsecret9876543210';
  const saved = await api(app.baseUrl, '/admin/evals/compare/review', {
    method: 'POST',
    token: adminToken,
    body: {
      baselineRunId,
      candidateRunId,
      caseId: 'case-regressed-a',
      roleScope: 'walkthrough',
      decision: 'regressed',
      primaryFailure: 'F2',
      note: `Walkthrough contradicted screen mark; leaked ${secretInNote}`,
      enqueueTriage: true,
    },
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.data.review.decision, 'regressed');
  assert.equal(saved.data.review.primaryFailure, 'F2');
  assert.equal(saved.data.review.roleScope, 'walkthrough');
  assert.equal(saved.data.review.note.includes(secretInNote), false);
  assert.equal(saved.data.review.note.includes('[REDACTED]'), true);
  assert.ok(saved.data.review.linkedQueueId);
  assert.equal(saved.data.triage.sourceBucket, 'comparison_review');
  assert.deepEqual(saved.data.triage.reasons, ['comparison_regressed']);

  const queueId = saved.data.review.linkedQueueId;

  // Update same review (upsert, no duplicate review or triage row)
  const updated = await api(app.baseUrl, '/admin/evals/compare/review', {
    method: 'POST',
    token: adminToken,
    body: {
      baselineRunId,
      candidateRunId,
      caseId: 'case-regressed-a',
      roleScope: 'walkthrough',
      decision: 'needs_work',
      primaryFailure: 'F3',
      note: 'Updated review note for walkthrough regression.',
      enqueueTriage: true,
    },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.review.id, saved.data.review.id);
  assert.equal(updated.data.review.linkedQueueId, queueId);
  assert.equal(updated.data.review.decision, 'needs_work');
  assert.deepEqual(updated.data.triage.reasons, ['comparison_needs_work']);

  // Verify GET /admin/queue includes the item
  const queueList = await api(app.baseUrl, '/admin/queue', { token: adminToken });
  assert.equal(queueList.status, 200);
  const queuedItem = queueList.data.items.find((item) => item.id === queueId);
  assert.ok(queuedItem);
  assert.equal(queuedItem.sourceBucket, 'comparison_review');
  assert.deepEqual(queuedItem.reasons, ['comparison_needs_work']);

  // Verify GET /admin/queue/:id surfaces rich comparison context
  const queueDetail = await api(app.baseUrl, `/admin/queue/${encodeURIComponent(queueId)}`, { token: adminToken });
  assert.equal(queueDetail.status, 200);
  assert.equal(queueDetail.data.item.sourceBucket, 'comparison_review');
  assert.ok(queueDetail.data.item.comparison);
  assert.equal(queueDetail.data.item.comparison.baselineRunId, baselineRunId);
  assert.equal(queueDetail.data.item.comparison.candidateRunId, candidateRunId);
  assert.equal(queueDetail.data.item.comparison.caseId, 'case-regressed-a');
  assert.equal(queueDetail.data.item.comparison.roleScope, 'walkthrough');
  assert.equal(queueDetail.data.item.comparison.decision, 'needs_work');
  assert.equal(queueDetail.data.item.comparison.before.output, '# Regressed A before (valid)');
  assert.equal(queueDetail.data.item.comparison.after.output, '# Regressed A after (broken)');

  // Verify GET /admin/evals/compare attaches saved review badge
  const cmpAfter = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}`,
    { token: adminToken },
  );
  const regressedCase = cmpAfter.data.cases.find((c) => c.id === 'case-regressed-a');
  assert.ok(regressedCase.review);
  assert.equal(regressedCase.review.decision, 'needs_work');
  assert.equal(regressedCase.review.linkedQueueId, queueId);

  // Verify POST /admin/annotations works on comparison_review queue item and updates linked_case_id
  const annotated = await api(app.baseUrl, '/admin/annotations', {
    method: 'POST',
    token: adminToken,
    body: {
      queueId,
      mode: 'convergent',
      verdict: 0,
      primaryFailure: 'F3',
      openNote: 'Promoted from comparison review into regression suite.',
      correctedOutput: '# Regressed A corrected walkthrough output',
      assertionSpec: {
        layer: 'L1',
        expectedStatus: 'completed',
        mustInclude: ['Regressed A corrected'],
      },
    },
  });
  assert.equal(annotated.status, 201);
  const promotedCaseId = annotated.data.case.id;

  const caseDetailAfter = await api(
    app.baseUrl,
    `/admin/evals/compare/case?baselineRunId=${encodeURIComponent(baselineRunId)}&candidateRunId=${encodeURIComponent(candidateRunId)}&caseId=case-regressed-a`,
    { token: adminToken },
  );
  assert.equal(caseDetailAfter.data.reviews[0].linkedCaseId, promotedCaseId);

  // Verify platform_audit logged comparison_review_saved
  const rawDb = new DatabaseSync(path.join(dir, 'eval-trace.sqlite'), { readOnly: true });
  try {
    const audits = rawDb
      .prepare("SELECT action, payload FROM platform_audit WHERE action='comparison_review_saved'")
      .all();
    assert.equal(audits.length, 2);
  } finally {
    rawDb.close();
  }
});

test('CLI eval-compare.mjs --save-db persists baseline & candidate (and --single) directly into SQLite for admin APIs', async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eval-cmp-cli-db-'));
  t.after(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const outJson = path.join(tmpDir, 'compare.json');
  const outMd = path.join(tmpDir, 'compare.md');

  // 1. Paired CLI run with --save-db, --baseline-label, --candidate-label, --git-ref
  const cli = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--baseline', 'doc-architect@1.0.0',
      '--candidate', 'doc-architect@2.0.0',
      '--repeat', '1',
      '--out-json', outJson,
      '--out-md', outMd,
      '--save-db', tmpDir,
      '--baseline-label', 'CLI Baseline v1',
      '--candidate-label', 'CLI Candidate v2',
      '--git-ref', 'abc1234',
    ],
    { encoding: 'utf8', timeout: 60000 },
  );
  assert.equal(cli.status, 0, `CLI failed: ${cli.stderr}`);
  const stdoutData = JSON.parse(cli.stdout);
  assert.ok(stdoutData.savedRuns?.baselineRunId);
  assert.ok(stdoutData.savedRuns?.candidateRunId);

  // 2. Single CLI run with --single --save-db
  const singleJson = path.join(tmpDir, 'single.json');
  const singleMd = path.join(tmpDir, 'single.md');
  const cliSingle = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--baseline', 'doc-architect@2.0.0',
      '--repeat', '1',
      '--single',
      '--out-json', singleJson,
      '--out-md', singleMd,
      '--save-db', tmpDir,
      '--baseline-label', 'CLI Single Snapshot',
      '--git-ref', 'def5678',
    ],
    { encoding: 'utf8', timeout: 60000 },
  );
  assert.equal(cliSingle.status, 0, `Single CLI failed: ${cliSingle.stderr}`);
  const singleOut = JSON.parse(cliSingle.stdout);
  assert.ok(singleOut.savedRuns?.runId);

  // 3. Boot application against the same tmpDir and read via admin HTTP APIs
  const { app } = await bootApp(t, tmpDir);
  const adminToken = await login(app.baseUrl, 'admin');

  const runsRes = await api(app.baseUrl, '/admin/evals/runs', { token: adminToken });
  assert.equal(runsRes.status, 200);
  assert.equal(runsRes.data.runs.length, 3);
  const labels = new Set(runsRes.data.runs.map((r) => r.label));
  assert.ok(labels.has('CLI Baseline v1'));
  assert.ok(labels.has('CLI Candidate v2'));
  assert.ok(labels.has('CLI Single Snapshot'));

  const baseRun = runsRes.data.runs.find((r) => r.id === stdoutData.savedRuns.baselineRunId);
  const candRun = runsRes.data.runs.find((r) => r.id === stdoutData.savedRuns.candidateRunId);
  assert.equal(baseRun.gitRef, 'abc1234');
  assert.equal(candRun.gitRef, 'abc1234');
  assert.equal(baseRun.agentId, 'doc-architect');
  assert.ok(Number.isFinite(baseRun.summary.totalInputTokens));
  assert.ok(Number.isFinite(baseRun.summary.totalOutputTokens));

  const cmpRes = await api(
    app.baseUrl,
    `/admin/evals/compare?baselineRunId=${encodeURIComponent(baseRun.id)}&candidateRunId=${encodeURIComponent(candRun.id)}`,
    { token: adminToken },
  );
  assert.equal(cmpRes.status, 200);
  assert.equal(cmpRes.data.compatibility.sameDataset, true);
  assert.equal(cmpRes.data.compatibility.provenanceMismatch, false);
  assert.ok(cmpRes.data.cases.length > 0);

  const firstCaseId = cmpRes.data.cases[0].id;
  const caseDetail = await api(
    app.baseUrl,
    `/admin/evals/compare/case?baselineRunId=${encodeURIComponent(baseRun.id)}&candidateRunId=${encodeURIComponent(candRun.id)}&caseId=${encodeURIComponent(firstCaseId)}`,
    { token: adminToken },
  );
  assert.equal(caseDetail.status, 200);
  assert.ok(typeof caseDetail.data.before.output === 'string' && caseDetail.data.before.output.length > 0);
  assert.ok(typeof caseDetail.data.after.output === 'string' && caseDetail.data.after.output.length > 0);
  assert.ok(Array.isArray(caseDetail.data.before.checks));
  assert.ok(Array.isArray(caseDetail.data.before.failures));
  assert.ok(Number.isFinite(caseDetail.data.before.elapsedMs));
});
