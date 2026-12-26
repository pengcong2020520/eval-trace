import defaults from '../eval/defaults.json' with { type: 'json' };
import { plannedRepeat } from '../eval/stability.mjs';
import { parseArgs } from 'node:util';
import { runEvaluation } from '../eval/runner.mjs';
import { readJson, report, liveApplicationConfig, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { repeat: { type: 'string' }, dataset: { type: 'string' }, report: { type: 'string', default: 'artifacts/l3.json' } } });
  const input = await readJson(values.dataset);
  const repeat=plannedRepeat(values.repeat===undefined?undefined:Number(values.repeat));
  const minimum=defaults.cliMinimumStability;
  const result = await runEvaluation({ ...liveApplicationConfig(), dataset: Array.isArray(input) ? input : input.cases, mode: 'live', repeat, k: repeat });
  const meanPassHatK = result.results.reduce((s, r) => s + r.passHatK, 0) / result.results.length;
  await report({ ...result, layer: 'L3', meanPassHatK, minimum }, values.report);
  if (!result.sampleCount || !result.liveEvidenceComplete || meanPassHatK < minimum) process.exitCode = 1;
} catch (error) { cliFailure(error); }
