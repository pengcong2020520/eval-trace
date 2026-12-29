import defaults from '../eval/defaults.json' with { type: 'json' };
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createApplication } from '../server/application.mjs';
import { saveReport } from '../core/cli-store.mjs';
import { demo } from '../eval/demo-accounts.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { createNativeProvider } from '../runtime/native-provider.mjs';
import { createExternalAdapter, MAX_EXTERNAL_AGENT_TIMEOUT_MS, resolveExternalAgentTimeoutMs } from '../runtime/external-adapter.mjs';
import { executeTrial } from '../eval/runner.mjs';
import { resolveFixtureReferences } from '../eval/walkthrough.mjs';
import { paretoFrontier, passHatK, percentile, roganGladen } from '../eval/metrics.mjs';
import { createBinaryJudge } from '../eval/judge.mjs';
import { validateCalibrationArtifact, validateRubric } from '../eval/calibration.mjs';
import { validateRevisionList, validateRetentionList } from '../eval/revise-simulator.mjs';
import { digest, fail, finite, nonempty } from '../eval/validation.mjs';
import { parseJsonOrJsonlText } from './eval-calibrate.mjs';
import { rejectConsoleSnapshot } from './console-snapshot.mjs';
import { requireCandidateRule } from '../eval/dataset.mjs';

const DEFAULT_DATASET_FILE = fileURLToPath(new URL('../eval/golden-dataset/core-l1.json', import.meta.url));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nativePricing(env = process.env) {
  const keys = ['MODEL_INPUT_COST_PER_MILLION', 'MODEL_CACHED_INPUT_COST_PER_MILLION', 'MODEL_OUTPUT_COST_PER_MILLION'];
  const values = keys.map((key) => env[key]);
  if (!values.some((value) => value !== undefined)) return null;
  if (values.some((value) => value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0)) {
    fail('EVAL_PRICING_INCOMPLETE');
  }
  return {
    inputPerMillion: Number(values[0]),
    cachedInputPerMillion: Number(values[1]),
    outputPerMillion: Number(values[2]),
    currency: env.MODEL_PRICING_CURRENCY || 'CNY',
  };
}

function resolveJudgeEnv(env = process.env) {
  const baseUrl = env?.EVAL_JUDGE_URL || env?.['JUDGE_BASE_URL'] || env?.AGENT_GATEWAY_URL || '';
  const apiKey = env?.EVAL_JUDGE_API_KEY || env?.['JUDGE_API_KEY'] || '';
  const model = env?.EVAL_JUDGE_MODEL || env?.['JUDGE_MODEL'] || '';
  const explicitRevision = env?.EVAL_JUDGE_MODEL_REVISION || env?.['JUDGE_MODEL_REVISION'] || '';
  const modelRevision = explicitRevision || model;
  const revisionPolicy =
    env?.EVAL_JUDGE_REVISION_POLICY ||
    env?.['JUDGE_REVISION_POLICY'] ||
    (explicitRevision ? 'response-revision' : 'declared-model');
  return { baseUrl, apiKey, model, modelRevision, revisionPolicy };
}

function normalizeDatasetRows(rows, allowExample, live) {
  if (!Array.isArray(rows) || !rows.length) fail('EVAL_DATASET_EMPTY', 'Dataset must contain at least one case');
  rejectConsoleSnapshot(rows);
  const seenIds = new Set();
  return rows.map((row, index) => {
    nonempty(row?.id, `dataset[${index}].id`, 100);
    if (seenIds.has(row.id)) fail('EVAL_DATASET_DUPLICATE_ID', `Duplicate case id: ${row.id}`);
    seenIds.add(row.id);

    const candidate = requireCandidateRule(row, {live});
    const prompt = row.input?.text ?? row.prompt;
    nonempty(prompt, `dataset[${index}].prompt`);
    const revision = row.input?.revision ?? row.revision ?? '';
    if (typeof revision !== 'string' || revision.length > 2000) {
      fail('EVAL_DATASET_INVALID', `Invalid revision for ${row.id}`);
    }
    const resolved = resolveFixtureReferences(row, allowExample);
    const rawAttachments = resolved.input?.attachments ?? resolved.attachments ?? [];
    if (!Array.isArray(rawAttachments) || rawAttachments.length > 4) {
      fail('EVAL_DATASET_ATTACHMENT_INVALID', `Invalid attachments for ${row.id}`);
    }
    const l1Assertions = row.assertionSpec ?? row.l1Assertions ?? row.assertions;
    if (!l1Assertions || typeof l1Assertions !== 'object') {
      fail('EVAL_DATASET_ASSERTION_INVALID', `Missing l1Assertions/assertionSpec for ${row.id}`);
    }

    const normalized = {
      ...candidate,
      id: row.id,
      ...(typeof row.title === 'string' && row.title.trim() ? { title: row.title.trim() } : {}),
      prompt,
      revision,
      attachments: rawAttachments,
      l1Assertions,
      ...(row.tier ? { tier: row.tier } : {}),
      ...(row.tags ? { tags: row.tags } : {}),
      ...(row.caseType ? { caseType: row.caseType } : {}),
      ...(row.securityAssertions ? { securityAssertions: row.securityAssertions } : {}),
    };
    if (row.revisions !== undefined) {
      normalized.revisions = validateRevisionList(row.revisions, `dataset[${index}].revisions`);
    }
    if (row.reviseSimulator !== undefined) {
      normalized.reviseSimulator = row.reviseSimulator;
    }
    if (row.mustRetainAcrossRevisions !== undefined) {
      normalized.mustRetainAcrossRevisions = validateRetentionList(
        row.mustRetainAcrossRevisions,
        `dataset[${index}].mustRetainAcrossRevisions`,
      );
    }
    return normalized;
  });
}

async function apiJson(baseUrl, route, { token = null, method = 'GET', body = undefined } = {}) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status} on ${route}`), {
      code: data.code || data.error?.code || 'EVAL_HTTP_FAILED',
      status: response.status,
    });
  }
  return data;
}

function parseTrialTimeoutMs(value, label) {
  if (typeof value === 'string') {
    if (!/^[1-9]\d*$/.test(value.trim())) fail('EVAL_INVALID_NUMBER', `Invalid ${label}`);
    value = Number(value.trim());
  }
  return finite(value, label, { min: 1000, max: 3_600_000, integer: true });
}

function completeRoleStepTokens(trial) {
  const steps = trial.roleSteps;
  if (!['completed', 'waiting'].includes(trial.status) || !Array.isArray(steps) || !steps.length ||
      (Array.isArray(trial.stepElapsedMs) && steps.length < trial.stepElapsedMs.length) ||
      !steps.every((step) => Number.isSafeInteger(step.inputTokens) && step.inputTokens >= 0 &&
        Number.isSafeInteger(step.outputTokens) && step.outputTokens >= 0)) return null;
  const inputTokens = steps.reduce((sum, step) => sum + step.inputTokens, 0);
  const outputTokens = steps.reduce((sum, step) => sum + step.outputTokens, 0);
  return Number.isSafeInteger(inputTokens) && Number.isSafeInteger(outputTokens)
    ? { inputTokens, outputTokens, estimatedCost: null, currency: null, source: 'external-agent-role-steps' }
    : null;
}

function observedTrialUsage(trial) {
  if (trial.usage) return trial.usage;
  return completeRoleStepTokens(trial) || trial.observedUsage || null;
}

function buildProvider({ providerName, catalogue, agentDir, dataDir, env = process.env, externalTimeoutMs = null }) {
  if (providerName === 'native') {
    if (!['AGENT_GATEWAY_URL', 'AGENT_GATEWAY_KEY', 'CODEX_MODEL'].every((key) => env[key])) {
      fail('EVAL_NATIVE_CONFIG_REQUIRED', 'Native provider requires AGENT_GATEWAY_URL, AGENT_GATEWAY_KEY, and CODEX_MODEL');
    }
    return createNativeProvider({
      dataDir,
      catalogue,
      upstreamBaseUrl: env.AGENT_GATEWAY_URL,
      gatewayApiKey: env.AGENT_GATEWAY_KEY,
      model: env.CODEX_MODEL,
      fastModel: env.CODEX_FAST_MODEL || null,
      pricing: nativePricing(env),
    });
  }
  if (providerName === 'external') {
    return createExternalAdapter({
      catalogue,
      url: env.EXTERNAL_AGENT_URL || null,
      command: env.EXTERNAL_AGENT_CMD || null,
      timeoutMs: externalTimeoutMs,
    });
  }
  return createReplayProvider({ catalogue, ...(agentDir ? { agentDir: path.resolve(agentDir) } : {}) });
}

async function evaluateVariant({
  variant,
  role,
  catalogue,
  agentDir,
  dataset,
  providerName,
  repeat,
  timeoutMs,
  externalTimeoutMs,
  env = process.env,
  providerFactory = null,
  reviseSimulator = null,
}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-compare-'));
  let app = null;
  let provider = null;

  try {
    provider = providerFactory
      ? await providerFactory({ variant, role, catalogue, agentDir, dataDir, providerName, timeoutMs, externalTimeoutMs })
      : buildProvider({ providerName, catalogue, agentDir, dataDir, env, externalTimeoutMs });
    app = createApplication({ dataDir, provider, evaluationJobs: null });
    await app.listen(0);

    const { token: adminToken } = await apiJson(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { username: demo.admin, password: demo.password },
    });

    const caseResults = [];
    try {
      for (const scenario of dataset) {
        const trials = [];
        for (let trialIndex = 0; trialIndex < repeat; trialIndex++) {
          const account = await apiJson(app.baseUrl, '/admin/eval-trials', {
            token: adminToken,
            method: 'POST',
            body: {},
          });
          try {
            const trial = await executeTrial({
              baseUrl: app.baseUrl,
              scenario,
              username: account.username,
              password: account.password,
              mode: providerName === 'native' ? 'live' : 'pack',
              variant: provider.availableVariants?.includes(variant) ? variant : null,
              timeoutMs,
              requireBilling: providerName !== 'external',
              clientMessageIdPrefix: `cmp-${role}-${scenario.id}-t${trialIndex}`,
              reviseSimulator,
            });
            trials.push(trial);
          } finally {
            let deleted = false;
            for (let attempt = 0; attempt < 50 && !deleted; attempt++) {
              try {
                await apiJson(app.baseUrl, `/admin/eval-trials/${account.username}`, {
                  token: adminToken,
                  method: 'DELETE',
                });
                deleted = true;
              } catch (error) {
                if (error.code !== 'TRIAL_BUSY') throw error;
                await sleep(100);
              }
            }
            if (!deleted) fail('EVAL_TRIAL_CLEANUP_FAILED');
          }
        }

        const successes = trials.filter((trial) => trial.pass).length;
        const passAll = successes === repeat ? 1 : 0;
        const passAt = successes >= 1 ? 1 : 0;
        const totalReviseRounds = trials.reduce((sum, trial) => sum + (trial.reviseRounds || 0), 0);
        const stateRetentionPassed = trials.every((trial) => trial.stateRetentionPassed !== false);
        const representative = trials.find((trial) => !trial.pass) || trials.at(-1) || {};
        const trialLatencies = trials.map((trial) => trial.elapsedMs).filter((value) => Number.isFinite(value));
        const caseElapsedMs = trialLatencies.length
          ? Math.round((trialLatencies.reduce((sum, value) => sum + value, 0) / trialLatencies.length) * 10) / 10
          : null;
        const trialUsages = trials.map(observedTrialUsage).filter(Boolean);
        const caseCurrencies = new Set(trialUsages.map((u) => u.currency).filter(Boolean));
        const caseCurrency = caseCurrencies.size === 1 ? [...caseCurrencies][0] : null;
        const caseUsage = trialUsages.length
          ? {
              ...(trialUsages.length === trials.length && trialUsages.every((u) => Number.isFinite(u.inputTokens))
                ? { inputTokens: trialUsages.reduce((sum, u) => sum + u.inputTokens, 0) }
                : {}),
              ...(trialUsages.length === trials.length && trialUsages.every((u) => Number.isFinite(u.outputTokens))
                ? { outputTokens: trialUsages.reduce((sum, u) => sum + u.outputTokens, 0) }
                : {}),
              estimatedCost:
                trialUsages.length === trials.length &&
                caseCurrency &&
                trialUsages.every((u) => Number.isFinite(u.estimatedCost))
                  ? trialUsages.reduce((sum, u) => sum + u.estimatedCost, 0)
                  : null,
              currency: caseCurrency,
              ...(trialUsages[0]?.source ? { source: trialUsages[0].source } : {}),
            }
          : null;
        const caseRoleSteps = Array.isArray(representative.roleSteps)
          ? representative.roleSteps
          : Array.isArray(representative.telemetry?.roleSteps)
            ? representative.telemetry.roleSteps
            : null;

        caseResults.push({
          ...(scenario.source==='crewos-candidate'?{source:scenario.source,metadata:scenario.metadata}:{}),
          id: scenario.id,
          ...(scenario.title ? { title: scenario.title } : {}),
          prompt: scenario.prompt,
          assertions: scenario.l1Assertions,
          ...(scenario.tier ? { tier: scenario.tier } : {}),
          ...(scenario.tags ? { tags: scenario.tags } : {}),
          ...(scenario.caseType ? { caseType: scenario.caseType } : {}),
          passed: passAll === 1,
          successes,
          total: repeat,
          passRate: successes / repeat,
          passAllK: passAll,
          passAtK: passAt,
          passHatK: passHatK(successes, repeat, repeat),
          reviseRoundsAvg: totalReviseRounds / repeat,
          stateRetentionPassed,
          hasRetentionCheck: Array.isArray(scenario.mustRetainAcrossRevisions) && scenario.mustRetainAcrossRevisions.length > 0,
          elapsedMs: caseElapsedMs,
          usage: caseUsage,
          failureCode: representative.failureCode ?? null,
          failures: Array.isArray(representative.failures) ? representative.failures : [],
          checks: Array.isArray(representative.checks) ? representative.checks : [],
          output: typeof representative.output === 'string' ? representative.output : '',
          ...(caseRoleSteps ? { roleSteps: caseRoleSteps } : {}),
          trials,
        });
      }
    } finally {
      try {
        await apiJson(app.baseUrl, '/auth/logout', { token: adminToken, method: 'POST', body: {} });
      } catch {}
    }

    const allTrials = caseResults.flatMap((row) => row.trials);
    const passed = allTrials.filter((trial) => trial.pass).length;
    const sampleCount = allTrials.length;
    const l1PassRate = sampleCount ? passed / sampleCount : 0;
    const passAllKRate = caseResults.length
      ? caseResults.reduce((sum, row) => sum + row.passAllK, 0) / caseResults.length
      : 0;
    const passAtKRate = caseResults.length
      ? caseResults.reduce((sum, row) => sum + row.passAtK, 0) / caseResults.length
      : 0;

    const multiTurnCases = dataset.filter(
      (scenario) =>
        (Array.isArray(scenario.revisions) && scenario.revisions.length > 0) ||
        Boolean(scenario.reviseSimulator) ||
        Boolean(scenario.revision),
    ).length;
    const totalReviseRounds = allTrials.reduce((sum, trial) => sum + (trial.reviseRounds || 0), 0);
    const retentionCheckedTrials = caseResults
      .filter((row) => row.hasRetentionCheck)
      .flatMap((row) => row.trials);
    const retentionPassedTrials = retentionCheckedTrials.filter((trial) => trial.stateRetentionPassed).length;
    const stateLossTrials = allTrials.filter((trial) => trial.stateRetentionPassed === false).length;
    const revisedTrials = allTrials.filter((trial) => (trial.reviseRounds || 0) > 0);
    const reviseRetentionRate =
      retentionCheckedTrials.length > 0
        ? retentionPassedTrials / retentionCheckedTrials.length
        : revisedTrials.length > 0
          ? revisedTrials.filter((trial) => trial.pass && trial.stateRetentionPassed !== false).length / revisedTrials.length
          : null;

    const latencies = allTrials.map((trial) => trial.elapsedMs).filter((value) => Number.isFinite(value));
    const p95LatencyMs = latencies.length === sampleCount && latencies.length > 0 ? percentile(latencies, 0.95) : null;

    const usages = allTrials.map((trial) => trial.usage).filter(Boolean);
    const allObservedUsages = allTrials.map(observedTrialUsage).filter(Boolean);
    const totalInputTokens =
      allObservedUsages.length === sampleCount && sampleCount > 0 && allObservedUsages.every((usage) => Number.isFinite(usage.inputTokens))
        ? allObservedUsages.reduce((sum, usage) => sum + usage.inputTokens, 0)
        : null;
    const totalOutputTokens =
      allObservedUsages.length === sampleCount && sampleCount > 0 && allObservedUsages.every((usage) => Number.isFinite(usage.outputTokens))
        ? allObservedUsages.reduce((sum, usage) => sum + usage.outputTokens, 0)
        : null;
    const completeCost = usages.length === sampleCount && usages.length > 0;
    const currencies = new Set(usages.map((usage) => usage.currency).filter(Boolean));
    const currency = completeCost && currencies.size === 1 ? [...currencies][0] : null;
    const totalCost =
      completeCost && currency && usages.every((usage) => Number.isFinite(usage.estimatedCost))
        ? usages.reduce((sum, usage) => sum + usage.estimatedCost, 0)
        : null;
    const costPerValid = totalCost !== null && passed > 0 ? totalCost / passed : null;

    const source = providerName === 'external' && allObservedUsages.some((usage) => usage.source === 'replay-fixture')
      ? 'replay-fixture'
      : providerName === 'replay' ? 'fixture' : providerName === 'native' ? 'live-model' : 'external-agent';

    return {
      variant,
      role,
      source,
      caseCount: caseResults.length,
      repeat,
      sampleCount,
      passed,
      failed: sampleCount - passed,
      l1PassRate,
      passAllK: passAllKRate,
      passAtK: passAtKRate,
      p95LatencyMs,
      totalInputTokens,
      totalOutputTokens,
      totalCost,
      costPerValid,
      currency,
      reviseMetrics: {
        multiTurnCases,
        totalReviseRounds,
        avgReviseRoundsPerTrial: sampleCount ? totalReviseRounds / sampleCount : 0,
        retentionCheckedTrials: retentionCheckedTrials.length,
        retentionPassedTrials,
        stateLossTrials,
        reviseRetentionRate,
      },
      cases: caseResults,
    };
  } finally {
    if (app) await app.close();
    else await provider?.close?.();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function computeOptionalCalibratedL2({
  baseline,
  candidate,
  dataset,
  calibration,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (calibration === undefined) {
    return { available: false, reasonCodes: ['CALIBRATION_NOT_SUPPLIED'] };
  }
  finite(calibration?.tpr, 'calibration.tpr', { min: 0.9, max: 1 });
  finite(calibration?.tnr, 'calibration.tnr', { min: 0.9, max: 1 });

  const judgeConfig = resolveJudgeEnv(env);
  const canRunLiveJudge =
    calibration.source === 'live-model' &&
    Boolean(calibration.rubric) &&
    Boolean(judgeConfig.baseUrl && judgeConfig.apiKey && judgeConfig.model);

  if (canRunLiveJudge) {
    const rubric = validateRubric(calibration.rubric);
    validateCalibrationArtifact(calibration, { ...judgeConfig, rubric, requireLive: true });
    const judge = createBinaryJudge(judgeConfig, { fetchImpl });
    const basePasses = [];
    const candPasses = [];
    for (let i = 0; i < dataset.length; i++) {
      const prompt = dataset[i].prompt;
      const left = baseline.cases[i].trials;
      const right = candidate.cases[i].trials;
      for (let t = 0; t < left.length; t++) {
        if (!left[t].output || !right[t].output) fail('L2_OUTPUT_MISSING');
        const pair = await judge.evaluatePair({
          input: prompt,
          baselineOutput: left[t].output,
          candidateOutput: right[t].output,
          rubric,
          calibration,
          admission: 'release',
        });
        basePasses.push(pair.baselinePass);
        candPasses.push(pair.pass);
      }
    }
    const baseObs = basePasses.filter(Boolean).length / basePasses.length;
    const candObs = candPasses.filter(Boolean).length / candPasses.length;
    return {
      available: true,
      source: 'live-model-judge',
      calibrationSha256: calibration.artifactSha256,
      rubricId: rubric.id,
      tpr: calibration.tpr,
      tnr: calibration.tnr,
      baseline: {
        observedRate: baseObs,
        correctedRate: roganGladen(baseObs, calibration.tpr, calibration.tnr),
      },
      candidate: {
        observedRate: candObs,
        correctedRate: roganGladen(candObs, calibration.tpr, calibration.tnr),
      },
    };
  }

  if (calibration.schemaVersion === 1 && calibration.kind === 'judge-calibration' && calibration.rubric && calibration.model) {
    validateCalibrationArtifact(calibration, {
      rubric: calibration.rubric,
      model: calibration.model,
      modelRevision: calibration.modelRevision,
      revisionPolicy: calibration.revisionPolicy,
      revisionContext: calibration.revisionContext,
      requireLive: false,
    });
  }

  // Calibration estimates judge error. It supplies no votes for these outputs.
  return {
    available: false,
    reasonCodes: [calibration.source === 'live-model' ? 'JUDGE_NOT_CONFIGURED' : 'LIVE_CALIBRATION_REQUIRED'],
    calibrationSha256: calibration.artifactSha256 || null,
    rubricId: calibration.rubric?.id || null,
    tpr: calibration.tpr,
    tnr: calibration.tnr,
    baseline: { observedRate: null, correctedRate: null },
    candidate: { observedRate: null, correctedRate: null },
  };
}

function buildParetoSummary(baseline, candidate, l2, calibration = null) {
  const sameName = baseline.variant === candidate.variant;
  const entries = [baseline, candidate].map((item) => {
    const id = sameName ? `${item.variant} (${item.role})` : item.variant;
    const accuracy = l2.available ? l2[item.role].correctedRate : null;
    return {
      id,
      role: item.role,
      variant: item.variant,
      source: item.source,
      sampleCount: item.sampleCount,
      accuracy,
      accuracyBasis: l2.available ? l2.source : null,
      coverage: item.passAllK,
      p95LatencyMs: item.p95LatencyMs,
      costPerValid: item.costPerValid,
      currency: item.currency,
      ...(l2.available ? { calibrationFingerprint: l2.calibrationSha256 } : {}),
    };
  });

  const reasonCodes = l2.available ? [] : [...l2.reasonCodes];
  if (entries.some((row) => !Number.isFinite(row.p95LatencyMs))) reasonCodes.push('P95_LATENCY_MISSING');
  if (entries.some((row) => !Number.isFinite(row.costPerValid) || !row.currency)) reasonCodes.push('COST_PER_VALID_MISSING');
  if (!l2.calibrationSha256 && entries.some((row) => row.source === 'live-model')) {
    reasonCodes.push('LIVE_CALIBRATION_REQUIRED_FOR_PARETO');
  }

  if (reasonCodes.length) {
    return {
      available: false,
      dimensions: ['accuracy', 'coverage', 'p95LatencyMs', 'costPerValid'],
      reasonCodes,
      candidates: entries,
    };
  }

  const frontier = paretoFrontier(entries, {
    requireLive: entries[0].source === 'live-model' && l2.source === 'live-model-judge',
    calibration: l2.source === 'live-model-judge' ? calibration : null,
  });

  return {
    available: true,
    dimensions: ['accuracy', 'coverage', 'p95LatencyMs', 'costPerValid'],
    frontierIds: frontier.filter((row) => row.isFrontier).map((row) => row.id),
    candidates: frontier,
  };
}

export async function compareMetrics({ baseline, candidate, dataset, calibrationFile, env, fetchImpl }) {
  let calibration;
  if (calibrationFile) {
    try { calibration = JSON.parse(await readFile(calibrationFile, 'utf8')); }
    catch { fail('EVAL_CALIBRATION_READ_FAILED', 'Cannot read calibration file'); }
  }
  const l2 = await computeOptionalCalibratedL2({ baseline, candidate, dataset, calibration, env, fetchImpl });
  const pareto = buildParetoSummary(baseline, candidate, l2, calibration);
  const delta = {
    l1PassRate: candidate.l1PassRate - baseline.l1PassRate,
    passAllK: candidate.passAllK - baseline.passAllK,
    passAtK: candidate.passAtK - baseline.passAtK,
    ...(l2.available ? { calibratedL2: l2.candidate.correctedRate - l2.baseline.correctedRate } : {}),
  };
  return { l2, pareto, delta };
}

function formatPct(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'N/A';
}

function formatNum(value, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'N/A';
}

export function renderComparisonMarkdown(report) {
  const { provenance, provider, repeat, datasetCount, baseline, candidate, l2, pareto } = report;
  const frontierMap = new Map((pareto.candidates || []).map((row) => [row.role, row]));

  const lines = [
    '# Variant Comparison Report',
    '',
    `- **Provenance**: \`${provenance}\` (provider: \`${provider}\`)`,
    `- **Cases**: ${datasetCount} | **Repeats ($k$)**: ${repeat} | **Total trials per variant**: ${datasetCount * repeat}`,
    `- **Baseline**: \`${baseline.variant}\` | **Candidate**: \`${candidate.variant}\``,
    `- **Calibrated L2**: ${l2.available ? `${l2.source} (TPR=${formatPct(l2.tpr)}, TNR=${formatPct(l2.tnr)})` : `unavailable (${l2.reasonCodes?.join(', ') || 'not configured'})`}`,
    `- **4D Pareto Frontier** (\`accuracy\`, \`coverage/pass^k\`, \`p95LatencyMs\`, \`costPerValid\`): ${
      pareto.available ? pareto.frontierIds.map((id) => `\`${id}\``).join(', ') : `unavailable (${pareto.reasonCodes.join(', ')})`
    }`,
    '',
    '## Summary',
    '',
    `| Role | Variant | L1 Pass Rate | Revise Retention | Calibrated L2 | pass^${repeat} | pass@${repeat} | p95 Latency (ms) | Cost / Valid | Pareto Frontier |`,
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const item of [baseline, candidate]) {
    const pRow = frontierMap.get(item.role);
    const l2Cell = l2.available ? formatPct(l2[item.role].correctedRate) : 'N/A';
    const costCell =
      Number.isFinite(item.costPerValid) && item.currency ? `${formatNum(item.costPerValid, 4)} ${item.currency}` : 'N/A';
    const frontierCell = pareto.available
      ? pRow?.isFrontier
        ? 'Frontier'
        : `Dominated by \`${pRow?.dominatedBy}\``
      : 'N/A';
    lines.push(
      `| ${item.role} | \`${item.variant}\` | ${formatPct(item.l1PassRate)} (${item.passed}/${item.sampleCount}) | ${formatPct(item.reviseMetrics.reviseRetentionRate)} | ${l2Cell} | ${formatPct(item.passAllK)} | ${formatPct(item.passAtK)} | ${formatNum(item.p95LatencyMs, 1)} | ${costCell} | ${frontierCell} |`,
    );
  }

  lines.push(
    '',
    '## Per-Case Breakdown',
    '',
    `| Case ID | Baseline (pass/${repeat}) | Candidate (pass/${repeat}) | Baseline pass^${repeat} / pass@${repeat} | Candidate pass^${repeat} / pass@${repeat} | Revise Rounds (B / C) | F4 Retention (B / C) |`,
    '| --- | --- | --- | --- | --- | --- | --- |',
  );

  for (let i = 0; i < baseline.cases.length; i++) {
    const b = baseline.cases[i];
    const c = candidate.cases[i];
    lines.push(
      `| \`${b.id}\` | ${b.successes}/${b.total} | ${c.successes}/${c.total} | ${b.passAllK} / ${b.passAtK} | ${c.passAllK} / ${c.passAtK} | ${formatNum(b.reviseRoundsAvg, 1)} / ${formatNum(c.reviseRoundsAvg, 1)} | ${b.stateRetentionPassed ? 'PASS' : 'LOSS'} / ${c.stateRetentionPassed ? 'PASS' : 'LOSS'} |`,
    );
  }

  lines.push(
    '',
    provenance === 'replay-fixture'
      ? '> Note: Produced with deterministic replay fixtures (`replay-fixture`), not live model samples.'
      : `> Note: Provenance is \`${provenance}\`.`,
    '',
  );

  return lines.join('\n');
}

function renderSingleRunMarkdown(report) {
  const lines = [
    '# Single Variant Evaluation Report',
    '',
    `- **Provenance**: \`${report.provenance}\` (provider: \`${report.provider}\`)`,
    `- **Variant**: \`${report.variant}\`${report.label ? ` (${report.label})` : ''}`,
    `- **Cases**: ${report.datasetCount} | **Repeats ($k$)**: ${report.repeat} | **L1 Pass Rate**: ${formatPct(report.summary.l1PassRate)} (${report.summary.passed}/${report.summary.sampleCount})`,
    '',
    '## Per-Case Breakdown',
    '',
    `| Case ID | Pass (${report.repeat}) | pass^${report.repeat} / pass@${report.repeat} | Elapsed (ms) |`,
    '| --- | --- | --- | --- |',
  ];
  for (const row of report.cases) {
    lines.push(
      `| \`${row.id}\` | ${row.successes}/${row.total} | ${row.passAllK} / ${row.passAtK} | ${formatNum(row.elapsedMs, 1)} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

function persistReportToDb(saveDb, report) {
  return saveReport(path.resolve(saveDb),report,{compatible:true});
}

/**
 * Compare a baseline and candidate variant across k isolated trials per case,
 * computing L1 pass rate, multi-turn revise retention, optional calibrated L2,
 * L3 pass^k vs pass@k, and 4D Pareto frontier.
 */
export async function compareVariants({
  agentDir = null,
  baseline = null,
  candidate = null,
  datasetFile = null,
  dataset = null,
  repeat = defaults.stabilityTrials,
  calibrationFile = null,
  outJson = 'artifacts/eval-compare.json',
  outMd = 'artifacts/eval-compare.md',
  providerName = 'replay',
  timeoutMs = null,
  saveDb = null,
  baselineLabel = null,
  candidateLabel = null,
  gitRef = null,
  single = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  providerFactory = null,
  reviseSimulator = null,
} = {}) {
  if (!['replay', 'native', 'external'].includes(providerName)) {
    fail('EVAL_PROVIDER_INVALID', `Unsupported provider: ${providerName}`);
  }
  finite(repeat, 'repeat', { min: 1, max: 100, integer: true });

  const resolvedAgentDir = agentDir || env.APP_AGENT_DIR || null;
  const catalogue = loadVersionedCatalogue(resolvedAgentDir ? { root: path.resolve(resolvedAgentDir) } : {});

  const baselineVariant = baseline || catalogue.stable;
  const candidateVariant = candidate || catalogue.candidate || catalogue.stable;
  if (!catalogue.variants[baselineVariant]) {
    fail('EVAL_VARIANT_NOT_FOUND', `Baseline variant not found in catalogue: ${baselineVariant}`);
  }
  if (!single && !catalogue.variants[candidateVariant]) {
    fail('EVAL_VARIANT_NOT_FOUND', `Candidate variant not found in catalogue: ${candidateVariant}`);
  }

  let rawRows;
  let datasetId = null;
  if (Array.isArray(dataset)) {
    rawRows = dataset;
  } else {
    if (datasetFile || (!resolvedAgentDir && providerName === 'replay')) {
      const file = datasetFile || DEFAULT_DATASET_FILE;
      datasetId = path.basename(file, path.extname(file));
      rawRows = parseJsonOrJsonlText(await readFile(file, 'utf8'), 'dataset');
    } else {
      if (!resolvedAgentDir || !catalogue.l1Cases.length)
        fail('EVAL_DATASET_REQUIRED', 'Select a dataset or declare l1Suite in the agent catalogue.');
      datasetId = catalogue.agentId;
      rawRows = catalogue.l1Cases;
    }
  }
  const normalizedDataset = normalizeDatasetRows(rawRows, catalogue.exampleOnly, providerName==='native' || !!calibrationFile);
  const explicitTimeout = timeoutMs !== null && timeoutMs !== undefined;
  const externalConfigured = providerName === 'external' && env.EXTERNAL_AGENT_TIMEOUT_MS !== undefined;
  const externalTimeoutMs = providerName === 'external'
    ? externalConfigured
      ? resolveExternalAgentTimeoutMs(env.EXTERNAL_AGENT_TIMEOUT_MS)
      : explicitTimeout
        ? Math.min(parseTrialTimeoutMs(timeoutMs, 'timeoutMs'), MAX_EXTERNAL_AGENT_TIMEOUT_MS)
        : resolveExternalAgentTimeoutMs(180000)
    : null;
  const maxSteps = Math.max(1, ...[baselineVariant, ...(single ? [] : [candidateVariant])]
    .map((variant) => catalogue.variants[variant].steps.length));
  const maxRevisions = Math.max(0, ...normalizedDataset.map((row) => row.revisions?.length || 0));
  const resolvedTimeoutMs = explicitTimeout
    ? parseTrialTimeoutMs(timeoutMs, 'timeoutMs')
    : env.EVAL_TRIAL_TIMEOUT_MS !== undefined
      ? parseTrialTimeoutMs(env.EVAL_TRIAL_TIMEOUT_MS, 'EVAL_TRIAL_TIMEOUT_MS')
      : externalConfigured
        ? Math.min(3_600_000, externalTimeoutMs * (maxSteps + maxRevisions))
        : 180000;
  const datasetSha256 = digest(normalizedDataset);
  const agentId = catalogue.agentId || baselineVariant.split('@')[0];
  const provenanceFor = (...summaries) => providerName === 'replay' || summaries.some((item) => item.source === 'replay-fixture')
    ? 'replay-fixture' : providerName === 'native' ? 'live-model' : 'external-agent';

  if (single) {
    const singleSummary = await evaluateVariant({
      variant: baselineVariant,
      role: 'baseline',
      catalogue,
      agentDir: resolvedAgentDir,
      dataset: normalizedDataset,
      providerName,
      repeat,
      timeoutMs: resolvedTimeoutMs,
      externalTimeoutMs,
      env,
      providerFactory,
      reviseSimulator,
    });
    const report = {
      schemaVersion: 1,
      kind: 'eval-run',
      provenance: provenanceFor(singleSummary),
      syntheticEvidence: provenanceFor(singleSummary) === 'replay-fixture',
      provider: providerName,
      agentId,
      variant: baselineVariant,
      label: baselineLabel || baselineVariant,
      ...(gitRef ? { gitRef } : {}),
      ...(datasetId ? { datasetId } : {}),
      datasetCount: normalizedDataset.length,
      datasetSha256,
      repeat,
      repeatK: repeat,
      k: repeat,
      summary: {
        caseCount: singleSummary.caseCount,
        repeatK: repeat,
        sampleCount: singleSummary.sampleCount,
        passed: singleSummary.passed,
        failed: singleSummary.failed,
        l1PassRate: singleSummary.l1PassRate,
        passAllK: singleSummary.passAllK,
        passAtK: singleSummary.passAtK,
        reviseRetentionRate: singleSummary.reviseMetrics.reviseRetentionRate,
        p95LatencyMs: singleSummary.p95LatencyMs,
        totalInputTokens: singleSummary.totalInputTokens,
        totalOutputTokens: singleSummary.totalOutputTokens,
        totalCost: singleSummary.totalCost,
        costPerValid: singleSummary.costPerValid,
        currency: singleSummary.currency,
      },
      cases: singleSummary.cases,
    };
    const markdown = renderSingleRunMarkdown(report);
    if (outJson) {
      await mkdir(path.dirname(outJson), { recursive: true });
      await writeFile(outJson, JSON.stringify(report, null, 2) + '\n');
    }
    if (outMd) {
      await mkdir(path.dirname(outMd), { recursive: true });
      await writeFile(outMd, markdown);
    }
    const saved = saveDb ? persistReportToDb(saveDb, report) : null;
    return {
      report,
      markdown,
      ...(saved ? { savedRuns: { runId: saved.runId } } : {}),
    };
  }

  const baselineSummary = await evaluateVariant({
    variant: baselineVariant,
    role: 'baseline',
    catalogue,
    agentDir: resolvedAgentDir,
    dataset: normalizedDataset,
    providerName,
    repeat,
    timeoutMs: resolvedTimeoutMs,
    externalTimeoutMs,
    env,
    providerFactory,
    reviseSimulator,
  });
  const candidateSummary = await evaluateVariant({
    variant: candidateVariant,
    role: 'candidate',
    catalogue,
    agentDir: resolvedAgentDir,
    dataset: normalizedDataset,
    providerName,
    repeat,
    timeoutMs: resolvedTimeoutMs,
    externalTimeoutMs,
    env,
    providerFactory,
    reviseSimulator,
  });

  const metrics = await compareMetrics({
    baseline: baselineSummary,
    candidate: candidateSummary,
    dataset: normalizedDataset,
    calibrationFile,
    env,
    fetchImpl,
  });
  const provenance = provenanceFor(baselineSummary, candidateSummary);

  const report = {
    schemaVersion: 1,
    kind: 'eval-compare',
    provenance,
    syntheticEvidence: provenance === 'replay-fixture',
    provider: providerName,
    agentId,
    ...(datasetId ? { datasetId } : {}),
    ...(gitRef ? { gitRef } : {}),
    ...(baselineLabel ? { baselineLabel } : {}),
    ...(candidateLabel ? { candidateLabel } : {}),
    repeat,
    k: repeat,
    datasetCount: normalizedDataset.length,
    datasetSha256,
    baseline: baselineSummary,
    candidate: candidateSummary,
    ...metrics,
  };

  const markdown = renderComparisonMarkdown(report);

  if (outJson) {
    await mkdir(path.dirname(outJson), { recursive: true });
    await writeFile(outJson, JSON.stringify(report, null, 2) + '\n');
  }
  if (outMd) {
    await mkdir(path.dirname(outMd), { recursive: true });
    await writeFile(outMd, markdown);
  }

  const saved = saveDb ? persistReportToDb(saveDb, report) : null;

  return {
    report,
    markdown,
    ...(saved ? { savedRuns: { baselineRunId: saved.baselineRunId, candidateRunId: saved.candidateRunId } } : {}),
  };
}

export function detectRegressions(report) {
  if (!report || report.kind === 'eval-run') return [];
  const reasons = [];
  if (report.candidate.l1PassRate < report.baseline.l1PassRate) reasons.push('L1_PASS_RATE_REGRESSED');
  if (report.candidate.passAllK < report.baseline.passAllK) reasons.push('PASS_ALL_K_REGRESSED');
  const baseRetention = report.baseline.reviseMetrics?.reviseRetentionRate;
  const candRetention = report.candidate.reviseMetrics?.reviseRetentionRate;
  if (Number.isFinite(baseRetention) && Number.isFinite(candRetention) && candRetention < baseRetention) {
    reasons.push('REVISE_RETENTION_REGRESSED');
  }
  return reasons;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: {
        'agent-dir': { type: 'string' },
        baseline: { type: 'string' },
        candidate: { type: 'string' },
        dataset: { type: 'string' },
        repeat: { type: 'string', default: String(defaults.stabilityTrials) },
        calibration: { type: 'string' },
        'out-json': { type: 'string', default: 'artifacts/eval-compare.json' },
        'out-md': { type: 'string', default: 'artifacts/eval-compare.md' },
        provider: { type: 'string', default: 'replay' },
        'fail-on-regression': { type: 'boolean', default: false },
        'save-db': { type: 'string' },
        'baseline-label': { type: 'string' },
        'candidate-label': { type: 'string' },
        'git-ref': { type: 'string' },
        'timeout-ms': { type: 'string' },
        single: { type: 'boolean', default: false },
      },
      strict: true,
    });

    const { report, savedRuns } = await compareVariants({
      agentDir: values['agent-dir'] || null,
      baseline: values.baseline || null,
      candidate: values.candidate || null,
      datasetFile: values.dataset || null,
      repeat: Number(values.repeat),
      calibrationFile: values.calibration || null,
      outJson: values['out-json'],
      outMd: values['out-md'],
      providerName: values.provider,
      timeoutMs: values['timeout-ms'] ?? null,
      saveDb: values['save-db'] || null,
      baselineLabel: values['baseline-label'] || null,
      candidateLabel: values['candidate-label'] || null,
      gitRef: values['git-ref'] || null,
      single: values.single,
    });

    if (report.kind === 'eval-run') {
      console.log(
        JSON.stringify(
          {
            kind: report.kind,
            provenance: report.provenance,
            provider: report.provider,
            repeat: report.repeat,
            variant: report.variant,
            label: report.label,
            summary: report.summary,
            ...(savedRuns ? { savedRuns } : {}),
            outJson: values['out-json'],
            outMd: values['out-md'],
          },
          null,
          2,
        ),
      );
    } else {
      const regressionReasons = detectRegressions(report);

      console.log(
        JSON.stringify(
          {
            provenance: report.provenance,
            provider: report.provider,
            repeat: report.repeat,
            baseline: {
              variant: report.baseline.variant,
              l1PassRate: report.baseline.l1PassRate,
              passAllK: report.baseline.passAllK,
              passAtK: report.baseline.passAtK,
              reviseRetentionRate: report.baseline.reviseMetrics.reviseRetentionRate,
            },
            candidate: {
              variant: report.candidate.variant,
              l1PassRate: report.candidate.l1PassRate,
              passAllK: report.candidate.passAllK,
              passAtK: report.candidate.passAtK,
              reviseRetentionRate: report.candidate.reviseMetrics.reviseRetentionRate,
            },
            pareto: report.pareto,
            regressed: regressionReasons.length > 0,
            regressionReasons,
            ...(savedRuns ? { savedRuns } : {}),
            outJson: values['out-json'],
            outMd: values['out-md'],
          },
          null,
          2,
        ),
      );
      if (values['fail-on-regression'] && regressionReasons.length > 0) {
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(error.code ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = 1;
  }
}
