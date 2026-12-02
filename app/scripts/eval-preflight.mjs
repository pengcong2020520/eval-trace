import { parseArgs } from 'node:util';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createLiveEvaluationRunner } from '../server/live-evaluation.mjs';
import { liveEvaluationConfig } from '../server/live-evaluation-config.mjs';
import { report, cliFailure } from '../eval/cli.mjs';

try {
  const { values } = parseArgs({ options: { report: { type: 'string', default: 'artifacts/evaluation-preflight.json' } } });
  const config = liveEvaluationConfig({ catalogue: loadVersionedCatalogue() });
  // No execute call, model catalog lookup, login, or bootstrap of the native runtime.
  const runner = createLiveEvaluationRunner({ config, fetchImpl() { throw new Error('Preflight cannot use the network'); } });
  const stages = Object.fromEntries(['L2', 'L3'].map(stage => [stage, runner.preflight(stage)]));
  const available = Object.values(stages).every(stage => stage.available);
  await report({ source: 'local-artifact-preflight', modelApiCalls: 0, networkCalls: 0,
    available, stages, scope: 'Artifact and configuration admission only; runtime health, live quality and production release require separate acceptance.' }, values.report);
  if (!available) process.exitCode = 1;
} catch (error) { cliFailure(error); }
