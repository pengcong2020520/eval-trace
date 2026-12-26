import defaults from './defaults.json' with { type: 'json' };
import { finite, nonempty, sha256, fail } from './validation.mjs';
import { validateCalibrationArtifact } from './calibration.mjs';

function checkCalibration(candidates, { requireLive = false, calibration } = {}) {
  if (!requireLive) return;
  if (!calibration) fail('EVAL_CALIBRATION_REQUIRED');
  validateCalibrationArtifact(calibration, { rubric: calibration.rubric, model: calibration.model, modelRevision: calibration.modelRevision,
    revisionPolicy: calibration.revisionPolicy, revisionContext: calibration.revisionContext, requireLive: true });
  if (candidates.some((c) => c.calibrationFingerprint !== calibration.artifactSha256)) fail('EVAL_CALIBRATION_MISMATCH');
}

export function passHatK(successes, trials, k) {
  finite(trials, 'trials', { min: 1, max: 1000000, integer: true });
  finite(successes, 'successes', { max: trials, integer: true });
  finite(k, 'k', { min: 1, max: trials, integer: true });
  if (successes < k) return 0;
  let probability = 1;
  for (let i = 0; i < k; i++) probability *= (successes - i) / (trials - i);
  return probability;
}

export function roganGladen(observed, tpr, tnr) {
  finite(observed, 'observed', { max: 1 }); finite(tpr, 'tpr', { max: 1 }); finite(tnr, 'tnr', { max: 1 });
  const j = tpr + tnr - 1;
  if (j <= 0.1) fail('JUDGE_NOT_IDENTIFIABLE');
  return Math.max(0, Math.min(1, (observed + tnr - 1) / j));
}

export function percentile(values, q = 0.95) {
  if (!Array.isArray(values) || !values.length) fail('EVAL_EMPTY_METRICS');
  finite(q, 'quantile', { min: Number.EPSILON, max: 1 });
  values.forEach((v) => finite(v, 'latency'));
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * q) - 1];
}

export function validateCandidate(candidate, { requireLive = false } = {}) {
  nonempty(candidate?.id, 'candidate.id', 100);
  if (!['fixture', 'replay-fixture', 'live-model', 'external-agent'].includes(candidate.source) || (requireLive && candidate.source !== 'live-model')) fail('EVAL_PROVENANCE_REQUIRED');
  finite(candidate.sampleCount, 'sampleCount', { min: 1, integer: true });
  finite(candidate.accuracy, 'accuracy', { max: 1 }); finite(candidate.coverage, 'coverage', { max: 1 });
  finite(candidate.p95LatencyMs, 'p95LatencyMs'); finite(candidate.costPerValid, 'costPerValid');
  if (typeof candidate.currency !== 'string' || !/^[A-Z]{3}$/.test(candidate.currency)) fail('EVAL_CURRENCY_REQUIRED');
  if (candidate.source === 'live-model') sha256(candidate.calibrationFingerprint, 'calibrationFingerprint');
  return candidate;
}

export function paretoFrontier(candidates, options = {}) {
  if (!Array.isArray(candidates) || !candidates.length) fail('EVAL_EMPTY_METRICS');
  const ids = new Set();
  for (const c of candidates) { validateCandidate(c, options); if (ids.has(c.id)) fail('EVAL_DUPLICATE_CANDIDATE'); ids.add(c.id); }
  checkCalibration(candidates, options);
  if (new Set(candidates.map((c) => c.currency)).size !== 1 || new Set(candidates.map((c) => c.source)).size !== 1) fail('EVAL_INCOMPARABLE_CANDIDATES');
  return candidates.map((c) => {
    const dominator = candidates.find((d) => d.id !== c.id && d.accuracy >= c.accuracy && d.coverage >= c.coverage && d.p95LatencyMs <= c.p95LatencyMs && d.costPerValid <= c.costPerValid
      && (d.accuracy > c.accuracy || d.coverage > c.coverage || d.p95LatencyMs < c.p95LatencyMs || d.costPerValid < c.costPerValid));
    return { ...c, isFrontier: !dominator, dominatedBy: dominator?.id || null };
  });
}

export function checkRegression(candidate, baseline, { maxAccuracyDrop = defaults.live.maxAccuracyDrop, maxCostIncrease = defaults.live.maxCostIncrease, minAccuracy = defaults.live.minAccuracy, requireLive = false, calibration } = {}) {
  validateCandidate(candidate, { requireLive });
  if (!baseline) fail('EVAL_BASELINE_REQUIRED');
  validateCandidate(baseline, { requireLive });
  checkCalibration([candidate, baseline], { requireLive, calibration });
  finite(maxAccuracyDrop, 'maxAccuracyDrop', { max: 1 }); finite(maxCostIncrease, 'maxCostIncrease'); finite(minAccuracy, 'minAccuracy', { max: 1 });
  if (candidate.currency !== baseline.currency || candidate.source !== baseline.source) fail('EVAL_INCOMPARABLE_CANDIDATES');
  const violations = [];
  if (candidate.accuracy < minAccuracy) violations.push('absolute accuracy below minimum');
  if (baseline.accuracy - candidate.accuracy > maxAccuracyDrop + Number.EPSILON) violations.push('accuracy regressed');
  if (baseline.costPerValid === 0 ? candidate.costPerValid > 0 : candidate.costPerValid > baseline.costPerValid * (1 + maxCostIncrease)) violations.push('cost per valid task regressed');
  if (candidate.dominatedBy) violations.push('candidate is dominated');
  return { passed: !violations.length, violations, eligibleForLive: requireLive && candidate.source === 'live-model' };
}
