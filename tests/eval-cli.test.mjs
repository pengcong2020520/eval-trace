import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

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
