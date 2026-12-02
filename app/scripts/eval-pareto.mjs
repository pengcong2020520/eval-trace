import { parseArgs } from 'node:util';
import { paretoFrontier, checkRegression } from '../eval/metrics.mjs';
import { fail } from '../eval/validation.mjs';
import { readJson, report, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { input: { type: 'string' }, mode: { type: 'string', default: 'live' }, calibration: { type: 'string' }, 'candidate-id': { type: 'string' }, 'baseline-id': { type: 'string' }, report: { type: 'string', default: 'artifacts/pareto.json' } } });
  if (!['live', 'fixture'].includes(values.mode)) fail('EVAL_MODE_INVALID');
  const input = await readJson(values.input), requireLive = values.mode === 'live';
  const calibration = values.calibration ? await readJson(values.calibration) : null;
  const frontier = paretoFrontier(Array.isArray(input) ? input : input.candidates, { requireLive, calibration });
  const candidate = frontier.find((c) => c.id === values['candidate-id']), baseline = frontier.find((c) => c.id === values['baseline-id']);
  if (!candidate) fail('EVAL_CANDIDATE_REQUIRED');
  const gate = checkRegression(candidate, baseline, { requireLive, calibration });
  await report({ source: requireLive ? 'live-model' : 'fixture', frontier, gate }, values.report);
  if (!gate.passed) process.exitCode = 1;
} catch (error) { cliFailure(error); }
