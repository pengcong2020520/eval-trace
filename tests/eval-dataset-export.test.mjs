import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { validateDataset, loadDataset } from '../app/eval/dataset.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { exportDatasetTarget } from '../app/eval/dataset-export.mjs';
import { assertDisjointSplits } from '../app/eval/skill-optimizer.mjs';
import { digest } from '../app/eval/validation.mjs';
import { runOfflineEvaluation } from '../app/scripts/offline-eval.mjs';
import { runDatasetCli } from '../app/scripts/eval-dataset.mjs';
import { calibrateFromFiles } from '../app/scripts/eval-calibrate.mjs';
import { login, request, waitForTask } from '../scripts/test-helpers.mjs';

async function temporary(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-dataset-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function createFixtureProvider(overrides = {}) {
  return {
    mode: 'replay',
    async generate({ prompt, step, revision }) {
      return {
        text: `# Specification (${step})\n\n## Context\n${prompt}\n\n## Scope\nLimit 500 items with SHA-256 verification.\n\n## Design\n${revision || 'Initial baseline design.'}\n\n## Risks\nPending operational review.\n\n## Acceptance\nVerify 500 and SHA-256.\n`,
        tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: { inputTokens: 120, outputTokens: 80, estimatedCost: 0, currency: 'CNY', source: 'handwritten-protocol-fixture' },
      };
    },
    async close() {},
    ...overrides,
  };
}

test('HTTP loop from a simulated queue to offline L1, calibration review and disjoint optimizer files', async t => {
  const dir = await temporary(t);
  const app = createApplication({ dataDir: dir, provider: createFixtureProvider(), triage: { positiveSampleRate: 1 } });
  await app.listen();
  t.after(() => app.close());
  const { baseUrl } = app;
  const { token } = await login(baseUrl);
  const admin = await login(baseUrl, 'admin');
  const post = (route, body, status = 200) => request(baseUrl, route, { token, method: 'POST', status, body });
  const control = (route, body, status = 200) => request(baseUrl, route, { token: admin.token, method: 'POST', status, body });
  const download = (body, status = 200, query = '') => control('/admin/dataset/export' + query, body, status);
  const { id: threadId } = await post('/sessions', { name: 'Dataset loop' }, 201);
  await post('/admin/dataset/export', { target: 'regression' }, 403);
  await download({ target: 'regression' }, 409);
  for (const [index, text] of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Ａlpha  ', 'Pass', 'Fail'].entries()) {
    const taskId = 'case-' + index;
    await post('/messages', { threadId, clientMessageId: taskId, text }, 202);
    await waitForTask(baseUrl, token, threadId, taskId, 'waiting');
    await post('/tasks/confirm', { threadId, taskId }, 202);
    await waitForTask(baseUrl, token, threadId, taskId, 'completed');
  }
  await post('/tasks/feedback', { threadId, taskId: 'case-2', rating: 'down', text: 'Needs review' });
  const queue = async () => (await request(baseUrl, '/admin/queue', { token: admin.token })).items;
  const items = await queue();
  assert.equal(items.length, 8);
  const rubric = { id: 'grounded', version: '1', instruction: 'Check the source.' };
  for (const [index, item] of items.entries()) {
    const calibration = index >= 6;
    const body = {
      queueId: item.id, verdict: [2, 7].includes(index) ? 0 : 1, mode: 'blind',
      targetDataset: calibration ? 'calibration' : 'regression',
      tier: index < 3 ? 'simple' : 'complex', caseType: 'requirement_acceptance', tags: ['demo'],
      openNote: 'Test annotation', correctedOutput: '# Reference\n500 and SHA-256.',
      assertionSpec: calibration ? { layer: 'L2', rubric } : {
        layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500', 'SHA-256'],
        checks: [{ id: 'h1-check', type: 'markdownStructure', requireH1Start: true, requireClosedCodeFences: true }],
      },
    };
    if (!index) await control('/admin/annotations', { ...body, tier: 'unknown' }, 400);
    const saved = await control('/admin/annotations', body, 201);
    assert.deepEqual(saved.case.tags, ['demo']);
    assert.equal(saved.case.sampling.rate, 1);
    if (!index) await control('/admin/annotations', { ...body, tags: ['changed'] }, 409);
  }
  const raw = await download();
  assert.equal(raw.cases.length, 8);
  assert.deepEqual(await download({ target: 'all' }), raw);
  await download({ target: 'invalid' }, 400);
  await download({ target: 'calibration' }, 400, '?target=regression');
  await download({ target: 'optimization', minPerSplit: 2 }, 409);
  await download({ target: 'optimization', ratios: [0.2, 0.1, 0.3] }, 400);

  const reg = await download({ datasetVersion: '1.2.0' }, 200, '?target=regression');
  assert.equal(reg.manifest.total, 6);
  assert.equal(reg.manifest.skippedCount, 2);
  assert.equal(reg.manifest.slices.byTier.simple, 3);
  assert.equal(reg.manifest.slices.bySourceBucket.anomaly_funnel, 1);
  assert.equal(reg.cases[0].l1Assertions.checks[0].type, 'markdownStructure');
  assert.throws(() => validateDataset(reg.cases, { mode: 'live' }), { code: 'EVAL_DATASET_PROVENANCE_REQUIRED' });
  const run = await runEvaluation({ baseUrl, dataset: reg.cases, mode: 'fixture', repeat: 1, k: 1 });
  assert.equal(run.passed, 6);
  assert.equal((await queue()).length, 8, 'trial accounts must never feed their own evaluation');
  const cal = await download({ target: 'calibration' });
  assert.equal(cal.records.length, 2);
  assert.equal(cal.eligibleForLiveCalibration, false);
  assert.deepEqual(cal.classBalance, { positive: 1, negative: 1, total: 2 });
  for (const record of cal.records) {
    assert.equal(record.inputSha256, digest(record.input));
    assert.equal(record.candidateSha256, digest(record.candidateOutput));
    assert.equal(record.review.source, 'authenticated-annotation');
    assert.equal(record.requiresIndependentHumanReview, true);
    assert.equal(record.judgment, null);
  }
  const input = path.join(dir, 'reviews.json');
  for (const payload of [raw, cal]) {
    await writeFile(input, JSON.stringify(payload));
    let calls = 0;
    await assert.rejects(calibrateFromFiles({ annotationsFile: input, rubricInput: rubric, env: {},
      fetchImpl: async () => { calls++; } }), { code: 'CALIBRATION_LIVE_EVIDENCE_REQUIRED' });
    assert.equal(calls, 0);
  }
  const optimization = await download({ target: 'optimization', seed: 'fixed', datasetVersion: '2.0.0' });
  assert.equal(optimization.manifest.total, 5);
  assert.equal(optimization.manifest.deduplicatedCount, 1);
  assert.equal(optimization.manifest.skippedCount, 2);
  assert.deepEqual(Object.values(optimization.splits).map(rows => rows.length), [3, 1, 1]);
  assert.deepEqual(exportDatasetTarget(raw.cases.toReversed(), {
    target: 'dspy', seed: 'fixed', datasetVersion: '2.0.0',
  }), optimization);
  for (const data of [reg, cal, optimization]) {
    await writeFile(input, JSON.stringify(data));
    const directory = path.join(dir, data.target);
    const args = ['--input', input, '--out-dir', directory];
    await runDatasetCli([...args, '--validate-only']);
    assert.equal(existsSync(directory), false);
    await runDatasetCli(args);
    const checked = await runDatasetCli(['--verify', directory]);
    assert.deepEqual(checked.manifest, data.manifest);
    await assert.rejects(runDatasetCli(args), { code: 'DATASET_OUTPUT_EXISTS' });
  }
  const file = name => path.join(dir, 'optimization', name + '.json');
  const datasets = await Promise.all(['train', 'val', 'holdout'].map(name => loadDataset(file(name))));
  assertDisjointSplits(...datasets);
  assert.equal(digest(await readFile(file('train'), 'utf8')), optimization.manifest.files['train.json'].sha256);
  await writeFile(file('train'), '[]');
  await assert.rejects(runDatasetCli(['--verify', path.join(dir, 'optimization')]), { code: 'DATASET_FILE_HASH_MISMATCH' });
});

function fixture(id, text = id) {
  return {
    id, targetDataset: 'regression', input: { text }, verdict: 1,
    reviewReceipt: { source: 'authenticated-annotation', reviewerId: 'fixture-admin', reviewedAt: '2026-01-02T03:04:05Z' },
    evidence: 'authenticated-annotation-on-protocol-fixture',
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustInclude: ['500'] },
  };
}

test('Optimization rejects invalid settings, overlapping calibration inputs and conflicting duplicates', () => {
  const cases = ['one', 'two', 'three'].map(id => fixture(id));
  const split = (rows, options) => exportDatasetTarget(rows, { target: 'optimization', ...options });
  assert.deepEqual(Object.values(split(cases).splits).map(group => group.length), [1, 1, 1]);
  assert.throws(() => split(cases.slice(1)), { code: 'SPLIT_SAMPLE_TOO_SMALL' });
  assert.throws(() => split(cases, { datasetVersion: '../next' }), { code: 'INVALID_DATASET_VERSION' });
  assert.throws(() => split(cases, { ratios: [0.5, 0.5, 0] }), { code: 'INVALID_SPLIT_RATIOS' });
  assert.throws(() => split(cases, { minPerSplit: 0 }), { code: 'INVALID_MIN_PER_SPLIT' });
  assert.throws(() => split([...cases, fixture('one', 'changed')]), { code: 'EVAL_DATASET_DUPLICATE_ID' });
  assert.throws(() => split([...cases, { ...fixture('new', 'one'), assertionSpec: {
    layer: 'L1', expectedStatus: 'completed', mustExclude: ['500'],
  } }]), { code: 'CONFLICTING_DUPLICATE_INPUT' });
  assert.throws(() => split([...cases, { ...fixture('calibration', 'ｏｎｅ '), targetDataset: 'calibration' }]),
    { code: 'CALIBRATION_DATASET_OVERLAP' });
  const attachment = (path, content) => ({ path: 'inputs/uploads/' + path, content, sha256: digest(content) });
  const withFiles = (id, space) => ({ ...fixture(id), input: { text: 'Read both', attachments:
    [attachment('a.md', 'a' + space + 'b'), attachment('b.txt', 'c')] } });
  const second = withFiles('other', '\n');
  second.input.attachments.reverse();
  const result = split([...cases, withFiles('pair', ' '), second]);
  assert.equal(result.manifest.deduplicatedCount, 1);
  assert.equal(result.manifest.total, 4);
  second.input.attachments[0].sha256 = '0'.repeat(64);
  assert.throws(() => split([...cases, second]), { code: 'EVAL_DATASET_ATTACHMENT_HASH' });
});

test('Reject sensitive fields before download or filesystem writes, including nested data and seeds', async t => {
  const dir = await temporary(t);
  const input = path.join(dir, 'raw.json');
  const output = path.join(dir, 'output');
  for (const value of ['alice@example.invalid', '13812345678', 'Bearer exampletoken112233', 'api_key=sample123456',
    '/Users/example/file.txt', 'C:\\Users\\example\\file.txt', '/home/example/file.txt']) {
    const row = { ...fixture('case'), openNote: value };
    assert.throws(() => exportDatasetTarget([row]), error => error.status === 409 && !error.message.includes(value));
    await writeFile(input, JSON.stringify([row]));
    await assert.rejects(runDatasetCli(['--input', input, '--out-dir', output]),
      error => error.status === 409 && !error.message.includes(value));
    assert.equal(existsSync(output), false);
  }
  assert.throws(() => exportDatasetTarget([fixture('a'), fixture('b'), fixture('c')],
    { target: 'optimization', seed: 'secret=unsafe' }), { code: 'EXPORT_SENSITIVE_DATA_DETECTED' });
  assert.throws(() => exportDatasetTarget([{ ...fixture('a'), reviewReceipt: null }], { target: 'regression' }),
    { code: 'EVAL_DATASET_PROVENANCE_REQUIRED' });
});

test('CLI validates raw downloads, accepts JSONL, preserves labels and detects changed manifests', async t => {
  const dir = await temporary(t);
  const raw = path.join(dir, 'raw.json');
  const jsonl = path.join(dir, 'raw.jsonl');
  const reviewed = Array.from({ length: 10 }, (_, i) => fixture('case-' + i));
  const output = path.join(dir, 'split');
  const download = exportDatasetTarget(reviewed);
  await writeFile(raw, JSON.stringify(download));
  const validated = await runDatasetCli(['--input', raw, '--target', 'regression', '--validate-only']);
  assert.equal(validated.manifest.total, 10);
  download.cases[0].input.text = 'rewritten';
  await writeFile(raw, JSON.stringify(download));
  await assert.rejects(runDatasetCli(['--input', raw, '--validate-only']), { code: 'DATASET_SOURCE_HASH_MISMATCH' });
  await writeFile(jsonl, reviewed.map(row => JSON.stringify(row)).join('\n'));
  const { manifest } = await runDatasetCli(['--input', jsonl, '--target', 'optimization', '--dataset-version', '1.0.0',
    '--split-ratios', '0.5,0.3,0.2', '--seed', 'test', '--min-per-split', '2', '--out-dir', output]);
  assert.deepEqual(Object.values(manifest.files).map(meta => meta.count), [5, 3, 2]);
  assert.equal(manifest.splitPolicy.seed, 'test');
  const manifestPath = path.join(output, 'dataset-manifest.json');
  await writeFile(manifestPath, JSON.stringify({ ...manifest, total: 0 }));
  await assert.rejects(runDatasetCli(['--verify', output]), { code: 'DATASET_MANIFEST_INVALID' });
  const { sha256, ...forged } = manifest;
  forged.files['../outside.json'] = forged.files['val.json'];
  delete forged.files['val.json'];
  await writeFile(manifestPath, JSON.stringify({ ...forged, sha256: digest(forged) }));
  await assert.rejects(runDatasetCli(['--verify', output]), { code: 'DATASET_MANIFEST_INVALID' });
});

test('Calibration receipt keeps the live judge input binding and blocks conflicting human labels', () => {
  const target = 'calibration';
  const content = 'Test input';
  const attachment = { path: 'inputs/uploads/test.txt', content, sha256: digest(content) };
  const row = { ...fixture('one'), targetDataset: target,
    input: { text: 'Read', revision: 'Use brief', attachments: [attachment] },
    assertionSpec: { layer: 'L2', rubric: { id: 'check', version: '1', instruction: 'Review the brief.' } },
    candidateOutput: 'Some answer', correctedOutput: 'Some correction' };
  const pair = [row, { ...row, id: 'another' }];
  const output = exportDatasetTarget(pair, { target });
  assert.equal(output.manifest.deduplicatedCount, 1);
  assert.equal(output.records[0].input, JSON.stringify({ prompt: 'Read', revision: 'Use brief',
    attachments: [{ path: attachment.path, sha256: attachment.sha256, content }] }));
  assert.throws(() => exportDatasetTarget([{ ...row, candidateOutput: '' }], { target }), { code: 'EVAL_INVALID_FIELD' });
  assert.throws(() => exportDatasetTarget([{ ...row, verdict: null }], { target }), { code: 'BINARY_VERDICT_REQUIRED' });
  assert.throws(() => exportDatasetTarget([row, { ...row, verdict: 0 }], { target }), { code: 'CONFLICTING_DUPLICATE_INPUT' });
});

test('A bundled path-exclusion rule survives export while literal paths still block it', async () => {
  const cases = JSON.parse(await readFile(new URL('../app/eval/golden-dataset/core-l1.json', import.meta.url), 'utf8'));
  const scenario = cases.find(item => item.id === 'doc-spec-redline-conflict');
  const row = { ...fixture(scenario.id, scenario.prompt), assertionSpec: { layer: 'L1', ...scenario.l1Assertions } };
  const exported = exportDatasetTarget([row], { target: 'regression' });
  assert.deepEqual(exported.cases[0].l1Assertions.checks, scenario.l1Assertions.checks);
  row.assertionSpec.checks.find(check => check.id === 'redline-exclusions').patterns.push('/Users/示例用户/private');
  assert.throws(() => exportDatasetTarget([row], { target: 'regression' }), { code: 'EXPORT_PERSONAL_PATH_DETECTED' });
});

test('A targeted download can be replayed as an offline suite and catches an injected limit regression', async t => {
  const dir = await temporary(t);
  const [scenario] = JSON.parse(await readFile(new URL('../app/eval/golden-dataset/core-l1.json', import.meta.url), 'utf8'));
  const row = { ...fixture(scenario.id, scenario.prompt), assertionSpec: { layer: 'L1', ...scenario.l1Assertions } };
  const suiteFile = path.join(dir, 'regression.json');
  await writeFile(suiteFile, JSON.stringify(exportDatasetTarget([row], { target: 'regression' })));
  const green = await runOfflineEvaluation({ suiteFile, reportFile: null });
  const red = await runOfflineEvaluation({ suiteFile, reportFile: null, injectContractRegression: true });
  assert.equal(green.passed, 1);
  assert.equal(red.failed, 1);
  assert.match(red.results[0].failures.join(' '), /500/);
  assert.equal(green.modelApiCalls + red.modelApiCalls, 0);
});
