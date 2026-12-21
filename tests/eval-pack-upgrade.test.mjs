import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { upgradePacks } from '../app/scripts/eval-pack-upgrade.mjs';
import { buildReplayRequest } from '../app/runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../app/scripts/replay-tap.mjs';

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

test('pack-upgrade CLI runs both role packs through isolated runner, pass^k and four-dimensional Pareto gate', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-upgrade-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  const baselineDir = path.join(root, 'baseline'), candidateDir = path.join(root, 'candidate');
  const prompts = ['Write memo A', 'Write memo B'];
  await pack(baselineDir, 'Baseline role', prompts, ['# A\ngood', '# B\nneeds work']);
  await pack(candidateDir, 'Candidate role', prompts, ['# A\ngood', '# B\ngood']);
  const datasetFile = path.join(root, 'cases.json'), output = path.join(root, 'report.json');
  await writeFile(datasetFile, JSON.stringify(prompts.map((prompt, index) => ({ id: `case-${index}`, prompt,
    l1Assertions: { expectedStatus: 'completed', mustInclude: ['good'] } }))));
  const report = await upgradePacks({ baselineDir, candidateDir, datasetFile, providerName: 'replay', repeat: 2, output,saveDb:path.join(root,'db') });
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
  assert.equal(JSON.parse(await readFile(path.join(root, 'regression.json'), 'utf8')).gate.passed, false);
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
  assert.equal(report.gate.passed, true);
  assert.equal(report.baseline.sampleCount, 4);
  assert.equal(report.candidate.sampleCount, 4);
  assert.equal(report.baseline.passed, 1);
  assert.equal(report.candidate.passed, 4);
});
