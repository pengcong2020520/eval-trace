import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { comparePackReports, packUpgradeExitCode, renderPackUpgradeMarkdown, upgradePacks } from '../app/scripts/eval-pack-upgrade.mjs';
import { calibrateFromFiles } from '../app/scripts/eval-calibrate.mjs';
import { buildReplayRequest } from '../app/runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../app/scripts/replay-tap.mjs';

// Synthetic annotations and protocol responses only. Exercise the same
// calibration and two-order judge as the CLI without contacting a service.
async function protocolJudge(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-pack-judge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const annotationsFile = path.join(root, 'samples.json'), rubricFile = path.join(root, 'rubric.json');
  const calibrationFile = path.join(root, 'calibration.json'), fixtureFile = path.join(root, 'fixture.json');
  const judgeEnv = { EVAL_JUDGE_MODEL: 'fixture-judge', EVAL_JUDGE_MODEL_REVISION: 'not-a-live-model',
    EVAL_JUDGE_URL: 'http://judge.invalid/v1', EVAL_JUDGE_API_KEY: 'synthetic-protocol-only' };
  await writeFile(rubricFile, JSON.stringify({ id: 'answer', version: '1', instruction: 'Look for the word answer.' }));
  await writeFile(annotationsFile, JSON.stringify(Array.from({ length: 50 }, (_, i) => ({
    id: 'synthetic-' + i, input: 'Prompt ' + i, candidateOutput: i < 25 ? 'answer' : 'incomplete',
    humanPass: i < 25, judgePass: i < 25,
    review: { source: 'human-review', reviewerId: 'synthetic-test', reviewedAt: '2026-01-01T00:00:00Z' },
  }))));
  let calls = 0;
  const judgeFetch = async (url, { body }) => {
    assert.equal(url, judgeEnv.EVAL_JUDGE_URL + '/chat/completions');
    const { A, B } = JSON.parse(JSON.parse(body).messages[0].content);
    const vote = text => ({ pass: text.includes('answer'), evidenceQuotes: [text] });
    return Response.json({ id: 'synthetic-' + ++calls, model: judgeEnv.EVAL_JUDGE_MODEL,
      system_fingerprint: judgeEnv.EVAL_JUDGE_MODEL_REVISION,
      choices: [{ message: { content: JSON.stringify({ A: vote(A), B: vote(B) }) } }] });
  };
  const inputs = { annotationsFile, rubricInput: rubricFile, env: judgeEnv, fetchImpl: judgeFetch };
  await calibrateFromFiles({ ...inputs, outFile: fixtureFile, allowFixtures: true });
  await calibrateFromFiles({ ...inputs, outFile: calibrationFile });
  assert.equal(calls, 100);
  return { fixtureFile, judgeCalls: () => calls - 100, options: { calibrationFile, rubricFile, judgeEnv, judgeFetch } };
}

const sha = (value) => createHash('sha256').update(value).digest('hex');
async function pack(root, role, prompts, outputs) {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'role.md'), role);
  await writeFile(path.join(root, 'agent.json'), JSON.stringify({ schemaVersion: '2.0',
    agent: { id: 'upgrade-writer', name: 'Upgrade writer', version: '1.0.0' }, role: 'role.md', skills: [],
    execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false }, tools: [],
    workflow: { id: 'write', steps: [{ id: 'deliver', confirm: false, writes: ['outputs'], checks: ['file-exists', 'format'] }] },
    scenes: { quality: { maxOutputTokens: 1024 } },
  }));
  const tapeDir = path.join(root, 'replay-tapes'); await mkdir(tapeDir, { recursive: true });
  for (let i = 0; i < prompts.length; i++) {
    const request = await buildReplayRequest({ prompt: prompts[i], step: 'deliver', allowedSteps: ['deliver'], instructions: role, skills: [] });
    const fingerprint = computeRequestFingerprint(request);
    const events = [{ type: 'response.output_text.delta', delta: outputs[i] },
      { type: 'response.completed', response: { status: 'completed', model: 'handwritten-protocol-fixture',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: outputs[i] }] }], protocolEvidence: { tools: [] } } }];
    const bytes = Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
    await writeFile(path.join(tapeDir, `${fingerprint}.json`), JSON.stringify({ schemaVersion: 1, fingerprint, request,
      provenance: { kind: 'handwritten-protocol-fixture', liveModel: false, created: '2026-12-06', purpose: 'Pack-upgrade test fixture.' },
      responseSha256: sha(bytes), chunksBase64: [bytes.toString('base64')] }));
  }
}

test('pack-upgrade keeps complete replay measurements separate from missing semantic accuracy', async () => {
  const arm = { source: 'fixture', passed: 2, sampleCount: 2, results: [{ passHatK: 1 }],
    p95LatencyMs: 12, costPerValid: 0, currency: 'CNY' };
  const report = await comparePackReports(arm, { ...arm, p95LatencyMs: 8 });
  assert.deepEqual(report.metrics.map(row => row.accuracy), [null, null]);
  assert.deepEqual(report.metrics.map(row => row.accuracyBasis), [null, null]);
  assert.deepEqual(report.metrics.map(row => row.passHatK), [1, 1]);
  assert.equal(report.pareto.available, false);
  assert.deepEqual(report.pareto.reasonCodes, ['L2_NOT_CONFIGURED']);
  assert.equal(report.gate.available, false);
  assert.equal(report.gate.passed, false);
  assert.deepEqual(report.gate.reasonCodes, ['L2_NOT_CONFIGURED']);
  assert.equal(report.l1Gate.passed, true);
  const replay = { ...report, provider: 'replay', baseline: arm, candidate: arm, repeat: 2 };
  assert.equal(packUpgradeExitCode(replay), 0);
  assert.match(renderPackUpgradeMarkdown(replay), /Four-dimensional gate: unavailable/);
  for (const [provider, source] of [['native', 'live-model'], ['external', 'external-agent']]) {
    const other = { ...arm, source };
    const comparison = await comparePackReports(other, other);
    assert.equal(comparison.gate.passed, false);
    assert.equal(packUpgradeExitCode({ ...comparison, provider }), 1);
  }
});

test('pack-upgrade retains L1 regression and missing cost reasons without inventing an accuracy regression', async () => {
  const baseline = { source: 'fixture', passed: 2, sampleCount: 2, results: [{ passHatK: 1 }],
    p95LatencyMs: 12, costPerValid: 0, currency: 'CNY' };
  const candidate = { ...baseline, passed: 0, results: [{ passHatK: 0 }], costPerValid: null };
  const { gate, pareto, l1Gate } = await comparePackReports(baseline, candidate);
  assert.deepEqual(l1Gate, { passed: false, reasonCodes: ['L1_COVERAGE_REGRESSED', 'PASS_HAT_K_REGRESSED'] });
  assert.equal(pareto.available, false);
  assert.deepEqual(pareto.reasonCodes, ['L2_NOT_CONFIGURED', 'FOUR_DIMENSION_COST_OR_LATENCY_MISSING']);
  assert.equal(gate.passed, false);
  assert.deepEqual(gate.reasonCodes, [...pareto.reasonCodes, ...l1Gate.reasonCodes]);
  assert.equal(packUpgradeExitCode({ provider: 'replay', gate, l1Gate }), 1);
});

test('pack-upgrade requires calibrated ballots and preserves semantic and cost regression checks', async t => {
  const { judgeCalls, options, fixtureFile } = await protocolJudge(t);
  const dataset = [{ prompt: 'Synthetic question' }];
  const arm = output => ({ source: 'fixture', sampleCount: 1, passed: 1, currency: 'CNY',
    p95LatencyMs: 10, costPerValid: 1, results: [{ passHatK: 1, trials: [{ output }] }] });
  const good = arm('Synthetic answer'), bad = arm('Incomplete');
  await assert.rejects(comparePackReports(good, bad, dataset, { calibrationFile: options.calibrationFile }),
    { code: 'L2_CONFIG_INCOMPLETE' });
  await assert.rejects(comparePackReports(good, bad, dataset, { ...options, calibrationFile: fixtureFile }),
    { code: 'CALIBRATION_LIVE_EVIDENCE_REQUIRED' });
  await assert.rejects(comparePackReports(good, bad, dataset, { ...options,
    judgeEnv: { ...options.judgeEnv, EVAL_JUDGE_MODEL_REVISION: 'other' } }), { code: 'CALIBRATION_PROVENANCE_MISMATCH' });
  assert.equal(judgeCalls(), 0);
  const improved = await comparePackReports(bad, good, dataset, options);
  assert.equal(judgeCalls(), 2);
  assert.deepEqual(improved.metrics.map(row => row.accuracy), [0, 1]);
  assert.deepEqual(improved.pareto.candidates.map(row => row.isFrontier), [false, true]);
  assert.equal(improved.gate.available, true);
  assert.equal(improved.gate.passed, true);
  const report = { ...improved, provider: 'replay', baseline: bad, candidate: good, repeat: 1 };
  assert.equal(packUpgradeExitCode(report), 0);
  assert.match(renderPackUpgradeMarkdown(report), /Calibrated L2 accuracy: 0 → 1/);
  assert.match(renderPackUpgradeMarkdown(report), /Four-dimensional gate: passed/);
  const worse = await comparePackReports(good, bad, dataset, options);
  assert.equal(worse.l1Gate.passed, true);
  assert.equal(worse.gate.passed, false);
  assert.ok(worse.gate.reasonCodes.includes('ACCURACY_REGRESSED'));
  const expensive = await comparePackReports(bad, { ...good, costPerValid: 1.2 }, dataset, options);
  assert.equal(expensive.gate.passed, false);
  assert.deepEqual(expensive.gate.reasonCodes, ['PARETO_REGRESSION']);
  const unpriced = await comparePackReports(bad, { ...good, costPerValid: null }, dataset, options);
  assert.equal(unpriced.pareto.available, false);
  assert.deepEqual(unpriced.gate.reasonCodes, ['FOUR_DIMENSION_COST_OR_LATENCY_MISSING']);
  assert.equal(packUpgradeExitCode({ ...unpriced, provider: 'replay' }), 1);
  assert.equal(judgeCalls(), 8);
});

test('pack-upgrade CLI runs both role packs through isolated runner, pass^k and four-dimensional Pareto gate', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-upgrade-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  const baselineDir = path.join(root, 'baseline'), candidateDir = path.join(root, 'candidate');
  const prompts = ['Write memo A', 'Write memo B'];
  await pack(baselineDir, 'Baseline role', prompts, ['# A\ngood', '# B\nneeds work']);
  await pack(candidateDir, 'Candidate role', prompts, ['# A\ngood answer', '# B\ngood answer']);
  const datasetFile = path.join(root, 'cases.json'), output = path.join(root, 'report.json');
  await writeFile(datasetFile, JSON.stringify(prompts.map((prompt, index) => ({ id: `case-${index}`, prompt,
    l1Assertions: { expectedStatus: 'completed', mustInclude: ['good'] } }))));
  const { judgeCalls, options } = await protocolJudge(t);
  const report = await upgradePacks({ baselineDir, candidateDir, datasetFile, providerName: 'replay', repeat: 2,
    output, saveDb: path.join(root, 'db'), ...options });
  assert.equal(judgeCalls(), 8);
  assert.deepEqual(report.metrics.map(row => row.accuracy), [0, 1]);
  assert.equal(report.savedRuns.baseline.summary.passed,2);
  assert.equal(report.savedRuns.candidate.summary.passed,4);
  assert.equal(report.savedRuns.candidate.summary.samples,4);
  assert.equal(report.baseline.passed, 2); assert.equal(report.candidate.passed, 4);
  assert.equal(report.baseline.results[1].passHatK, 0); assert.equal(report.candidate.results[1].passHatK, 1);
  assert.equal(report.pareto.available, true, JSON.stringify(report.pareto));
  assert.equal(report.pareto.candidates.find((item) => item.id === 'candidate').isFrontier, true);
  assert.equal(report.gate.passed, true, JSON.stringify(report.gate));
  assert.equal(JSON.parse(await readFile(output, 'utf8')).gate.passed, true);
  assert.match(await readFile(path.join(root, 'report.md'), 'utf8'), /pass\^2 gate/);

  await pack(candidateDir, 'Candidate role', prompts, ['# A\nneeds work', '# B\nneeds work']);
  const failed = spawnSync(process.execPath, ['app/scripts/eval-pack-upgrade.mjs', '--baseline-dir', baselineDir,
    '--candidate-dir', candidateDir, '--dataset', datasetFile, '--repeat', '2', '--output', path.join(root, 'regression.json')], { encoding: 'utf8' });
  assert.equal(failed.status, 1, failed.stderr);
  const regression = JSON.parse(await readFile(path.join(root, 'regression.json'), 'utf8'));
  assert.equal(regression.gate.passed, false);
  assert.equal(regression.l1Gate.passed, false);
  assert.deepEqual(regression.l1Gate.reasonCodes, ['L1_COVERAGE_REGRESSED', 'PASS_HAT_K_REGRESSED']);
  assert.ok(!regression.gate.reasonCodes.includes('ACCURACY_REGRESSED'));
});

test('pack-upgrade rejects an empty dataset before starting providers', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-upgrade-empty-')); t.after(() => rm(root, { recursive: true, force: true }));
  const datasetFile = path.join(root, 'empty.json'); await writeFile(datasetFile, '[]');
  await assert.rejects(upgradePacks({ baselineDir: root, candidateDir: root, datasetFile }), { code: 'EVAL_DATASET_EMPTY' });
});

test('pack-upgrade accepts JSONL datasets including showcase-v1-to-v2.jsonl', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-upgrade-jsonl-')); t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'showcase-upgrade.json');
  const result = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-pack-upgrade.mjs',
      '--baseline-dir', 'app/agents/doc-architect@1.0.0',
      '--candidate-dir', 'app/agents/doc-architect@2.0.0',
      '--dataset', 'app/eval/datasets/showcase-v1-to-v2.jsonl',
      '--provider', 'replay',
      '--repeat', '1',
      '--output', output,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.l2.available, false);
  assert.deepEqual(report.metrics.map(row => row.coverage), [0.25, 1]);
  assert.ok(report.metrics.every(row => Number.isFinite(row.p95LatencyMs) && Number.isFinite(row.costPerValid)));
  assert.deepEqual(report.metrics.map(row => row.accuracy), [null, null]);
  assert.deepEqual(report.metrics.map(row => row.accuracyBasis), [null, null]);
  assert.equal(report.pareto.available, false);
  assert.deepEqual(report.pareto.reasonCodes, ['L2_NOT_CONFIGURED']);
  assert.equal(report.pareto.frontierIds, undefined);
  assert.doesNotMatch(JSON.stringify(report), /"isFrontier"|"dominatedBy"|L1-assertion-pass-rate/);
  assert.equal(report.gate.available, false);
  assert.deepEqual(report.gate.reasonCodes, ['L2_NOT_CONFIGURED']);
  assert.equal(report.gate.passed, false);
  assert.deepEqual(JSON.parse(result.stdout).gate, report.gate);
  const markdown = await readFile(path.join(root, 'showcase-upgrade.md'), 'utf8');
  assert.match(markdown, /L1: 1\/4 → 4\/4/);
  assert.match(markdown, /Calibrated L2 accuracy: unavailable/);
  assert.match(markdown, /Pareto frontier: unavailable/);
  assert.match(markdown, /Four-dimensional gate: unavailable/);
  assert.equal(report.l1Gate.passed, true);
  assert.equal(report.baseline.sampleCount, 4);
  assert.equal(report.candidate.sampleCount, 4);
  assert.equal(report.baseline.passed, 1);
  assert.equal(report.candidate.passed, 4);
});
