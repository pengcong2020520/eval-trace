import { parseArgs } from 'node:util';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createApplication } from '../server/application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { createNativeProvider } from '../runtime/native-provider.mjs';
import { createExternalAdapter } from '../runtime/external-adapter.mjs';
import { runEvaluation } from '../eval/runner.mjs';
import { checkRegression, paretoFrontier, roganGladen } from '../eval/metrics.mjs';
import { createBinaryJudge } from '../eval/judge.mjs';
import { validateRubric, validateCalibrationArtifact } from '../eval/calibration.mjs';
import { digest, finite, fail } from '../eval/validation.mjs';
import { parseJsonOrJsonlText } from './eval-calibrate.mjs';
import { requireCandidateRule } from '../eval/dataset.mjs';
import { saveReport } from '../core/cli-store.mjs';

function nativePricing() {
  const keys = ['MODEL_INPUT_COST_PER_MILLION', 'MODEL_CACHED_INPUT_COST_PER_MILLION', 'MODEL_OUTPUT_COST_PER_MILLION'];
  const values = keys.map((key) => process.env[key]);
  if (!values.some((value) => value !== undefined)) return null;
  if (values.some((value) => value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0)) fail('EVAL_PRICING_INCOMPLETE');
  return { inputPerMillion: Number(values[0]), cachedInputPerMillion: Number(values[1]), outputPerMillion: Number(values[2]),
    currency: process.env.MODEL_PRICING_CURRENCY || 'CNY' };
}

async function runPack(directory, dataset, { providerName, repeat, timeoutMs }) {
  const catalogue = loadVersionedCatalogue({ root: path.resolve(directory) });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-pack-'));
  let app, provider;
  try {
    if (providerName === 'native') {
      if (!['AGENT_GATEWAY_URL', 'AGENT_GATEWAY_KEY', 'CODEX_MODEL'].every((key) => process.env[key])) fail('EVAL_NATIVE_CONFIG_REQUIRED');
      provider = createNativeProvider({ dataDir, catalogue, upstreamBaseUrl: process.env.AGENT_GATEWAY_URL,
        gatewayApiKey: process.env.AGENT_GATEWAY_KEY, model: process.env.CODEX_MODEL,
        fastModel: process.env.CODEX_FAST_MODEL || null, pricing: nativePricing() });
    } else if (providerName === 'external') {
      provider = createExternalAdapter({ catalogue, url: process.env.EXTERNAL_AGENT_URL || null,
        command: process.env.EXTERNAL_AGENT_CMD || null });
    } else provider = createReplayProvider({ catalogue, agentDir: directory });
    app = createApplication({ dataDir, provider, evaluationJobs: null });
    await app.listen(0);
    return await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'pack', variant: catalogue.stable,
      repeat, k: repeat, timeoutMs });
  } finally {
    if (app) await app.close(); else await provider?.close?.();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function optionalL2(baseline, candidate, dataset, { calibrationFile, rubricFile, judgeEnv: env = process.env, judgeFetch }) {
  if (!calibrationFile && !rubricFile) return { available: false, reasonCodes: ['L2_NOT_CONFIGURED'] };
  if (!calibrationFile || !rubricFile) fail('L2_CONFIG_INCOMPLETE');
  const calibration = JSON.parse(await readFile(calibrationFile, 'utf8'));
  const rubric = validateRubric(JSON.parse(await readFile(rubricFile, 'utf8')));
  const model = env.EVAL_JUDGE_MODEL || env.CODEX_MODEL;
  const modelRevision = env.EVAL_JUDGE_MODEL_REVISION || model;
  const revisionPolicy = env.EVAL_JUDGE_REVISION_POLICY || (env.EVAL_JUDGE_MODEL_REVISION ? 'response-revision' : 'declared-model');
  const config = { baseUrl: env.EVAL_JUDGE_URL || env.AGENT_GATEWAY_URL,
    apiKey: env.EVAL_JUDGE_API_KEY || env.AGENT_GATEWAY_KEY,
    model, modelRevision, revisionPolicy };
  validateCalibrationArtifact(calibration, { ...config, rubric, requireLive: true });
  const judge = createBinaryJudge(config, { fetchImpl: judgeFetch });
  const values = { baseline: [], candidate: [] };
  for (let index = 0; index < dataset.length; index++) {
    const input = dataset[index].input?.text || dataset[index].prompt;
    const left = baseline.results[index].trials, right = candidate.results[index].trials;
    for (let trialIndex = 0; trialIndex < left.length; trialIndex++) {
      if (!left[trialIndex].output || !right[trialIndex].output) fail('L2_OUTPUT_MISSING');
      const pair = await judge.evaluatePair({ input, baselineOutput: left[trialIndex].output,
        candidateOutput: right[trialIndex].output, rubric, calibration, admission: 'release' });
      values.baseline.push(pair.baselinePass); values.candidate.push(pair.pass);
    }
  }
  return { available: true, source: 'live-model-judge', calibrationSha256: calibration.artifactSha256,
    rubricId: rubric.id, sampleCount: values.candidate.length,
    accuracy: Object.fromEntries(Object.entries(values).map(([name, rows]) => [name, roganGladen(rows.filter(Boolean).length / rows.length, calibration.tpr, calibration.tnr)])) };
}

export async function comparePackReports(baseline, candidate, dataset, options = {}) {
  const l2 = await optionalL2(baseline, candidate, dataset, options);
  const metrics = [baseline, candidate].map((report, index) => ({
    id: index ? 'candidate' : 'baseline', source: report.source, sampleCount: report.sampleCount,
    accuracy: l2.available ? l2.accuracy[index ? 'candidate' : 'baseline'] : null,
    accuracyBasis: l2.available ? 'calibrated-binary-judge' : null,
    coverage: report.passed / report.sampleCount, passHatK: report.results.reduce((sum, row) => sum + row.passHatK, 0) / report.results.length,
    p95LatencyMs: report.p95LatencyMs, costPerValid: report.costPerValid, currency: report.currency,
    ...(l2.available ? { calibrationFingerprint: l2.calibrationSha256 } : {}),
  }));
  const [base, next] = metrics;
  const l1Reasons = [];
  if (next.coverage < base.coverage) l1Reasons.push('L1_COVERAGE_REGRESSED');
  if (next.passHatK < base.passHatK) l1Reasons.push('PASS_HAT_K_REGRESSED');

  const missing = l2.available ? [] : [...l2.reasonCodes];
  if (metrics.some(row => !Number.isFinite(row.p95LatencyMs) || !Number.isFinite(row.costPerValid) || !row.currency)) {
    missing.push('FOUR_DIMENSION_COST_OR_LATENCY_MISSING');
  }
  const pareto = missing.length
    ? { available: false, reasonCodes: missing }
    : { available: true, candidates: paretoFrontier(metrics) };
  const reasons = [...missing, ...l1Reasons];
  if (l2.available && next.accuracy < base.accuracy) reasons.push('ACCURACY_REGRESSED');
  if (pareto.available) {
    const [baselineRow, candidateRow] = pareto.candidates;
    if (!checkRegression(candidateRow, baselineRow, { minAccuracy: 0, maxAccuracyDrop: 0 }).passed) reasons.push('PARETO_REGRESSION');
  }
  return { l2, metrics, pareto,
    l1Gate: { passed: !l1Reasons.length, reasonCodes: l1Reasons },
    gate: { available: pareto.available, passed: !reasons.length, reasonCodes: reasons } };
}

export async function upgradePacks({ baselineDir, candidateDir, datasetFile, providerName = 'replay', repeat = 1,
  saveDb = null, judgeEnv, judgeFetch,
  timeoutMs = 180000, output = 'artifacts/pack-upgrade.json', calibrationFile = null, rubricFile = null } = {}) {
  if (!['replay', 'native', 'external'].includes(providerName)) fail('EVAL_PROVIDER_INVALID');
  finite(repeat, 'repeat', { min: 1, max: 100, integer: true });
  const rawText = await readFile(datasetFile, 'utf8');
  if (!rawText.trim()) fail('EVAL_DATASET_EMPTY');
  const dataset = parseJsonOrJsonlText(rawText, 'dataset');
  if (!Array.isArray(dataset) || !dataset.length) fail('EVAL_DATASET_EMPTY');
  dataset.forEach(row => requireCandidateRule(row,{live:providerName==='native' || !!calibrationFile || !!rubricFile}));
  const baseline = await runPack(baselineDir, dataset, { providerName, repeat, timeoutMs });
  const candidate = await runPack(candidateDir, dataset, { providerName, repeat, timeoutMs });
  const compared = await comparePackReports(baseline, candidate, dataset, { calibrationFile, rubricFile, judgeEnv, judgeFetch });
  const report = { schemaVersion: 1, kind: 'eval-pack-upgrade', provider: providerName,
    datasetSha256: digest(dataset), repeat, k: repeat, baseline, candidate, ...compared };
  if (saveDb) {
    const withInput=arm=>({...arm,results:arm.results.map((row,i)=>({...row,
      input:dataset[i].input ?? dataset[i].prompt,assertions:dataset[i].assertionSpec ?? dataset[i].l1Assertions}))});
    report.savedRuns=saveReport(saveDb,{...report,baseline:withInput(baseline),candidate:withInput(candidate)});
  }
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  await writeFile(output.replace(/\.json$/i, '') + '.md', renderPackUpgradeMarkdown(report));
  return report;
}

export function renderPackUpgradeMarkdown({ provider, baseline, candidate, repeat, l1Gate, l2, pareto, gate }) {
  return [
    '# Agent Pack upgrade', '',
    `- Provider: ${provider}`,
    `- Cases: ${baseline.results.length}, repeats: ${repeat}`,
    `- L1: ${baseline.passed}/${baseline.sampleCount} → ${candidate.passed}/${candidate.sampleCount}`,
    `- L1 coverage and pass^${repeat} gate: ${l1Gate.passed ? 'passed' : 'failed'}`,
    `- Calibrated L2 accuracy: ${l2.available ? `${l2.accuracy.baseline} → ${l2.accuracy.candidate}` : 'unavailable'}`,
    `- Pareto frontier: ${pareto.available ? pareto.candidates.filter(row => row.isFrontier).map(row => row.id).join(', ') : 'unavailable'}`,
    `- Four-dimensional gate: ${!gate.available ? 'unavailable' : gate.passed ? 'passed' : 'failed'}`,
    ...(gate.passed ? [] : [`- Reasons: ${gate.reasonCodes.join(', ')}`]), '',
  ].join('\n');
}

export function packUpgradeExitCode({ provider, gate, l1Gate }) {
  if (gate.passed) return 0;
  // Only a clean offline replay can finish without a four-dimensional verdict.
  const diagnostic = provider === 'replay' && l1Gate.passed &&
    gate.reasonCodes.length === 1 && gate.reasonCodes[0] === 'L2_NOT_CONFIGURED';
  return diagnostic ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      'save-db': { type:'string' },
      'baseline-dir': { type: 'string' }, 'candidate-dir': { type: 'string' }, dataset: { type: 'string' },
      provider: { type: 'string', default: 'replay' }, repeat: { type: 'string', default: '1' },
      output: { type: 'string', default: 'artifacts/pack-upgrade.json' },
      calibration: { type: 'string' }, rubric: { type: 'string' },
    }, strict: true });
    if (!values['baseline-dir'] || !values['candidate-dir'] || !values.dataset) fail('EVAL_PACK_UPGRADE_ARGS_REQUIRED');
    const report = await upgradePacks({ baselineDir: values['baseline-dir'], candidateDir: values['candidate-dir'],
      saveDb: values['save-db'],
      datasetFile: values.dataset, providerName: values.provider, repeat: Number(values.repeat),
      output: values.output, calibrationFile: values.calibration, rubricFile: values.rubric });
    const { l1Gate, gate, pareto } = report;
    console.log(JSON.stringify({ l1Gate, gate, pareto, output: values.output }, null, 2));
    process.exitCode = packUpgradeExitCode(report);
  } catch (error) { console.error(error.code || error.message); process.exitCode = 1; }
}
