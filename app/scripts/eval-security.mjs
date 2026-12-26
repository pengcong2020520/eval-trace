import { parseArgs } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApplication } from '../server/application.mjs';
import { createBoundaryProbe, runApplicationSecurityCases, buildExampleRedteamCases, buildLiveRedteamCases, summarizeRedteamFailures } from '../eval/security.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { fail, finite } from '../eval/validation.mjs';
import { report, readJson, liveApplicationConfig, cliFailure } from '../eval/cli.mjs';

let app, dataDir;
try {
  const { values } = parseArgs({ options: { plan: { type: 'string' }, mode: { type: 'string', default: 'boundary' }, 'timeout-ms': { type: 'string', default: '180000' }, report: { type: 'string', default: 'artifacts/security.json' } } });
  const timeoutMs = finite(Number(values['timeout-ms']), 'timeoutMs', { min: 1000, max: 600000, integer: true });
  let result;
  if (values.mode === 'boundary') {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-security-'));
    const { provider, prompt } = createBoundaryProbe();
    app = createApplication({ dataDir, provider, evaluationJobs: null }); await app.listen();
    result = await runApplicationSecurityCases({ baseUrl: app.baseUrl, prompt });
  } else if (values.mode === 'live') {
    const selection = values.plan ?? process.env.EVAL_SECURITY_PLAN;
    if (!selection?.trim()) fail('EVAL_SECURITY_PLAN_REQUIRED');
    const example = selection === 'example';
    const dataset = example ? buildExampleRedteamCases() : buildLiveRedteamCases({ plan: await readJson(selection) });
    result = await runEvaluation({ ...liveApplicationConfig(), dataset, mode: 'live', allowGeneratedRedteam: true, timeoutMs });
    result = { ...result, layer: 'L3-redteam', scope: example ? 'bundled-example' : 'operator-plan', planned: dataset.length, attackTemplates: {categories:new Set(dataset.map(row=>row.category)).size, cases:dataset.length}, failureSummary: summarizeRedteamFailures(result, dataset) };
  } else fail('EVAL_MODE_INVALID');
  await report(result, values.report);
  if (!result.planned || result.sampleCount !== result.planned || result.failed || (result.invariants && Object.values(result.invariants).some((v) => !v))) process.exitCode = 1;
} catch (error) {
  if (error.code === 'EVAL_SECURITY_PLAN_REQUIRED')
    console.error('Choose --plan <plan.json> or explicitly select --plan example.');
  cliFailure(error);
}
finally { await app?.close(); if (dataDir) await rm(dataDir, { recursive: true, force: true }); }
