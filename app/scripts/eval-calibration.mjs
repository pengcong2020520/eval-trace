import { parseArgs } from 'node:util';
import { calibrateJudge } from '../eval/calibration.mjs';
import { readJson, report, cliFailure, liveJudgeConfig } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { mode: { type: 'string', default: 'live' }, input: { type: 'string' }, rubric: { type: 'string' }, model: { type: 'string' }, 'model-revision': { type: 'string' }, report: { type: 'string', default: 'artifacts/calibration.json' } } });
  const artifact = calibrateJudge(await readJson(values.input), { ...liveJudgeConfig(), rubric: await readJson(values.rubric), model: values.model, modelRevision: values['model-revision'], mode: values.mode });
  await report(artifact, values.report);
} catch (error) { cliFailure(error); }
