import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportDatasetTarget } from '../app/eval/dataset-export.mjs';
import { validateDataset } from '../app/eval/dataset.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { calibrateFromFiles } from '../app/scripts/eval-calibrate.mjs';
import * as compare from '../app/scripts/eval-compare.mjs';
import { runDatasetCli } from '../app/scripts/eval-dataset.mjs';
import { withEvidenceCore } from './evidence-core-support.mjs';
import { liveFixture } from './live-binding-support.mjs';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'eval-trace-cli-evidence-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function exportSnapshot() {
  return withEvidenceCore(async (db, admin) => {
    const ds = await admin('/datasets', { name: 'Synthetic cases', kind: 'regression' });
    const base = '/datasets/' + ds.id;
    await admin(base + '/items', { itemKey: 'city', input: { messages: [
      { role: 'user', content: 'Use River' }, { role: 'assistant', content: 'OK' },
      { role: 'user', content: 'Where?' },
    ] }, assertions: { mustInclude: ['River'] }, expected: { failedOutput: 'Elsewhere', correctedOutput: 'River' } });
    const version = await admin(base + '/versions', {});
    const url = base + '/export?versionId=' + version.id;
    const json = await admin(url), jsonl = await admin(url + '&format=jsonl');
    assert.equal(json.versionId, version.id);
    assert.deepEqual(JSON.parse(jsonl.content), JSON.parse(JSON.stringify(json.items[0])));
    return { json: JSON.stringify(json), jsonl: jsonl.content };
  });
}

for (const ext of ['json', 'jsonl']) {
  for (const [name, flag] of [['eval-dataset', '--input'], ['eval-compare', '--dataset']]) {
    test(name + ' explains how to run a console snapshot (' + ext + ') without writing a conversion', async t => {
      const dir = await temp(t);
      const file = 'snapshot.' + ext;
      await writeFile(join(dir, file), (await exportSnapshot())[ext]);
      const cmd = spawnSync(process.execPath, [join(process.cwd(), 'app/scripts', name + '.mjs'), flag, file], {
        cwd: dir, env: { PATH: process.env.PATH }, encoding: 'utf8',
      });
      assert.equal(cmd.status, 1);
      assert.match(cmd.stderr, /Run experiment/);
      assert.match(cmd.stderr, /versionId/);
      assert.doesNotMatch(cmd.stderr, /River|Where\?/);
      assert.deepEqual(await readdir(dir), [file]);
    });
  }
}

test('adding prompt and id aliases cannot silently strip snapshot history or review requirements', async () => {
  const row = JSON.parse((await exportSnapshot()).jsonl);
  const dataset = [{ ...row, id: row.itemKey, prompt: row.input.messages.at(-1).content }];
  await assert.rejects(compare.compareVariants({ dataset, env: {}, outJson: null, outMd: null,
    providerFactory() { assert.fail('A snapshot must be rejected before provider setup'); } }),
    { code: 'EVAL_CONSOLE_SNAPSHOT' });
});

test('legacy authenticated annotation archives still verify and never qualify as live cases', async t => {
  const dir = await temp(t), input = join(dir, 'archive.json'), output = join(dir, 'verified');
  const archive = exportDatasetTarget([{ id: 'test', targetDataset: 'regression', input: { text: 'Synthetic example' },
    assertionSpec: { layer: 'L1', mustInclude: ['answer'] },
    reviewReceipt: { source: 'authenticated-annotation', reviewerId: 'test', reviewedAt: '2026-01-01T00:00:00Z' } }]);
  await writeFile(input, JSON.stringify(archive));
  const exported = await runDatasetCli(['--input', input, '--out-dir', output]);
  const checked = await runDatasetCli(['--verify', output]);
  assert.deepEqual(checked.manifest, exported.manifest);
  assert.equal(checked.manifest.eligibleForLive, false);
  const { cases } = JSON.parse(await readFile(join(output, 'regression.json')));
  assert.equal(validateDataset(cases)[0].prompt, 'Synthetic example');
  assert.throws(() => validateDataset(cases, { mode: 'live' }), { code: 'EVAL_DATASET_PROVENANCE_REQUIRED' });
  archive.cases[0].input.text = 'changed';
  await writeFile(input, JSON.stringify(archive));
  await assert.rejects(runDatasetCli(['--input', input, '--validate-only']), { code: 'DATASET_SOURCE_HASH_MISMATCH' });
});

// Supply observations to the same scoring and rendering functions used by the CLI.
// All native/judge HTTP responses in this file are synthetic protocol data.
async function comparison(t) {
  const { root, config, fetchImpl, judgeCalls } = await liveFixture(t);
  const dataset = JSON.parse(await readFile(config.datasetPath));
  async function arm(role, variant) {
    const report = await runEvaluation({ ...config.app, dataset, mode: 'live', variant, fetchImpl });
    const rate = report.passed / report.sampleCount;
    return { ...report, role, l1PassRate: rate, passAtK: rate, passAllK: rate,
      cases: report.results, reviseMetrics: { reviseRetentionRate: 1 } };
  }
  const baseline = await arm('baseline', config.baselineVariant);
  const candidate = await arm('candidate', config.candidateVariant);
  const score = (calibrationFile, env = {}) => compare.compareMetrics({
    baseline, candidate, dataset, calibrationFile, env, fetchImpl,
  });
  return { score, judgeCalls, root, config, baseline, candidate };
}

test('no calibration leaves accuracy unknown even for replay with complete timing and cost', async t => {
  const arm = { source: 'fixture', l1PassRate: 1, passAllK: 1, passAtK: 1, sampleCount: 1,
    p95LatencyMs: 10, costPerValid: 0, currency: 'CNY' };
  const { l2, pareto } = await compare.compareMetrics({ env: {},
    baseline: { ...arm, variant: 'a', role: 'baseline' }, candidate: { ...arm, variant: 'b', role: 'candidate' } });
  assert.equal(l2.available, false);
  assert.equal(pareto.available, false);
  assert.ok(pareto.candidates.every(c => c.accuracy === null && c.isFrontier === undefined));
});

test('a calibration file without an available judge produces no L2 rate, delta or frontier', async t => {
  const { root, score, judgeCalls, config, baseline, candidate } = await comparison(t);
  const annotationsFile = join(root, 'samples.json'), outFile = join(root, 'fixture-calibration.json');
  await writeFile(annotationsFile, JSON.stringify(Array.from({ length: 50 }, (_, i) => ({
    id: 'sample-' + i, input: 'input ' + i, candidateOutput: 'output ' + i, humanPass: i < 25, judgePass: i < 25,
  }))));
  await calibrateFromFiles({ annotationsFile, outFile, rubricInput: config.rubricPath, allowFixtures: true, env: {} });
  for (const file of [outFile, config.calibrationPath]) {
    const metrics = await score(file);
    const { l2, pareto, delta } = metrics;
    assert.equal(l2.available, false);
    assert.equal(l2.candidate?.correctedRate ?? null, null);
    assert.equal(l2.baseline?.observedRate ?? null, null);
    assert.equal(delta.calibratedL2, undefined);
    assert.equal(delta.l1PassRate, 0);
    assert.equal(pareto.available, false);
    if (file === config.calibrationPath) assert.deepEqual(pareto.reasonCodes, ['JUDGE_NOT_CONFIGURED']);
    assert.equal(pareto.frontierIds, undefined);
    assert.ok(pareto.candidates.every(c => c.accuracy === null && c.isFrontier === undefined));
    const markdown = compare.renderComparisonMarkdown({ ...metrics, baseline, candidate, datasetCount: 1, repeat: 1 });
    assert.match(markdown, /Calibrated L2\*\*: unavailable/);
    assert.doesNotMatch(markdown, /fixture-calibrated-projection|Dominated by/);
  }
  assert.equal(judgeCalls(), 0);
});

test('validated calibration and two actual protocol ballots enable the CLI comparison', async t => {
  const { config, score, judgeCalls } = await comparison(t);
  const { judge } = config;
  const env = { EVAL_JUDGE_MODEL: judge.model, EVAL_JUDGE_MODEL_REVISION: judge.modelRevision,
    EVAL_JUDGE_URL: judge.baseUrl, EVAL_JUDGE_API_KEY: judge.apiKey };
  const { l2, pareto, delta } = await score(config.calibrationPath, env);
  assert.equal(judgeCalls(), 2);
  assert.equal(l2.source, 'live-model-judge');
  assert.equal(l2.candidate.correctedRate, 1);
  assert.equal(delta.calibratedL2, 0);
  assert.equal(pareto.available, true);
  assert.equal(pareto.frontierIds.length, 2);
  await assert.rejects(score(config.calibrationPath, { ...env, EVAL_JUDGE_MODEL_REVISION: 'other' }),
    { code: 'CALIBRATION_PROVENANCE_MISMATCH' });
  assert.equal(judgeCalls(), 2);
});
