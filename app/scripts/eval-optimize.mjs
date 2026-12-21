import { parseArgs } from 'node:util';
import { saveReport } from '../core/cli-store.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDataset } from '../eval/dataset.mjs';
import { assertDisjointSplits, createHttpSkillProposer, optimizeSkill } from '../eval/skill-optimizer.mjs';
import { createBinaryJudge } from '../eval/judge.mjs';
import { validateCalibrationArtifact, validateRubric } from '../eval/calibration.mjs';
import { readFile } from 'node:fs/promises';
import { fail } from '../eval/validation.mjs';

function parseNumericFlag(value, name) {
  if (typeof value !== 'string' || !value.trim()) fail('OPTIMIZER_ARGS_INVALID', `Invalid ${name}`);
  return Number(value);
}

export async function runOptimizeCli(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
    'save-db': { type:'string' },
    'agent-dir': { type: 'string' }, 'skill-id': { type: 'string' }, train: { type: 'string' },
    val: { type: 'string' }, holdout: { type: 'string' }, provider: { type: 'string', default: 'native' },
    'max-rounds': { type: 'string', default: '3' }, candidates: { type: 'string', default: '2' },
    'min-holdout': { type: 'string', default: '0.90' }, 'out-dir': { type: 'string' },
    report: { type: 'string', default: 'artifacts/skill-optimizer.json' },
    rubric: { type: 'string' }, calibration: { type: 'string' },
  } });
  if (positionals.length || !values['agent-dir'] || !values['skill-id'] || !values.train || !values.val || !values.holdout) {
    fail('OPTIMIZER_ARGS_REQUIRED');
  }
  const maxRounds = parseNumericFlag(values['max-rounds'], '--max-rounds');
  const candidatesPerRound = parseNumericFlag(values.candidates, '--candidates');
  const minHoldoutScore = parseNumericFlag(values['min-holdout'], '--min-holdout');
  const [train, val, holdout] = await Promise.all([loadDataset(values.train), loadDataset(values.val), loadDataset(values.holdout)]);
  assertDisjointSplits(train, val, holdout);
  if (Boolean(values.rubric) !== Boolean(values.calibration)) fail('OPTIMIZER_JUDGE_CONFIG_REQUIRED');
  let judge = null, rubric = null, calibration = null;
  if (values.rubric) {
    rubric = validateRubric(JSON.parse(await readFile(values.rubric, 'utf8')));
    calibration = JSON.parse(await readFile(values.calibration, 'utf8'));
    const model = process.env.EVAL_JUDGE_MODEL || process.env.CODEX_MODEL;
    const config = { baseUrl: process.env.EVAL_JUDGE_URL || process.env.AGENT_GATEWAY_URL,
      apiKey: process.env.EVAL_JUDGE_API_KEY || process.env.AGENT_GATEWAY_KEY, model,
      modelRevision: process.env.EVAL_JUDGE_MODEL_REVISION || model,
      revisionPolicy: process.env.EVAL_JUDGE_REVISION_POLICY ||
        (process.env.EVAL_JUDGE_MODEL_REVISION ? 'response-revision' : 'declared-model') };
    validateCalibrationArtifact(calibration, { ...config, rubric, requireLive: true });
    judge = createBinaryJudge(config);
  }
  const proposer = createHttpSkillProposer({ optimizerUrl: process.env.AGENT_GATEWAY_URL,
    optimizerApiKey: process.env.AGENT_GATEWAY_KEY, optimizerModel: process.env.CODEX_MODEL });
  const result = await optimizeSkill({ agentDir: values['agent-dir'], skillId: values['skill-id'], train, val, holdout,
    onHoldout: values['save-db'] ? report => saveReport(values['save-db'],report) : null,
    providerName: values.provider, maxRounds, candidatesPerRound, minHoldoutScore,
    outDir: values['out-dir'], reportPath: values.report, proposeCandidates: proposer, judge, rubric, calibration });
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runOptimizeCli();
    console.log(JSON.stringify({ gate: result.receipt.gate, scores: result.receipt.scores,
      exportedPackDir: result.receipt.exportedPackDir || null }, null, 2));
  } catch (error) {
    console.error(error.code || error.message);
    process.exitCode = 1;
  }
}
