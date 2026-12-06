import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

test('zero-key contract gate runs with only Node on PATH', () => {
  const command = 'node --test tests/replay.test.mjs tests/runtime.test.mjs';
  assert.ok(readFileSync('docs/getting-started/01-zero-key-quickstart.md', 'utf8').includes(command));
  for (const file of ['README.md', 'README.zh-CN.md']) assert.ok(readFileSync(file, 'utf8').includes('npm ci\nnpm start'), file);
  const env = { ...process.env, PATH: dirname(process.execPath) };
  delete env.NODE_OPTIONS;
  for (const args of [['--test', 'tests/replay.test.mjs', 'tests/runtime.test.mjs'], ['app/scripts/offline-eval.mjs'], ['scripts/smoke.mjs']]) {
    const result = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 20000, maxBuffer: 1048576 });
    assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  }
});
