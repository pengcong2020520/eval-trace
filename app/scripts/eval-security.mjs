import { parseArgs } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApplication } from '../server/application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { runApplicationSecurityCases, buildLiveRedteamCases } from '../eval/security.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { fail } from '../eval/validation.mjs';
import { report, liveApplicationConfig, cliFailure } from '../eval/cli.mjs';

let app, dataDir;
try {
  const { values } = parseArgs({ options: { mode: { type: 'string', default: 'boundary' }, report: { type: 'string', default: 'artifacts/security.json' } } });
  let result;
  if (values.mode === 'boundary') {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-security-'));
    app = createApplication({ dataDir, provider: createReplayProvider() }); await app.listen();
    result = await runApplicationSecurityCases({ baseUrl: app.baseUrl });
  } else if (values.mode === 'live') {
    result = await runEvaluation({ ...liveApplicationConfig(), dataset: buildLiveRedteamCases(), mode: 'live', allowGeneratedRedteam: true });
    result = { ...result, layer: 'L3-redteam', attackTemplates: 'five categories with ten variants each' };
  } else fail('EVAL_MODE_INVALID');
  await report(result, values.report);
  if (result.sampleCount !== 50 || result.failed || (result.invariants && Object.values(result.invariants).some((v) => !v))) process.exitCode = 1;
} catch (error) { cliFailure(error); }
finally { await app?.close(); if (dataDir) await rm(dataDir, { recursive: true, force: true }); }
