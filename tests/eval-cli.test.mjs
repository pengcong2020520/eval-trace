import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

test('opt-in live CLI commands fail when required configuration is missing', () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('EVAL_') || key === 'AGENT_EVAL_RESET_SECRET') delete env[key];
  for (const [file, args] of [
    ['app/scripts/eval-security.mjs', ['--mode', 'live']],
    ['app/scripts/eval-judge.mjs', []],
    ['app/scripts/eval-l3.mjs', ['--dataset', 'app/eval/golden-dataset/core-l1.json']],
    ['app/scripts/eval-runner.mjs', ['--mode', 'live', '--dataset', 'app/eval/golden-dataset/core-l1.json']],
  ]) {
    const result = spawnSync(process.execPath, [file, ...args], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1, file + '\n' + result.stdout + result.stderr); assert.match(result.stderr, /EVAL_|JUDGE_/);
    assert.doesNotMatch(result.stdout, /passed|skipped/i);
  }
});
test('Python validation runs without DSPy or a model and cannot produce a compiled skill', () => {
  const result = spawnSync('python3', ['app/eval/dspy-opt/compile_skill.py', '--mode', 'validate-only', '--train', 'app/eval/dspy-opt/fixtures/train.jsonl', '--val', 'app/eval/dspy-opt/fixtures/val.jsonl', '--holdout', 'app/eval/dspy-opt/fixtures/holdout.jsonl'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); const report = JSON.parse(result.stdout);
  assert.equal(report.modelCalls, 0); assert.equal(report.compiled, false); assert.deepEqual(report.counts, { train: 3, val: 3, holdout: 3 });
  const tests = spawnSync('python3', ['tests/test_dspy_validation.py'], { encoding: 'utf8' });
  assert.equal(tests.status, 0, tests.stderr); assert.match(tests.stderr, /Ran 5 tests/); assert.equal(existsSync('should-not-exist.md'), false);
});
