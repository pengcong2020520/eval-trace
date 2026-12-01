import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../server/application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { calibrateJudge } from '../eval/calibration.mjs';
import { exampleCases, exampleRubric, exampleJudge, calibrationFixtureRecords } from '../eval/examples.mjs';
import { report, cliFailure } from '../eval/cli.mjs';

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-example-'));
const app = createApplication({ dataDir, provider: createReplayProvider() });
try {
  await app.listen();
  const workflow = await runEvaluation({ baseUrl: app.baseUrl, dataset: exampleCases, mode: 'fixture', slotPassword: 'local-demo' });
  const calibration = calibrateJudge(calibrationFixtureRecords(), { rubric: exampleRubric, ...exampleJudge, mode: 'fixture' });
  await report({ source: 'fixture', modelApiCalls: 0, workflow, calibration }, 'artifacts/eval-example.json',
    { source: 'fixture', modelApiCalls: 0, workflowPassed: workflow.passed, workflowFailed: workflow.failed,
      fixtureTPR: calibration.tpr, fixtureTNR: calibration.tnr, eligibleForLive: calibration.eligibleForLive });
  if (workflow.failed) process.exitCode = 1;
} catch (error) { cliFailure(error); }
finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
