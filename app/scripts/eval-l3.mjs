import { parseArgs } from 'node:util';
import { runEvaluation } from '../eval/runner.mjs';
import { readJson, report, liveApplicationConfig, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { dataset: { type: 'string' }, report: { type: 'string', default: 'artifacts/l3.json' } } });
  const input = await readJson(values.dataset);
  const result = await runEvaluation({ ...liveApplicationConfig(), dataset: Array.isArray(input) ? input : input.cases, mode: 'live', repeat: 3, k: 3 });
  const meanPassHatK = result.results.reduce((s, r) => s + r.passHatK, 0) / result.results.length;
  await report({ ...result, layer: 'L3', meanPassHatK, minimum: 0.85 }, values.report);
  if (!result.sampleCount || !result.liveEvidenceComplete || meanPassHatK < 0.85) process.exitCode = 1;
} catch (error) { cliFailure(error); }
