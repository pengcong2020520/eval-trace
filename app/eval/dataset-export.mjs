import { redact } from '../observability/redaction.mjs';
import { normalizeAttachments } from '../runtime/text-attachments.mjs';
import { judgeInput, validateRubric } from './calibration.mjs';
import { validateDataset, validateSliceMetadata } from './dataset.mjs';
import { assertDisjointSplits, caseInputFingerprint } from './split-identity.mjs';
import { digest, fail, nonempty, timestamp } from './validation.mjs';

const targets = new Set(['all', 'regression', 'calibration', 'optimization']);
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
// Require a username after the home root. A regex character class in a redline check is not a username.
const personalPath = /(?:^|[^\w])(?:\/(?:Users|home)\/|[a-z]:[\\/]+Users[\\/]+)[\p{L}\p{N}_.~-]/iu;
const credential = /\b(?:api[-_]?key|access[-_]?token|password|secret|authorization)\s*[:=]\s*(?!\[REDACTED\])[^\s]+|-----BEGIN [\w ]*PRIVATE KEY-----|\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/i;

export function validateDatasetVersion(datasetVersion) {
  if (typeof datasetVersion !== 'string' || datasetVersion.length > 80 || !versionPattern.test(datasetVersion)) fail('INVALID_DATASET_VERSION');
}

function conflict(code) {
  throw Object.assign(new Error(code), { code, status: 409 });
}

// Check individual fields before serializing so JSON escaping cannot hide paths or secrets.
export function assertSafeExport(value, redactor = redact, depth = 0) {
  if (depth > 32) fail('INVALID_DATASET_INPUT');
  if (typeof value === 'string') {
    if (personalPath.test(value)) conflict('EXPORT_PERSONAL_PATH_DETECTED');
    if (credential.test(value) || redactor.text(value) !== value) conflict('EXPORT_SENSITIVE_DATA_DETECTED');
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:password|passwd|secret|api[-_]?key|(?:access|refresh|auth)[-_]?token|authorization|cookie|private[-_]?key)$/i.test(key) &&
          child !== '[REDACTED]') conflict('EXPORT_SENSITIVE_DATA_DETECTED');
      assertSafeExport(key, redactor, depth + 1);
      assertSafeExport(child, redactor, depth + 1);
    }
  }
}

function count(values) {
  const valuesByKey = new Map();
  for (const key of values) valuesByKey.set(key, (valuesByKey.get(key) || 0) + 1);
  return Object.fromEntries([...valuesByKey].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export function slices(rows) {
  return {
    byTier: count(rows.map(row => row.tier ?? 'unspecified')),
    byCaseType: count(rows.map(row => row.caseType ?? 'unspecified')),
    byTag: count(rows.flatMap(row => row.tags ?? [])),
    bySourceBucket: count(rows.map(row => row.sourceBucket ?? 'unspecified')),
  };
}

function provenance(row) {
  const receipt = row.reviewReceipt;
  if (receipt?.source !== 'authenticated-annotation') fail('EVAL_DATASET_PROVENANCE_REQUIRED');
  const review = {
    source: receipt.source,
    reviewerId: nonempty(receipt.reviewerId, 'reviewerId', 100),
    reviewedAt: timestamp(receipt.reviewedAt, 'reviewedAt'),
    eligibleForLiveGold: false,
  };
  return {
    id: nonempty(row.id, 'case.id', 100), source: receipt.source, review,
    ...(row.sourceQueueId ? { sourceQueueId: row.sourceQueueId } : {}),
    ...(row.sourceBucket ? { sourceBucket: row.sourceBucket } : {}),
    ...(row.sampling ? { sampling: row.sampling } : {}),
    ...(row.evidence ? { evidence: row.evidence } : {}),
    ...validateSliceMetadata(row),
  };
}

function regressionCase(row) {
  if (row.assertionSpec?.layer !== 'L1') fail('EVAL_DATASET_ASSERTION_INVALID');
  return {
    ...provenance(row),
    prompt: row.input?.text, revision: row.input?.revision ?? '', attachments: row.input?.attachments ?? [],
    l1Assertions: row.assertionSpec,
    ...(row.rubricIds ? { rubricIds: row.rubricIds } : {}),
    ...(row.securityAssertions ? { securityAssertions: row.securityAssertions } : {}),
    ...(row.tddStatus ? { tddStatus: row.tddStatus } : {}),
    ...(row.blindReview ? { traceId:row.traceId, primaryFailure:row.primaryFailure,
      expectedBehavior:row.correctedOutput, evidenceSha256:row.blindReview.evidenceSha256,
      assertionScope:row.acquisition ? 'sent-assistant-messages' : 'response' } : {}),
  };
}

// A confirmed blind failure has one case ID and two independent projections.
export function calibrationProjection(row) {
  if (row.targetDataset === 'calibration') return row;
  if (row.blindReview?.rubric) return { ...row, targetDataset:'calibration',
    assertionSpec:{ layer:'L2', rubric:row.blindReview.rubric } };
  return null;
}

export function calibrationRecord(row) {
  if (row.assertionSpec?.layer !== 'L2') fail('CALIBRATION_RUBRIC_REQUIRED');
  if (![0, 1].includes(row.verdict)) fail('BINARY_VERDICT_REQUIRED');
  const rubric = validateRubric(row.assertionSpec.rubric);
  const text = nonempty(row.input?.text, 'input.text');
  const revision = row.input.revision ?? '';
  if (typeof revision !== 'string') fail('EVAL_DATASET_INVALID');
  const attachments = normalizeAttachments(row.input.attachments ?? []);
  const input = nonempty(judgeInput({ prompt: text, revision, attachments }), 'input');
  const candidateOutput = nonempty(row.candidateOutput, 'candidateOutput');
  const baselineOutput = nonempty(row.correctedOutput, 'correctedOutput');
  const meta = provenance(row);
  return {
    ...meta, input, candidateOutput, baselineOutput, rubric, humanPass: row.verdict === 1,
    inputSha256: digest(input), candidateSha256: digest(candidateOutput),
    reviewReceipt: { ...row.reviewReceipt, caseId: row.id, requiresIndependentHumanReview: true },
    requiresIndependentHumanReview: true, judgment: null,
  };
}

// Keep the lowest ID for equivalent inputs. Conflicting labels or checks need manual resolution.
function deduplicate(rows, identity, outcome) {
  const byInput = new Map(), byId = new Map();
  for (const row of [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const key = identity(row);
    if (byId.has(row.id) && byId.get(row.id) !== key) conflict('EVAL_DATASET_DUPLICATE_ID');
    byId.set(row.id, key);
    const previous = byInput.get(key);
    if (!previous) byInput.set(key, row);
    else if (digest(outcome(row)) !== digest(outcome(previous))) conflict('CONFLICTING_DUPLICATE_INPUT');
  }
  return [...byInput.values()];
}

export function parseSplitRatios(value = [0.6, 0.2, 0.2]) {
  const ratios = typeof value === 'string' ? value.split(',').map(Number) : value;
  if (!Array.isArray(ratios) || ratios.length !== 3 || ratios.some(n => !Number.isFinite(n) || n <= 0 || n >= 1)
      || Math.abs(ratios.reduce((sum, n) => sum + n, 0) - 1) > 1e-8) fail('INVALID_SPLIT_RATIOS');
  return ratios;
}

function partition(rows, { ratios, seed, minPerSplit }) {
  if (rows.length < 3 * minPerSplit) conflict('SPLIT_SAMPLE_TOO_SMALL');
  const ordered = rows.map(row => ({ row, order: digest([seed, caseInputFingerprint(row)]) }))
    .sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0).map(entry => entry.row);
  // Guarantee the minimum, then assign each remaining slot to the largest deficit.
  const sizes = ratios.map(() => minPerSplit);
  for (let n = 3 * minPerSplit; n < rows.length; n++) {
    const gaps = ratios.map((ratio, i) => ratio * rows.length - sizes[i]);
    sizes[gaps.indexOf(Math.max(...gaps))]++;
  }
  const [a, b] = sizes;
  const splits = { train: ordered.slice(0, a), val: ordered.slice(a, a + b), holdout: ordered.slice(a + b) };
  assertDisjointSplits(splits.train, splits.val, splits.holdout);
  return splits;
}

export function bundleDocuments(payload) {
  const { manifest, sha256, splits, ...common } = payload;
  if (common.target === 'optimization') {
    return Object.fromEntries(['train', 'val', 'holdout'].map(split => [
      split + '.json', { ...common, split, cases: splits[split] },
    ]));
  }
  return { [common.target + '.json']: common };
}

export const fileText = document => JSON.stringify(document, null, 2) + '\n';

export function describeFiles(payload) {
  return Object.fromEntries(Object.entries(bundleDocuments(payload)).map(([filename, document]) => {
    const rows = document.cases ?? document.records;
    return [filename, { count: rows.length, sha256: digest(fileText(document)), slices: slices(rows) }];
  }));
}

export function exportDatasetTarget(cases, options = {}, redactor = redact) {
  const { datasetVersion = '0.1.0', seed = 'eval-trace-v1', minPerSplit = 1 } = options;
  // Accept the former #19 name as an alias, always emitting Node optimizer JSON.
  const target = options.target === undefined ? 'all' : ['dspy', 'optimizer'].includes(options.target) ? 'optimization' : options.target;
  if (!targets.has(target)) fail('INVALID_EXPORT_TARGET');
  if (target !== 'optimization' && ['seed', 'ratios', 'minPerSplit'].some(key => options[key] !== undefined)) fail('INVALID_EXPORT_OPTIONS');
  if (target === 'all' && options.datasetVersion !== undefined) fail('INVALID_EXPORT_OPTIONS');
  validateDatasetVersion(datasetVersion);
  if (!Array.isArray(cases) || !cases.length) conflict('REVIEWED_DATASET_EMPTY');
  if (target === 'all') {
    const dataset = { schemaVersion: 1, source: 'reviewed-application-cases', cases };
    assertSafeExport(dataset, redactor);
    return { ...dataset, sha256: digest(JSON.stringify(dataset)) };
  }

  const destination = target === 'calibration' ? 'calibration' : 'regression';
  if (cases.some(row => !['regression', 'calibration'].includes(row?.targetDataset))) fail('INVALID_DATASET_TARGET');
  const selected = destination === 'calibration' ? cases.map(calibrationProjection).filter(Boolean)
    : cases.filter(row => row.targetDataset === destination &&
      !(target === 'optimization' && row.blindReview));
  if (!selected.length) conflict('REVIEWED_DATASET_EMPTY');
  assertSafeExport(selected, redactor);
  const base = { schemaVersion: 1, target, datasetVersion, source: 'authenticated-annotation', eligibleForLive: false };
  let rows, payload, splitPolicy;
  if (target === 'calibration') {
    rows = deduplicate(selected.map(calibrationRecord),
      row => digest([row.input, row.candidateOutput, row.rubric]),
      row => [row.humanPass, row.baselineOutput]);
    const positive = rows.filter(row => row.humanPass).length;
    payload = {
      ...base, requiresIndependentHumanReview: true, eligibleForLiveCalibration: false,
      status: 'awaiting-independent-human-review',
      classBalance: { positive, negative: rows.length - positive, total: rows.length },
      records: rows,
    };
  } else {
    rows = selected.map(regressionCase);
    if (target === 'regression') {
      validateDataset(rows);
      payload = { ...base, cases: rows };
    } else {
      nonempty(seed, 'seed', 200);
      if (!Number.isSafeInteger(minPerSplit) || minPerSplit < 1) fail('INVALID_MIN_PER_SPLIT');
      splitPolicy = { ratios: parseSplitRatios(options.ratios), seed, minPerSplit };
      // Validate before deduplication so a malformed duplicate cannot hide a bad attachment.
      for (const row of rows) validateDataset([row]);
      rows = deduplicate(rows, caseInputFingerprint,
        row => [row.l1Assertions, row.revision, row.securityAssertions ?? null, row.rubricIds ?? []]);
      const reserved = new Set(cases.filter(calibrationProjection).map(caseInputFingerprint));
      if (rows.some(row => reserved.has(caseInputFingerprint(row)))) conflict('CALIBRATION_DATASET_OVERLAP');
      payload = { ...base, splits: partition(rows, splitPolicy) };
    }
  }

  const content = {
    ...base, kind: 'eval-dataset-manifest',
    total: rows.length, skippedCount: cases.length - selected.length, deduplicatedCount: selected.length - rows.length,
    slices: slices(rows), ...(splitPolicy ? { splitPolicy } : {}),
    ...(payload.classBalance ? { classBalance: payload.classBalance } : {}),
    files: describeFiles(payload),
  };
  const manifest = { ...content, sha256: digest(content) };
  assertSafeExport(manifest, redactor);
  return { ...payload, manifest, sha256: digest({ ...payload, manifest }) };
}
