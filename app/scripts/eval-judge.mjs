import { parseArgs } from 'node:util';
import { createBinaryJudge } from '../eval/judge.mjs';
import { readJson, report, liveJudgeConfig, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { input: { type: 'string' }, rubric: { type: 'string' }, calibration: { type: 'string' }, admission: { type: 'string', default: 'release' }, report: { type: 'string', default: 'artifacts/judgment.json' } } });
  const judge = createBinaryJudge(liveJudgeConfig());
  const pair = await readJson(values.input);
  const result = await judge.evaluatePair({ ...pair, rubric: await readJson(values.rubric), calibration: values.calibration ? await readJson(values.calibration) : null, admission: values.admission });
  await report({ layer: 'L2', eligibleForRelease: values.admission === 'release', ...result }, values.report);
  if (!result.pass) process.exitCode = 1;
} catch (error) { cliFailure(error); }
