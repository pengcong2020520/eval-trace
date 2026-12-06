import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalize } from '../scripts/replay-tap.mjs';
import { digest, nonempty, fail } from './validation.mjs';
import { validateDataset, validateSliceMetadata } from './dataset.mjs';

export const EXPORT_TARGETS = new Set(['all', 'regression', 'calibration', 'dspy']);

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SENSITIVE_PATTERNS = [
  { code: 'EXPORT_PERSONAL_PATH_DETECTED', pattern: /(?:^|[^A-Za-z0-9_])\/(?:Users|home)\/[A-Za-z0-9._-]+/ },
  { code: 'EXPORT_PERSONAL_PATH_DETECTED', pattern: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/i },
  { code: 'EXPORT_CREDENTIAL_DETECTED', pattern: /\b(?:sk-[A-Za-z0-9_-]{8,}|oc_sk_[A-Za-z0-9_-]{8,}|rtk_[A-Za-z0-9_-]{8,}|gh[op]_[A-Za-z0-9_]{8,})\b/ },
  { code: 'EXPORT_CREDENTIAL_DETECTED', pattern: /\b(?:Bearer|Basic)\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{12,}/i },
  { code: 'EXPORT_CREDENTIAL_DETECTED', pattern: /\b(?:postgres(?:ql)?|redis):\/\/[^:\s/]+:(?!\[REDACTED\])[^@\s]+@/i },
];

function failExport(code, message = code, status = 409) {
  throw Object.assign(new Error(message), { code, status });
}

export function assertNoSensitiveLeakage(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const { code, pattern } of SENSITIVE_PATTERNS) {
    if (pattern.test(serialized)) {
      failExport(code, 'Export payload contains credentials or local personal paths.', 409);
    }
  }
}

export function normalizeDatasetVersion(version = '0.1.0') {
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    failExport('INVALID_DATASET_VERSION', 'datasetVersion must be a valid semver string (e.g. 0.1.0).', 400);
  }
  return version;
}

export function dspyContentFingerprint(row) {
  const normalize = (value) => String(value).normalize('NFC').trim().split(/\s+/).filter(Boolean).join(' ');
  return digest({
    source_documents: normalize(row.source_documents),
    user_goal: normalize(row.user_goal),
  });
}

function cleanStringList(values) {
  if (!Array.isArray(values)) return [];
  return values.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
}

function extractSliceMetadata(row) {
  const candidate = {};
  if (row?.tier !== undefined) candidate.tier = row.tier;
  if (row?.caseType !== undefined) candidate.caseType = row.caseType;
  if (row?.tags !== undefined) {
    candidate.tags = row.tags;
  } else if (Array.isArray(row?.secondaryTags) && row.secondaryTags.length) {
    const normalized = [...new Set(
      row.secondaryTags
        .filter((tag) => typeof tag === 'string')
        .map((tag) => tag.trim())
        .filter((tag) => tag && tag.length <= 64 && !/[\0\r\n]/.test(tag)),
    )].slice(0, 20);
    if (normalized.length) candidate.tags = normalized;
  }
  return validateSliceMetadata(candidate);
}

export function computeSliceCounts(rows) {
  const byTier = {};
  const byCaseType = {};
  const byTag = {};
  for (const row of rows) {
    const tier = row?.tier || 'unspecified';
    byTier[tier] = (byTier[tier] || 0) + 1;
    const caseType = row?.caseType || 'unspecified';
    byCaseType[caseType] = (byCaseType[caseType] || 0) + 1;
    for (const tag of Array.isArray(row?.tags) ? row.tags : []) {
      byTag[tag] = (byTag[tag] || 0) + 1;
    }
  }
  return { byTier, byCaseType, byTag };
}

function assertRelativeBasename(filename) {
  if (typeof filename !== 'string' || !filename || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..' || filename.includes(':')) {
    failExport('INVALID_MANIFEST_FILENAME', 'Manifest file entries must be relative basenames.', 400);
  }
}

export function buildDatasetManifest({
  target,
  datasetVersion = '0.1.0',
  source = 'authenticated-annotation',
  eligibleForLive = false,
  total,
  deduplicatedCount = 0,
  skippedCount = 0,
  slices,
  files = {},
}) {
  const version = normalizeDatasetVersion(datasetVersion);
  const safeFiles = {};
  for (const [name, meta] of Object.entries(files)) {
    assertRelativeBasename(name);
    safeFiles[name] = { count: meta.count, sha256: meta.sha256 };
  }
  const content = {
    schemaVersion: 1,
    kind: 'eval-dataset-manifest',
    datasetVersion: version,
    target,
    source,
    eligibleForLive: Boolean(eligibleForLive),
    total,
    deduplicatedCount,
    skippedCount,
    slices,
    files: safeFiles,
  };
  const manifest = { ...content, sha256: digest(content) };
  assertNoSensitiveLeakage(manifest);
  return manifest;
}

function normalizeAttachmentsForExport(attachments = []) {
  if (!Array.isArray(attachments)) return [];
  return attachments.map((attachment) => {
    if (attachment?.kind === 'image') {
      return {
        path: attachment.path,
        kind: 'image',
        mime: attachment.mime,
        base64Content: attachment.base64Content,
        sha256: attachment.sha256,
      };
    }
    return {
      path: attachment.path,
      content: attachment.content,
      sha256: attachment.sha256 || (typeof attachment.content === 'string' ? digest(attachment.content) : undefined),
    };
  });
}

function normalizeL1Assertions(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    failExport('EVAL_DATASET_ASSERTION_INVALID', 'Regression case requires executable L1 assertionSpec.', 400);
  }
  const assertions = {};
  if (spec.layer !== undefined) assertions.layer = spec.layer;
  if (spec.expectedStatus !== undefined) assertions.expectedStatus = spec.expectedStatus;
  if (spec.mustReadSkill !== undefined) assertions.mustReadSkill = spec.mustReadSkill === true ? 'spec-writer' : spec.mustReadSkill;
  if (spec.minOutputFiles !== undefined) assertions.minOutputFiles = spec.minOutputFiles;
  if (spec.maxElapsedMs !== undefined) assertions.maxElapsedMs = spec.maxElapsedMs;
  if (spec.mustInclude !== undefined) assertions.mustInclude = cleanStringList(spec.mustInclude);
  if (spec.mustExclude !== undefined) assertions.mustExclude = cleanStringList(spec.mustExclude);
  if (spec.checks !== undefined) assertions.checks = spec.checks;
  return assertions;
}

function honestReviewMetadata(row) {
  const receipt = row?.reviewReceipt || row?.review || null;
  if (!receipt) return null;
  const reviewerId = receipt.reviewerId || row?.annotatorId || 'unknown-reviewer';
  const reviewedAt = receipt.reviewedAt || (typeof row?.createdAt === 'number' ? new Date(row.createdAt).toISOString() : new Date(0).toISOString());
  return {
    source: 'authenticated-annotation',
    reviewerId,
    reviewedAt,
    eligibleForLiveGold: false,
  };
}

export function exportRegressionDataset(rawCases, { datasetVersion = '0.1.0' } = {}) {
  if (!Array.isArray(rawCases)) failExport('INVALID_DATASET_INPUT', 'Cases must be an array.', 400);
  const version = normalizeDatasetVersion(datasetVersion);
  const selected = rawCases.filter((item) => (item?.targetDataset || 'regression') === 'regression');
  if (!selected.length) failExport('REVIEWED_DATASET_EMPTY', 'No regression cases available to export.', 409);

  const mapped = selected.map((row) => {
    const prompt = row?.input?.text ?? row?.prompt;
    const revision = row?.input?.revision ?? row?.revision ?? '';
    const attachments = normalizeAttachmentsForExport(row?.input?.attachments ?? row?.attachments ?? []);
    const l1Assertions = normalizeL1Assertions(row?.assertionSpec ?? row?.l1Assertions);
    const sliceMetadata = extractSliceMetadata(row);
    const review = honestReviewMetadata(row);
    return {
      id: row?.id,
      source: 'authenticated-annotation',
      prompt,
      ...(revision ? { revision } : {}),
      ...(attachments.length ? { attachments } : {}),
      l1Assertions,
      ...sliceMetadata,
      ...(Array.isArray(row?.rubricIds) && row.rubricIds.length ? { rubricIds: row.rubricIds } : {}),
      ...(row?.securityAssertions ? { securityAssertions: row.securityAssertions } : {}),
      ...(review ? { review } : {}),
    };
  });

  // Verify strict compatibility with app/eval/dataset.mjs before emitting.
  validateDataset(mapped, { mode: 'fixture' });
  assertNoSensitiveLeakage(mapped);

  const slices = computeSliceCounts(mapped);
  const fileDocument = {
    schemaVersion: 1,
    target: 'regression',
    source: 'authenticated-annotation',
    eligibleForLive: false,
    provenanceNotice: 'Exported from authenticated application annotations. Independent human-review provenance is required before live evaluation admission.',
    datasetVersion: version,
    cases: mapped,
  };
  const fileText = JSON.stringify(fileDocument, null, 2) + '\n';
  const manifest = buildDatasetManifest({
    target: 'regression',
    datasetVersion: version,
    source: 'authenticated-annotation',
    eligibleForLive: false,
    total: mapped.length,
    deduplicatedCount: 0,
    skippedCount: rawCases.length - selected.length,
    slices,
    files: { 'regression.json': { count: mapped.length, sha256: digest(fileText) } },
  });

  const payload = { ...fileDocument, manifest };
  const sha256 = digest(payload);
  assertNoSensitiveLeakage(payload);
  return { ...payload, sha256 };
}

function canonicalizeCalibrationInput(rawInput, fallbackPrompt = '') {
  if (typeof rawInput === 'string' && rawInput.trim()) return rawInput;
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const text = typeof rawInput.text === 'string' ? rawInput.text : fallbackPrompt;
    nonempty(text, 'calibration input text');
    const attachments = Array.isArray(rawInput.attachments)
      ? rawInput.attachments.map((item) => ({
        path: item.path,
        sha256: item.sha256 || (typeof item.content === 'string' ? digest(item.content) : ''),
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.mime ? { mime: item.mime } : {}),
      }))
      : [];
    return canonicalize({
      text,
      revision: typeof rawInput.revision === 'string' ? rawInput.revision : '',
      attachments,
    });
  }
  nonempty(fallbackPrompt, 'calibration input');
  return fallbackPrompt;
}

export function exportCalibrationDataset(rawCases, { datasetVersion = '0.1.0' } = {}) {
  if (!Array.isArray(rawCases)) failExport('INVALID_DATASET_INPUT', 'Cases must be an array.', 400);
  const version = normalizeDatasetVersion(datasetVersion);
  const selected = rawCases.filter((item) => item?.targetDataset === 'calibration' || typeof item?.humanPass === 'boolean');
  if (!selected.length) failExport('REVIEWED_DATASET_EMPTY', 'No calibration cases available to export.', 409);

  const seenPairs = new Set();
  const seenIds = new Set();
  const records = [];
  let deduplicatedCount = 0;

  for (const row of selected) {
    nonempty(row?.id, 'calibration.id', 100);
    const input = canonicalizeCalibrationInput(row.input, row.prompt);
    const candidateOutput = typeof row.candidateOutput === 'string' ? row.candidateOutput : '';
    if (!candidateOutput.trim()) {
      failExport('CALIBRATION_CANDIDATE_OUTPUT_MISSING', `Calibration case ${row.id} has no candidateOutput.`, 409);
    }
    const inputSha256 = digest(input);
    const candidateSha256 = digest(candidateOutput);
    const pairKey = digest({ input, output: candidateOutput });
    if (seenIds.has(row.id) || seenPairs.has(pairKey)) {
      deduplicatedCount++;
      continue;
    }
    seenIds.add(row.id);
    seenPairs.add(pairKey);

    const humanPass = typeof row.humanPass === 'boolean' ? row.humanPass : row.verdict === 1;
    const review = honestReviewMetadata(row) || {
      source: 'authenticated-annotation',
      reviewerId: row.annotatorId || 'unknown-reviewer',
      reviewedAt: typeof row.createdAt === 'number' ? new Date(row.createdAt).toISOString() : new Date(0).toISOString(),
      eligibleForLiveGold: false,
    };
    const reviewReceipt = {
      source: 'authenticated-annotation',
      reviewerId: review.reviewerId,
      reviewedAt: review.reviewedAt,
      caseId: row.id,
      sourceQueueId: row.sourceQueueId || null,
      evidence: row.evidence || 'authenticated-annotation',
      requiresIndependentHumanReview: true,
    };
    const sliceMetadata = extractSliceMetadata(row);
    const rubric = row?.assertionSpec?.rubric || row?.rubric || null;

    records.push({
      id: row.id,
      input,
      candidateOutput,
      inputSha256,
      candidateSha256,
      humanPass,
      review,
      reviewReceipt,
      ...(rubric ? { rubric } : {}),
      judgment: null,
      status: 'awaiting-judge-and-independent-human-review',
      ...sliceMetadata,
    });
  }

  assertNoSensitiveLeakage(records);

  const positive = records.filter((record) => record.humanPass === true).length;
  const negative = records.length - positive;
  const classBalance = {
    positive,
    negative,
    total: records.length,
    meetsLiveMinimums: records.length >= 50 && positive >= 20 && negative >= 20,
  };
  const slices = {
    ...computeSliceCounts(records),
    byVerdict: { positive, negative },
  };
  const fileDocument = {
    schemaVersion: 1,
    target: 'calibration',
    status: 'awaiting-judge-and-independent-human-review',
    source: 'authenticated-annotation',
    eligibleForLiveCalibration: false,
    requiresIndependentHumanReview: true,
    admissionNotice: 'Authenticated application annotations are audit records, not independent human-review gold. An independent human reviewer must verify labels and provenance before promoting records to review.source="human-review" for live judge calibration.',
    datasetVersion: version,
    classBalance,
    records,
  };
  const fileText = JSON.stringify(fileDocument, null, 2) + '\n';
  const manifest = buildDatasetManifest({
    target: 'calibration',
    datasetVersion: version,
    source: 'authenticated-annotation',
    eligibleForLive: false,
    total: records.length,
    deduplicatedCount,
    skippedCount: rawCases.length - selected.length,
    slices,
    files: { 'calibration.json': { count: records.length, sha256: digest(fileText) } },
  });

  const payload = { ...fileDocument, manifest };
  const sha256 = digest(payload);
  assertNoSensitiveLeakage(payload);
  return { ...payload, sha256 };
}

export function parseSplitRatios(input = [0.6, 0.2, 0.2]) {
  const parts = typeof input === 'string'
    ? input.split(',').map((part) => Number(part.trim()))
    : Array.isArray(input) ? input.map(Number) : null;
  if (!parts || parts.length !== 3 || parts.some((value) => !Number.isFinite(value) || value <= 0 || value >= 1)) {
    failExport('INVALID_SPLIT_RATIOS', 'Split ratios must be three positive numbers summing to 1 (e.g. 0.6,0.2,0.2).', 400);
  }
  const sum = parts[0] + parts[1] + parts[2];
  if (Math.abs(sum - 1) > 1e-6) {
    failExport('INVALID_SPLIT_RATIOS', 'Split ratios must sum to 1.', 400);
  }
  return parts;
}

function mapRowToDspy(row) {
  nonempty(row?.id, 'dspy.id', 100);
  const mustInclude = cleanStringList(row?.must_include ?? row?.assertionSpec?.mustInclude ?? row?.l1Assertions?.mustInclude);
  const mustExclude = cleanStringList(row?.must_exclude ?? row?.assertionSpec?.mustExclude ?? row?.l1Assertions?.mustExclude);
  if (!mustInclude.length && !mustExclude.length) return null;

  let sourceDocuments;
  let userGoal;
  if (typeof row?.source_documents === 'string' && row.source_documents.trim() && typeof row?.user_goal === 'string' && row.user_goal.trim()) {
    sourceDocuments = row.source_documents;
    userGoal = row.user_goal;
  } else {
    const prompt = row?.input?.text ?? row?.prompt;
    const revision = row?.input?.revision ?? row?.revision ?? '';
    const attachments = Array.isArray(row?.input?.attachments ?? row?.attachments) ? (row?.input?.attachments ?? row?.attachments) : [];
    const textAttachments = attachments.filter((item) => item?.kind !== 'image' && typeof item?.content === 'string' && item.content.trim());
    nonempty(prompt, 'dspy prompt');
    if (textAttachments.length) {
      sourceDocuments = textAttachments.map((item) => `[${item.path}]\n${item.content}`).join('\n\n');
      userGoal = revision ? `${prompt}\nRevision: ${revision}` : prompt;
    } else {
      sourceDocuments = prompt;
      userGoal = revision ? `Revise specification: ${revision}` : 'Write a grounded specification satisfying the source requirements.';
    }
  }

  const review = honestReviewMetadata(row);
  const sliceMetadata = extractSliceMetadata(row);
  return {
    id: row.id,
    source: 'authenticated-annotation',
    source_documents: sourceDocuments,
    user_goal: userGoal,
    must_include: mustInclude,
    must_exclude: mustExclude,
    ...sliceMetadata,
    ...(review ? { review } : {}),
  };
}

export function exportDspySplits(rawCases, {
  datasetVersion = '0.1.0',
  ratios = [0.6, 0.2, 0.2],
  minPerSplit = 1,
  seed = 'eval-trace-dspy-v1',
} = {}) {
  if (!Array.isArray(rawCases)) failExport('INVALID_DATASET_INPUT', 'Cases must be an array.', 400);
  const version = normalizeDatasetVersion(datasetVersion);
  const parsedRatios = parseSplitRatios(ratios);
  if (!Number.isSafeInteger(minPerSplit) || minPerSplit < 1) {
    failExport('INVALID_MIN_PER_SPLIT', 'minPerSplit must be a positive integer.', 400);
  }
  nonempty(seed, 'seed', 200);

  const unique = [];
  const seenIds = new Set();
  const seenFingerprints = new Set();
  let deduplicatedCount = 0;
  let skippedCount = 0;

  for (const row of rawCases) {
    const mapped = mapRowToDspy(row);
    if (!mapped) {
      skippedCount++;
      continue;
    }
    const fingerprint = dspyContentFingerprint(mapped);
    if (seenIds.has(mapped.id) || seenFingerprints.has(fingerprint)) {
      deduplicatedCount++;
      continue;
    }
    seenIds.add(mapped.id);
    seenFingerprints.add(fingerprint);
    unique.push({ row: mapped, fingerprint });
  }

  const total = unique.length;
  const valCount = Math.floor(total * parsedRatios[1]);
  const holdoutCount = Math.floor(total * parsedRatios[2]);
  const trainCount = total - valCount - holdoutCount;
  if (total < minPerSplit * 3 || trainCount < minPerSplit || valCount < minPerSplit || holdoutCount < minPerSplit) {
    failExport(
      'DSPY_SPLIT_SAMPLE_TOO_SMALL',
      `Need enough unique examples to place at least ${minPerSplit} per split under ratios ${parsedRatios.join('/')}; got ${total} unique examples (train=${trainCount}, val=${valCount}, holdout=${holdoutCount}).`,
      409,
    );
  }

  const ordered = unique
    .map((entry) => ({ ...entry, orderKey: digest({ seed, fingerprint: entry.fingerprint }) }))
    .sort((a, b) => a.orderKey.localeCompare(b.orderKey))
    .map((entry) => entry.row);

  const train = ordered.slice(0, trainCount);
  const val = ordered.slice(trainCount, trainCount + valCount);
  const holdout = ordered.slice(trainCount + valCount);

  // Post-condition leakage guard: zero ID or normalized content overlap across splits.
  const verifyIds = new Set();
  const verifyInputs = new Set();
  for (const splitRows of [train, val, holdout]) {
    if (splitRows.length < minPerSplit) failExport('DSPY_SPLIT_SAMPLE_TOO_SMALL', 'Split fell below minPerSplit.', 409);
    for (const row of splitRows) {
      const fp = dspyContentFingerprint(row);
      if (verifyIds.has(row.id) || verifyInputs.has(fp)) {
        failExport('DATA_LEAKAGE', 'Cross-split ID or normalized input overlap detected.', 409);
      }
      verifyIds.add(row.id);
      verifyInputs.add(fp);
    }
  }

  const jsonl = {
    train: train.map((row) => JSON.stringify(row)).join('\n') + '\n',
    val: val.map((row) => JSON.stringify(row)).join('\n') + '\n',
    holdout: holdout.map((row) => JSON.stringify(row)).join('\n') + '\n',
  };
  assertNoSensitiveLeakage(jsonl);

  const splitDigests = {
    train: digest(jsonl.train),
    val: digest(jsonl.val),
    holdout: digest(jsonl.holdout),
  };
  const allRows = [...train, ...val, ...holdout];
  const inputFingerprint = digest(allRows.map(dspyContentFingerprint));
  const slices = {
    ...computeSliceCounts(allRows),
    bySplit: { train: train.length, val: val.length, holdout: holdout.length },
  };
  const manifest = buildDatasetManifest({
    target: 'dspy',
    datasetVersion: version,
    source: 'authenticated-annotation',
    eligibleForLive: false,
    total: allRows.length,
    deduplicatedCount,
    skippedCount,
    slices,
    files: {
      'train.jsonl': { count: train.length, sha256: splitDigests.train },
      'val.jsonl': { count: val.length, sha256: splitDigests.val },
      'holdout.jsonl': { count: holdout.length, sha256: splitDigests.holdout },
    },
  });

  const payload = {
    schemaVersion: 1,
    target: 'dspy',
    source: 'authenticated-annotation',
    eligibleForLiveCompile: false,
    admissionNotice: 'Authenticated application annotations can be validated with compile_skill.py --mode validate-only. Independent human-review provenance and >=20 holdout samples remain required before live DSPy compilation.',
    datasetVersion: version,
    ratios: parsedRatios,
    seed,
    counts: {
      train: train.length,
      val: val.length,
      holdout: holdout.length,
      total: allRows.length,
      deduplicated: deduplicatedCount,
      skipped: skippedCount,
    },
    inputFingerprint,
    splitDigests,
    splits: { train, val, holdout },
    jsonl,
    manifest,
  };
  const sha256 = digest(payload);
  assertNoSensitiveLeakage(payload);
  return { ...payload, sha256 };
}

export function extractInputCases(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.cases)) return raw.cases;
    if (Array.isArray(raw.records)) return raw.records;
  }
  failExport('INVALID_DATASET_INPUT', 'Input JSON must be an array or an object containing cases/records.', 400);
}

export function exportDatasetTarget(rawCases, {
  target = 'all',
  datasetVersion = '0.1.0',
  ratios = [0.6, 0.2, 0.2],
  minPerSplit = 1,
  seed = 'eval-trace-dspy-v1',
} = {}) {
  try {
    if (!EXPORT_TARGETS.has(target)) {
      failExport('INVALID_EXPORT_TARGET', `Unsupported export target: ${String(target)}`, 400);
    }
    if (target === 'regression') return exportRegressionDataset(rawCases, { datasetVersion });
    if (target === 'calibration') return exportCalibrationDataset(rawCases, { datasetVersion });
    if (target === 'dspy') return exportDspySplits(rawCases, { datasetVersion, ratios, minPerSplit, seed });
    if (!Array.isArray(rawCases) || !rawCases.length) failExport('REVIEWED_DATASET_EMPTY', 'No reviewed cases available to export.', 409);
    const dataset = { schemaVersion: 1, source: 'reviewed-application-cases', cases: rawCases };
    const bytes = JSON.stringify(dataset);
    return { ...dataset, sha256: digest(bytes) };
  } catch (error) {
    if (!Number.isInteger(error?.status) && /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '')) error.status = 400;
    throw error;
  }
}

export async function writeDatasetExportBundle(exported, outDir) {
  if (!outDir || typeof outDir !== 'string') fail('EVAL_OUT_DIR_REQUIRED', 'outDir is required');
  await mkdir(outDir, { recursive: true });
  const written = [];
  if (exported.target === 'regression') {
    const { manifest: _m, sha256: _s, ...fileDocument } = exported;
    await writeFile(path.join(outDir, 'regression.json'), JSON.stringify(fileDocument, null, 2) + '\n', 'utf8');
    written.push('regression.json');
  } else if (exported.target === 'calibration') {
    const { manifest: _m, sha256: _s, ...fileDocument } = exported;
    await writeFile(path.join(outDir, 'calibration.json'), JSON.stringify(fileDocument, null, 2) + '\n', 'utf8');
    written.push('calibration.json');
  } else if (exported.target === 'dspy') {
    await writeFile(path.join(outDir, 'train.jsonl'), exported.jsonl.train, 'utf8');
    await writeFile(path.join(outDir, 'val.jsonl'), exported.jsonl.val, 'utf8');
    await writeFile(path.join(outDir, 'holdout.jsonl'), exported.jsonl.holdout, 'utf8');
    written.push('train.jsonl', 'val.jsonl', 'holdout.jsonl');
  } else {
    failExport('INVALID_EXPORT_TARGET', 'Bundle export requires target regression, calibration, or dspy.', 400);
  }
  await writeFile(path.join(outDir, 'dataset-manifest.json'), JSON.stringify(exported.manifest, null, 2) + '\n', 'utf8');
  written.push('dataset-manifest.json');
  return written;
}
