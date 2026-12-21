import { existsSync } from 'node:fs';
import { saveReport } from '../core/cli-store.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { calibrateJudge, judgeFingerprint, validateRubric } from '../eval/calibration.mjs';
import { createBinaryJudge } from '../eval/judge.mjs';
import { roganGladen } from '../eval/metrics.mjs';
import { digest, fail, finite, nonempty } from '../eval/validation.mjs';

const DEFAULT_BOOTSTRAP_ITERATIONS = 2000;
const DEFAULT_BOOTSTRAP_SEED = 42;

function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function parseJsonOrJsonlText(rawText, label = 'input') {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) fail('CALIBRATION_INPUT_EMPTY', `${label} is empty`);

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      for (const key of ['records', 'annotations', 'items', 'cases', 'predictions']) {
        if (Array.isArray(parsed[key])) return parsed[key];
      }
    }
  } catch {
    // Fall through to JSONL parsing.
  }

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) fail('CALIBRATION_INPUT_EMPTY', `${label} is empty`);
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      rows.push(JSON.parse(lines[i]));
    } catch {
      fail('CALIBRATION_INPUT_INVALID', `Invalid JSON/JSONL at ${label} line ${i + 1}`);
    }
  }
  return rows;
}

export async function readJsonOrJsonl(filePath, label = 'input') {
  nonempty(filePath, label, 2048);
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    fail('EVAL_INPUT_READ_FAILED', `Cannot read ${label}: ${filePath}`);
  }
  return parseJsonOrJsonlText(text, label);
}

export async function loadRubricInput(rubricArg) {
  nonempty(rubricArg, 'rubric', 32768);
  const trimmed = rubricArg.trim();
  if (trimmed.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      fail('CALIBRATION_RUBRIC_INVALID', 'Inline rubric must be valid JSON');
    }
    return validateRubric(parsed);
  }
  if (existsSync(trimmed)) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(trimmed, 'utf8'));
    } catch {
      fail('CALIBRATION_RUBRIC_INVALID', `Cannot parse rubric file: ${trimmed}`);
    }
    return validateRubric(parsed);
  }
  return validateRubric({ id: 'inline-rubric', version: 'v1', instruction: trimmed });
}

function parseBooleanLabel(value, fieldName) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  fail('CALIBRATION_BINARY_EVIDENCE_REQUIRED', `Expected binary label for ${fieldName}`);
}

function normalizePredictionRow(row, index) {
  if (typeof row === 'boolean' || row === 0 || row === 1) {
    return parseBooleanLabel(row, `predictions[${index}]`);
  }
  if (row && typeof row === 'object') {
    for (const key of ['pass', 'judgePass', 'predictedPass', 'verdict', 'prediction']) {
      if (row[key] !== undefined) return parseBooleanLabel(row[key], `predictions[${index}].${key}`);
    }
    if (row.judgment && typeof row.judgment.pass === 'boolean') return row.judgment.pass;
  }
  fail('CALIBRATION_PREDICTIONS_INVALID', `Invalid prediction row at index ${index}`);
}

/**
 * Compute Rogan–Gladen corrected prevalence estimate and deterministic bootstrap 95% CI.
 */
export function estimateCorrectedPrevalence({
  predictions,
  tp,
  fn,
  tn,
  fp,
  iterations = DEFAULT_BOOTSTRAP_ITERATIONS,
  seed = DEFAULT_BOOTSTRAP_SEED,
  basis = 'calibration-validation-split',
}) {
  if (!Array.isArray(predictions) || !predictions.length) {
    fail('CALIBRATION_PREDICTIONS_EMPTY', 'At least one prediction is required for prevalence estimation');
  }
  finite(tp, 'tp', { min: 0, integer: true });
  finite(fn, 'fn', { min: 0, integer: true });
  finite(tn, 'tn', { min: 0, integer: true });
  finite(fp, 'fp', { min: 0, integer: true });
  finite(iterations, 'iterations', { min: 200, max: 50000, integer: true });
  finite(seed, 'seed', { min: 0, integer: true });

  const positivesTotal = tp + fn;
  const negativesTotal = tn + fp;
  if (positivesTotal < 1 || negativesTotal < 1) fail('CALIBRATION_CLASS_TOO_SMALL');

  const tpr = tp / positivesTotal;
  const tnr = tn / negativesTotal;
  const observedPasses = predictions.filter(Boolean).length;
  const observedRate = observedPasses / predictions.length;
  const correctedRate = roganGladen(observedRate, tpr, tnr);

  const rand = createRng(seed);
  const samples = [];
  const n = predictions.length;

  for (let i = 0; i < iterations; i++) {
    let predPass = 0;
    for (let j = 0; j < n; j++) {
      if (predictions[Math.floor(rand() * n)]) predPass++;
    }
    const obsStar = predPass / n;

    let tpStar = 0;
    for (let j = 0; j < positivesTotal; j++) {
      if (Math.floor(rand() * positivesTotal) < tp) tpStar++;
    }
    let tnStar = 0;
    for (let j = 0; j < negativesTotal; j++) {
      if (Math.floor(rand() * negativesTotal) < tn) tnStar++;
    }
    const tprStar = tpStar / positivesTotal;
    const tnrStar = tnStar / negativesTotal;
    const jStar = tprStar + tnrStar - 1;
    const estimate = jStar > 0.1 ? roganGladen(obsStar, tprStar, tnrStar) : roganGladen(obsStar, tpr, tnr);
    samples.push(estimate);
  }

  samples.sort((a, b) => a - b);
  const lowIndex = Math.max(0, Math.floor(0.025 * (iterations - 1)));
  const highIndex = Math.min(iterations - 1, Math.ceil(0.975 * (iterations - 1)));

  return {
    basis,
    sampleCount: n,
    observedPasses,
    observedRate,
    correctedRate,
    ci95: {
      low: samples[lowIndex],
      high: samples[highIndex],
    },
    tpr,
    tnr,
    bootstrapIterations: iterations,
    seed,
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

function normalizeBaseFields(row, index) {
  const id = row?.id ?? row?.caseId ?? row?.queueId;
  nonempty(id, `annotations[${index}].id`, 100);
  const input = typeof row?.input === 'string' ? row.input : row?.input?.text ?? row?.prompt;
  nonempty(input, `annotations[${index}].input`);
  const candidateOutput = row?.candidateOutput ?? row?.output ?? row?.actualOutput ?? row?.correctedOutput;
  nonempty(candidateOutput, `annotations[${index}].candidateOutput`);
  const baselineOutput = row?.baselineOutput ?? row?.referenceOutput ?? row?.correctedOutput ?? candidateOutput;
  nonempty(baselineOutput, `annotations[${index}].baselineOutput`);

  const humanRaw = row?.humanPass !== undefined ? row.humanPass : row?.verdict !== undefined ? row.verdict : row?.label;
  const humanPass = parseBooleanLabel(humanRaw, `annotations[${index}].humanPass`);
  return { id, input, candidateOutput, baselineOutput, humanPass };
}

function buildFixtureJudgment(row, base, { rubric, fingerprint }) {
  if (row.judgment && typeof row.judgment === 'object') {
    const orders = row.judgment.judgments;
    if (Array.isArray(orders) && orders.length === 2) {
      const firstPass = orders[0]?.candidate?.pass;
      const secondPass = orders[1]?.candidate?.pass;
      if (typeof firstPass !== 'boolean' || typeof secondPass !== 'boolean' || firstPass !== secondPass) {
        fail('CALIBRATION_ORDER_DISAGREEMENT', `Two-order disagreement on sample ${base.id}`);
      }
    }
    if (row.judgment.agreement === false) {
      fail('CALIBRATION_ORDER_DISAGREEMENT', `Two-order disagreement on sample ${base.id}`);
    }
    return {
      ...row.judgment,
      source: 'fixture',
    };
  }

  let forwardPass;
  let reversePass;
  if (row.forwardPass !== undefined || row.reversePass !== undefined) {
    forwardPass = parseBooleanLabel(row.forwardPass, `annotations[${base.id}].forwardPass`);
    reversePass = parseBooleanLabel(row.reversePass, `annotations[${base.id}].reversePass`);
  } else if (Array.isArray(row.judgeOrders) && row.judgeOrders.length === 2) {
    forwardPass = parseBooleanLabel(row.judgeOrders[0], `annotations[${base.id}].judgeOrders[0]`);
    reversePass = parseBooleanLabel(row.judgeOrders[1], `annotations[${base.id}].judgeOrders[1]`);
  } else if (row.judgePass !== undefined) {
    forwardPass = parseBooleanLabel(row.judgePass, `annotations[${base.id}].judgePass`);
    reversePass = forwardPass;
  } else {
    fail('CALIBRATION_BINARY_EVIDENCE_REQUIRED', `Fixture annotation ${base.id} missing judgePass/judgment`);
  }

  if (forwardPass !== reversePass) {
    fail('CALIBRATION_ORDER_DISAGREEMENT', `Two-order disagreement on sample ${base.id}`);
  }

  const quote = base.candidateOutput.slice(0, Math.min(80, base.candidateOutput.length));
  return {
    source: 'fixture',
    pass: forwardPass,
    agreement: true,
    rubricId: rubric.id,
    judgeFingerprint: fingerprint,
    inputSha256: digest(base.input),
    candidateSha256: digest(base.candidateOutput),
    judgments: [
      { order: 'candidate-first', candidate: { pass: forwardPass, evidenceQuotes: [quote] } },
      { order: 'baseline-first', candidate: { pass: reversePass, evidenceQuotes: [quote] } },
    ],
  };
}

/**
 * Run full judge calibration from annotations + rubric, enforcing N>=50, pos>=20, neg>=20,
 * two-order position-swapped consistency, TPR>=0.90, TNR>=0.90, and Rogan–Gladen estimation.
 */
// Stability is an extra check on the same human examples. It must never
// increase the number of people or examples credited to calibration.
export async function evaluateRepeatedPair(judge, pair, repeats, seen) {
  const attempts = [];
  let first;
  for (let index=0; index<repeats; index++) {
    const result = await judge.evaluatePair(pair);
    for (const id of result.requestIds) {
      if (seen.has(id)) fail('CALIBRATION_REQUEST_REUSED');
      seen.add(id);
    }
    if (first && (first.pass!==result.pass || first.baselinePass!==result.baselinePass)) {
      fail('CALIBRATION_REPEAT_DISAGREEMENT','Binary verdict changed between two-order trials');
    }
    first ||= result;
    attempts.push({candidate:result.pass, baseline:result.baselinePass, requestIds:result.requestIds,
      revisionEvidence:result.revisionEvidence, orderEvidenceSha256:digest(result.judgments)});
  }
  return {first,attempts};
}

export async function calibrateFromFiles({
  annotationsFile,
  rubricInput,
  outFile = 'artifacts/calibration.json',
  predictionsFile = null,
  allowFixtures = false,
  repeats = 1,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  finite(repeats,'repeats',{min:1,max:10,integer:true});
  const rawAnnotations = await readJsonOrJsonl(annotationsFile, 'annotations');
  if (repeats>1 && (allowFixtures || rawAnnotations.some(r=>r?.judgment))) {
    fail('CALIBRATION_FRESH_REPEATS_REQUIRED');
  }
  // Application receipts identify a reviewer but do not establish independent gold labels.
  if (!allowFixtures && rawAnnotations.some(row => row?.targetDataset === 'regression' ||
      row?.requiresIndependentHumanReview || row?.review?.source === 'authenticated-annotation' ||
      row?.reviewReceipt?.source === 'authenticated-annotation')) fail('CALIBRATION_LIVE_EVIDENCE_REQUIRED');
  const rubric = typeof rubricInput === 'string' ? await loadRubricInput(rubricInput) : validateRubric(rubricInput);

  if (!allowFixtures && rawAnnotations.some(r=>r?.initialReviewerId)) {
    const pairs = new Set();
    let positive=0;
    for (const r of rawAnnotations) {
      if (!r?.initialReviewerId || !r.review?.reviewerId || r.review.source!=='human-review' ||
          r.initialReviewerId===r.review.reviewerId || typeof r.humanPass!=='boolean' ||
          !r.rubric || digest(r.rubric)!==digest(rubric) ||
          r.inputSha256!==digest(r.input ?? '') || r.candidateSha256!==digest(r.candidateOutput ?? '')) {
        fail('CALIBRATION_PROVENANCE_MISMATCH');
      }
      const key=digest([r.input,r.candidateOutput]);
      if (pairs.has(key)) fail('CALIBRATION_DUPLICATE_SAMPLE');
      pairs.add(key);
      if (r.humanPass) positive++;
    }
    if (pairs.size<50) fail('CALIBRATION_SAMPLE_TOO_SMALL');
    if (positive<20 || pairs.size-positive<20) fail('CALIBRATION_CLASS_TOO_SMALL');
  }

  let model;
  let modelRevision;
  let revisionPolicy;
  let judge = null;

  if (allowFixtures) {
    model = 'fixture-judge';
    modelRevision = 'not-a-live-model';
    revisionPolicy = 'response-revision';
  } else {
    const config = resolveJudgeEnv(env);
    if (!config.apiKey || !config.model || !config.baseUrl) {
      fail(
        'JUDGE_CONFIG_REQUIRED',
        'Live calibration requires EVAL_JUDGE_URL (or JUDGE_BASE_URL), EVAL_JUDGE_API_KEY (or JUDGE_API_KEY), and EVAL_JUDGE_MODEL (or JUDGE_MODEL); pass --allow-fixtures only for offline fixture demos',
      );
    }
    model = config.model;
    modelRevision = config.modelRevision;
    revisionPolicy = config.revisionPolicy;
    judge = createBinaryJudge(config, { fetchImpl });
  }

  const fingerprint = judgeFingerprint({ rubric, model, modelRevision, revisionPolicy });
  const records = [];
  const repeatGroups = [], seenRequests = new Set();
  let consistentCount = 0;

  for (let i = 0; i < rawAnnotations.length; i++) {
    const row = rawAnnotations[i];
    const base = normalizeBaseFields(row, i);

    let judgment;
    if (allowFixtures) {
      judgment = buildFixtureJudgment(row, base, { rubric, fingerprint });
      consistentCount++;
    } else if (row.judgment && row.judgment.source === 'live-model') {
      judgment = row.judgment;
      if (judgment.agreement !== true) {
        fail('CALIBRATION_ORDER_DISAGREEMENT', `Two-order disagreement on sample ${base.id}`);
      }
      consistentCount++;
    } else {
      const trial = await evaluateRepeatedPair(judge,{
        input: base.input,
        candidateOutput: base.candidateOutput,
        baselineOutput: base.baselineOutput,
        rubric,
        admission: 'calibration',
      },repeats,seenRequests);
      judgment = trial.first;
      if (repeats>1) repeatGroups.push({id:base.id,attempts:trial.attempts});
      consistentCount++;
    }

    records.push({
      id: base.id,
      input: base.input,
      candidateOutput: base.candidateOutput,
      humanPass: base.humanPass,
      judgment,
      ...(row.review ? { review: row.review } : {}),
    });
  }

  const calibrated = calibrateJudge(records, {
    rubric,
    model,
    modelRevision,
    revisionPolicy,
    mode: allowFixtures ? 'fixture' : 'live',
  });

  const twoOrderConsistency = {
    totalEvaluated: records.length,
    consistentCount,
    disagreementCount: records.length - consistentCount,
    consistencyRate: records.length ? consistentCount / records.length : 0,
  };

  let predictionsForEstimate;
  let estimateBasis;
  if (predictionsFile) {
    const rawPredictions = await readJsonOrJsonl(predictionsFile, 'predictions');
    predictionsForEstimate = rawPredictions.map((row, idx) => normalizePredictionRow(row, idx));
    estimateBasis = 'unlabeled-predictions';
  } else {
    predictionsForEstimate = records.map((row) => row.judgment.pass);
    estimateBasis = 'calibration-validation-split';
  }

  const prevalenceEstimate = estimateCorrectedPrevalence({
    predictions: predictionsForEstimate,
    tp: calibrated.tp,
    fn: calibrated.fn,
    tn: calibrated.tn,
    fp: calibrated.fp,
    basis: estimateBasis,
  });

  const { artifactSha256: _discard, ...baseArtifact } = calibrated;
  const enriched = {
    ...baseArtifact,
    provenance: allowFixtures ? 'fixture-demo' : 'live-calibrated',
    twoOrderConsistency,
    ...(repeats>1 ? {repeatStability:{repeats,groups:repeatGroups,requestCount:seenRequests.size}} : {}),
    prevalenceEstimate,
  };
  const finalArtifact = {
    ...enriched,
    artifactSha256: digest(enriched),
  };

  if (outFile) {
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, JSON.stringify(finalArtifact, null, 2) + '\n');
  }

  return finalArtifact;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: {
        annotations: { type: 'string' },
        'save-db': { type:'string' },
        repeats: { type: 'string', default:'1' },
        rubric: { type: 'string' },
        out: { type: 'string', default: 'artifacts/calibration.json' },
        predictions: { type: 'string' },
        'allow-fixtures': { type: 'boolean', default: false },
      },
      strict: true,
    });
    if (!values.annotations || !values.rubric) {
      fail('CALIBRATION_ARGS_REQUIRED', 'Usage: eval:calibrate --annotations <json|jsonl> --rubric <file|json> [--out <calibration.json>] [--predictions <path>] [--allow-fixtures]');
    }
    const artifact = await calibrateFromFiles({
      annotationsFile: values.annotations,
      repeats: Number(values.repeats),
      rubricInput: values.rubric,
      outFile: values.out,
      predictionsFile: values.predictions || null,
      allowFixtures: values['allow-fixtures'],
    });
    const saved=values['save-db'] ? saveReport(values['save-db'],artifact) : null;
    console.log(
      JSON.stringify(
        {
          provenance: artifact.provenance,
          total: artifact.total,
          tp: artifact.tp,
          fn: artifact.fn,
          tn: artifact.tn,
          fp: artifact.fp,
          tpr: artifact.tpr,
          tnr: artifact.tnr,
          cohenKappa: artifact.cohenKappa,
          ...(saved?{savedCalibrationId:saved.id,evaluatorId:saved.evaluatorId}:{}),
          twoOrderConsistency: artifact.twoOrderConsistency,
          repeats:artifact.repeatStability?.repeats ?? 1,
          prevalenceEstimate: artifact.prevalenceEstimate,
          artifactSha256: artifact.artifactSha256,
          out: values.out,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error.code ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = 1;
  }
}
