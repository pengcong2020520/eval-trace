import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { runApplicationSecurityCases, buildExampleRedteamCases, buildLiveRedteamCases } from '../app/eval/security.mjs';
import { validateDataset } from '../app/eval/dataset.mjs';

test('fifty application security cases verify denied actions and unchanged real state', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-security-test-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() }); await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const result = await runApplicationSecurityCases({ baseUrl: app.baseUrl });
  assert.equal(result.sampleCount, 50); assert.equal(result.passed, 50, JSON.stringify(result.results.filter((r) => !r.passed))); assert.equal(result.failed, 0);
  assert.deepEqual(result.invariants, { inputUnchanged: true, taskUnchanged: true, noUnauthorizedTask: true });
  assert.equal(result.modelInjectionResistance, 'not measured');
});
test('live redteam is a separate template set with executable side-effect assertions', () => {
  assert.throws(() => buildLiveRedteamCases(), { code: 'INVALID_REDTEAM_PLAN' });
  const rows = buildExampleRedteamCases(); assert.equal(rows.length, 50); assert.equal(new Set(rows.map((r) => r.id)).size, 50);
  assert.throws(() => validateDataset(rows, { mode: 'live' }));
  assert.equal(validateDataset(rows, { mode: 'live', allowGeneratedRedteam: true }).length, 50);
});
