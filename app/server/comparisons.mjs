import { createHash, randomInt, randomUUID } from 'node:crypto';
import { percentile } from '../eval/metrics.mjs';
import { createRedactor } from '../observability/redaction.mjs';
import { formatTriageItem } from './triage.mjs';

export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 32 * 1024;
export const MAX_ARTIFACT_PREVIEW_BYTES = 16 * 1024;
export const MAX_LIST_RUNS_LIMIT = 200;

export const VALID_PROVIDERS = new Set(['replay', 'external', 'native']);
export const VALID_PROVENANCES = new Set(['replay-fixture', 'external-agent', 'live-model']);
export const VALID_DECISIONS = new Set(['improved', 'regressed', 'needs_work', 'same']);
export const VALID_BUCKETS = new Set(['all', 'regressed', 'stillFailing', 'fixed', 'passing']);

const BUCKET_ORDER = {
  regressed: 0,
  stillFailing: 1,
  fixed: 2,
  passing: 3,
};

const DEFAULT_REDACTOR = createRedactor();

function fail(status, code, message = code) {
  throw Object.assign(new Error(message), { status, code });
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function parseJson(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw error;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value, name, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(400, 'INVALID_REQUEST', `${name} must be a nonempty string up to ${max} characters.`);
  }
  return value.trim();
}

function optionalString(value, name, max = 2000) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) {
    fail(400, 'INVALID_REQUEST', `${name} must be a string up to ${max} characters.`);
  }
  const trimmed = value.trim();
  return trimmed || null;
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function truncateUtf8(value, maxBytes) {
  if (typeof value !== 'string') return { text: '', truncated: false };
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return { text: value, truncated: false };
  }
  const clipped = Buffer.from(value, 'utf8')
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
  return { text: clipped, truncated: true };
}

function preserveHexDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{32,64}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
}

function normalizeProvider(rawProvider, rawProvenance, rawSource) {
  if (typeof rawProvider === 'string' && VALID_PROVIDERS.has(rawProvider)) return rawProvider;
  const hint = rawProvenance || rawSource;
  if (hint === 'replay-fixture' || hint === 'fixture') return 'replay';
  if (hint === 'external-agent') return 'external';
  if (hint === 'live-model') return 'native';
  if (rawProvider !== undefined && rawProvider !== null) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', `Unsupported provider: ${rawProvider}`);
  }
  return 'replay';
}

function normalizeProvenance(rawProvenance, rawSource, provider) {
  if (typeof rawProvenance === 'string' && VALID_PROVENANCES.has(rawProvenance)) return rawProvenance;
  if (rawProvenance === 'fixture' || rawSource === 'fixture') return 'replay-fixture';
  if (rawSource === 'external-agent') return 'external-agent';
  if (rawSource === 'live-model') return 'live-model';
  if (rawProvenance !== undefined && rawProvenance !== null) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', `Unsupported provenance: ${rawProvenance}`);
  }
  return provider === 'native' ? 'live-model' : provider === 'external' ? 'external-agent' : 'replay-fixture';
}

function inferAgentId(explicitAgentId, variant) {
  const explicit = optionalString(explicitAgentId, 'agentId', 160);
  if (explicit) return explicit;
  if (typeof variant === 'string' && variant.includes('@')) {
    const prefix = variant.slice(0, variant.indexOf('@')).trim();
    if (prefix) return prefix;
  }
  return 'default-agent';
}

function aggregateTrialUsage(trials) {
  const usages = trials
    .map((trial) => trial?.usage || trial?.observedUsage)
    .filter((usage) => isPlainObject(usage));
  if (!usages.length) return null;

  const hasInput = usages.every((u) => Number.isFinite(u.inputTokens));
  const hasOutput = usages.every((u) => Number.isFinite(u.outputTokens));
  const inputTokens = hasInput ? usages.reduce((sum, u) => sum + u.inputTokens, 0) : null;
  const outputTokens = hasOutput ? usages.reduce((sum, u) => sum + u.outputTokens, 0) : null;

  const currencies = new Set(usages.map((u) => u.currency).filter((c) => typeof c === 'string' && c.trim()));
  const currency = currencies.size === 1 ? [...currencies][0] : null;
  const hasCost =
    usages.length === trials.length &&
    Boolean(currency) &&
    usages.every((u) => Number.isFinite(u.estimatedCost));
  const estimatedCost = hasCost ? usages.reduce((sum, u) => sum + u.estimatedCost, 0) : null;
  const source = usages.find((u) => typeof u.source === 'string')?.source || null;

  return {
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
    estimatedCost,
    currency,
    ...(source ? { source } : {}),
  };
}

function normalizeUsage(rawUsage, redactor) {
  if (!isPlainObject(rawUsage)) return null;
  const clean = redactor.object(rawUsage);
  const inputTokens = finiteOrNull(clean.inputTokens);
  const outputTokens = finiteOrNull(clean.outputTokens);
  const estimatedCost = finiteOrNull(clean.estimatedCost);
  const currency = typeof clean.currency === 'string' && clean.currency.trim() ? clean.currency.trim() : null;
  const source = typeof clean.source === 'string' && clean.source.trim() ? clean.source.trim() : null;
  if (inputTokens === null && outputTokens === null && estimatedCost === null && !currency && !source) {
    return null;
  }
  return {
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
    estimatedCost,
    currency,
    ...(source ? { source } : {}),
  };
}

function normalizeArtifact(rawArtifact, redactor) {
  if (!isPlainObject(rawArtifact)) return null;
  const rawPath = typeof rawArtifact.path === 'string' ? redactor.text(rawArtifact.path).slice(0, 512) : '';
  const digestHex = preserveHexDigest(rawArtifact.sha256);
  const rawPreview =
    typeof rawArtifact.preview === 'string'
      ? rawArtifact.preview
      : typeof rawArtifact.content === 'string'
        ? rawArtifact.content
        : '';
  const redactedPreview = redactor.text(rawPreview);
  const clipped = truncateUtf8(redactedPreview, MAX_ARTIFACT_PREVIEW_BYTES);
  const truncated = Boolean(rawArtifact.truncated || clipped.truncated);
  return {
    path: rawPath,
    ...(digestHex ? { sha256: digestHex } : {}),
    preview: clipped.text,
    truncated,
  };
}

function normalizeRoleStep(rawStep, redactor) {
  if (!isPlainObject(rawStep)) return null;
  const roleName =
    optionalString(rawStep.role, 'roleStep.role', 80) ||
    optionalString(rawStep.stage, 'roleStep.stage', 80) ||
    optionalString(rawStep.stepId, 'roleStep.stepId', 80) ||
    'step';
  const stageName = optionalString(rawStep.stage, 'roleStep.stage', 80) || roleName;
  const status = typeof rawStep.status === 'string' && rawStep.status.trim() ? redactor.text(rawStep.status.trim()).slice(0, 40) : 'completed';

  const redactedOutput = typeof rawStep.output === 'string' ? redactor.text(rawStep.output) : '';
  const outputCut = truncateUtf8(redactedOutput, MAX_OUTPUT_BYTES);

  const artifacts = Array.isArray(rawStep.artifacts)
    ? rawStep.artifacts.slice(0, 32).map((item) => normalizeArtifact(item, redactor)).filter(Boolean)
    : [];
  const anyArtifactTruncated = artifacts.some((item) => item.truncated);

  const skillsUsed = Array.isArray(rawStep.skillsUsed)
    ? rawStep.skillsUsed.filter((s) => typeof s === 'string' && s.trim()).slice(0, 32).map((s) => redactor.text(s.trim()))
    : [];
  const toolCalls = Array.isArray(rawStep.toolCalls)
    ? rawStep.toolCalls.slice(0, 100).map((call) => redactor.object(call))
    : [];

  const stepObj = {
    role: redactor.text(roleName),
    stage: redactor.text(stageName),
    status,
    elapsedMs: finiteOrNull(rawStep.elapsedMs),
    inputTokens: finiteOrNull(rawStep.inputTokens ?? rawStep.usage?.inputTokens),
    outputTokens: finiteOrNull(rawStep.outputTokens ?? rawStep.usage?.outputTokens),
    estimatedCost: finiteOrNull(rawStep.estimatedCost ?? rawStep.usage?.estimatedCost),
    currency:
      typeof (rawStep.currency ?? rawStep.usage?.currency) === 'string'
        ? (rawStep.currency ?? rawStep.usage?.currency).trim()
        : null,
    skillsUsed,
    toolCalls,
    bloatCount: Number.isSafeInteger(rawStep.bloatCount) && rawStep.bloatCount >= 0 ? rawStep.bloatCount : 0,
    truncated: Boolean(rawStep.truncated || outputCut.truncated || anyArtifactTruncated),
    output: outputCut.text,
    ...(artifacts.length ? { artifacts } : {}),
  };
  return stepObj;
}

function normalizeCheck(rawCheck, redactor) {
  if (!isPlainObject(rawCheck)) return null;
  const clean = redactor.object(rawCheck);
  const pass =
    clean.pass !== undefined
      ? Boolean(clean.pass)
      : clean.passed !== undefined
        ? Boolean(clean.passed)
        : false;
  return {
    ...(clean.id !== undefined ? { id: String(clean.id) } : {}),
    ...(clean.name !== undefined ? { name: String(clean.name) } : {}),
    ...(clean.label !== undefined ? { label: String(clean.label) } : {}),
    ...(clean.type !== undefined ? { type: String(clean.type) } : {}),
    pass,
    passed: pass,
    ...(clean.reason !== undefined ? { reason: String(clean.reason) } : {}),
    ...(clean.message !== undefined ? { message: String(clean.message) } : {}),
  };
}

function normalizeCase(rawCase, index, redactor) {
  if (!isPlainObject(rawCase)) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', `cases[${index}] must be an object.`);
  }
  const id = requireString(rawCase.id, `cases[${index}].id`, 160);
  const trials = Array.isArray(rawCase.trials) ? rawCase.trials.filter(isPlainObject) : [];
  const representative = trials.find((t) => t.pass === false) || trials.at(-1) || null;

  const total =
    Number.isSafeInteger(rawCase.total) && rawCase.total >= 1
      ? rawCase.total
      : trials.length > 0
        ? trials.length
        : 1;
  const successes =
    Number.isSafeInteger(rawCase.successes) && rawCase.successes >= 0
      ? Math.min(rawCase.successes, total)
      : trials.length > 0
        ? trials.filter((t) => t.pass === true).length
        : rawCase.passed === true || rawCase.pass === true || rawCase.passAllK === 1
          ? total
          : 0;

  const passAllK =
    rawCase.passAllK === 0 || rawCase.passAllK === 1
      ? rawCase.passAllK
      : rawCase.passed !== undefined
        ? rawCase.passed
          ? 1
          : 0
        : rawCase.pass !== undefined
          ? rawCase.pass
            ? 1
            : 0
          : successes === total
            ? 1
            : 0;
  const passAtK =
    rawCase.passAtK === 0 || rawCase.passAtK === 1
      ? rawCase.passAtK
      : successes >= 1 || passAllK === 1
        ? 1
        : 0;
  const passed = rawCase.passed !== undefined ? Boolean(rawCase.passed) : passAllK === 1;

  const rawOutput =
    typeof rawCase.output === 'string'
      ? rawCase.output
      : typeof representative?.output === 'string'
        ? representative.output
        : '';
  const redactedOutput = redactor.text(rawOutput);
  const outputCut = truncateUtf8(redactedOutput, MAX_OUTPUT_BYTES);

  const rawChecks = Array.isArray(rawCase.checks)
    ? rawCase.checks
    : Array.isArray(representative?.checks)
      ? representative.checks
      : [];
  const checks = rawChecks.slice(0, 200).map((check) => normalizeCheck(check, redactor)).filter(Boolean);

  const rawFailures = Array.isArray(rawCase.failures)
    ? rawCase.failures
    : Array.isArray(representative?.failures)
      ? representative.failures
      : [];
  const failures = rawFailures
    .slice(0, 100)
    .map((entry) => (typeof entry === 'string' ? redactor.text(entry) : redactor.text(JSON.stringify(entry))));

  const trialLatencies = trials.map((t) => t.elapsedMs).filter((v) => Number.isFinite(v));
  const elapsedMs =
    finiteOrNull(rawCase.elapsedMs) ??
    (trialLatencies.length
      ? Math.round((trialLatencies.reduce((sum, v) => sum + v, 0) / trialLatencies.length) * 10) / 10
      : finiteOrNull(representative?.elapsedMs));

  const usage =
    normalizeUsage(rawCase.usage, redactor) ??
    (trials.length ? normalizeUsage(aggregateTrialUsage(trials), redactor) : null);

  const rawRoleSteps = Array.isArray(rawCase.roleSteps)
    ? rawCase.roleSteps
    : Array.isArray(representative?.roleSteps)
      ? representative.roleSteps
      : [];
  const roleSteps = rawRoleSteps.slice(0, 32).map((step) => normalizeRoleStep(step, redactor)).filter(Boolean);

  const rawArtifacts = Array.isArray(rawCase.artifacts)
    ? rawCase.artifacts
    : Array.isArray(representative?.artifacts)
      ? representative.artifacts
      : [];
  const artifacts = rawArtifacts.slice(0, 32).map((item) => normalizeArtifact(item, redactor)).filter(Boolean);

  const title =
    typeof rawCase.title === 'string' && rawCase.title.trim()
      ? redactor.text(rawCase.title.trim()).slice(0, 300)
      : id;
  const prompt =
    typeof rawCase.prompt === 'string' && rawCase.prompt.trim()
      ? truncateUtf8(redactor.text(rawCase.prompt), MAX_OUTPUT_BYTES).text
      : null;

  const tags = Array.isArray(rawCase.tags)
    ? rawCase.tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 32).map((t) => redactor.text(t.trim()))
    : [];
  const failureCode =
    typeof (rawCase.failureCode ?? representative?.failureCode) === 'string'
      ? redactor.text(String(rawCase.failureCode ?? representative.failureCode).trim()).slice(0, 120)
      : null;

  return {
    id,
    title,
    ...(prompt ? { prompt } : {}),
    ...(typeof rawCase.tier === 'string' && rawCase.tier.trim() ? { tier: redactor.text(rawCase.tier.trim()) } : {}),
    tags,
    ...(typeof rawCase.caseType === 'string' && rawCase.caseType.trim() ? { caseType: redactor.text(rawCase.caseType.trim()) } : {}),
    passed,
    successes,
    total,
    passRate: finiteOrNull(rawCase.passRate) ?? (total > 0 ? successes / total : 0),
    passAllK,
    passAtK,
    ...(finiteOrNull(rawCase.passHatK) !== null ? { passHatK: rawCase.passHatK } : {}),
    ...(finiteOrNull(rawCase.reviseRoundsAvg) !== null ? { reviseRoundsAvg: rawCase.reviseRoundsAvg } : {}),
    ...(rawCase.stateRetentionPassed !== undefined ? { stateRetentionPassed: Boolean(rawCase.stateRetentionPassed) } : {}),
    ...(rawCase.hasRetentionCheck !== undefined ? { hasRetentionCheck: Boolean(rawCase.hasRetentionCheck) } : {}),
    elapsedMs,
    usage,
    failureCode,
    failures,
    checks,
    output: outputCut.text,
    truncated: Boolean(rawCase.truncated || outputCut.truncated),
    ...(roleSteps.length ? { roleSteps } : {}),
    ...(artifacts.length ? { artifacts } : {}),
  };
}

function computeSummary(rawRun, cases, repeatK, redactor) {
  const explicit = isPlainObject(rawRun.summary) ? redactor.object(rawRun.summary) : {};
  const caseCount = finiteOrNull(explicit.caseCount ?? rawRun.caseCount) ?? cases.length;
  const sampleCount =
    finiteOrNull(explicit.sampleCount ?? rawRun.sampleCount) ??
    cases.reduce((sum, item) => sum + (item.total || 1), 0);
  const passed =
    finiteOrNull(explicit.passed ?? rawRun.passed) ??
    cases.reduce((sum, item) => sum + (item.successes ?? (item.passed ? 1 : 0)), 0);
  const failed =
    finiteOrNull(explicit.failed ?? rawRun.failed) ??
    Math.max(0, sampleCount - passed);

  const l1PassRate =
    finiteOrNull(explicit.l1PassRate ?? rawRun.l1PassRate) ??
    (sampleCount > 0 ? passed / sampleCount : 0);
  const passAllK =
    finiteOrNull(explicit.passAllK ?? rawRun.passAllK) ??
    (cases.length > 0 ? cases.reduce((sum, item) => sum + (item.passAllK === 1 || item.passed ? 1 : 0), 0) / cases.length : 0);
  const passAtK =
    finiteOrNull(explicit.passAtK ?? rawRun.passAtK) ??
    (cases.length > 0 ? cases.reduce((sum, item) => sum + (item.passAtK === 1 || item.passed ? 1 : 0), 0) / cases.length : 0);

  const reviseRetentionRate =
    finiteOrNull(explicit.reviseRetentionRate ?? rawRun.reviseRetentionRate ?? rawRun.reviseMetrics?.reviseRetentionRate) ??
    null;

  const caseLatencies = cases.map((item) => item.elapsedMs).filter((v) => Number.isFinite(v));
  const p95LatencyMs =
    finiteOrNull(explicit.p95LatencyMs ?? rawRun.p95LatencyMs) ??
    (caseLatencies.length > 0 ? percentile(caseLatencies, 0.95) : null);

  const usages = cases.map((item) => item.usage).filter(Boolean);
  const allHaveInput = usages.length > 0 && usages.every((u) => Number.isFinite(u.inputTokens));
  const allHaveOutput = usages.length > 0 && usages.every((u) => Number.isFinite(u.outputTokens));

  const totalInputTokens =
    finiteOrNull(explicit.totalInputTokens ?? rawRun.totalInputTokens) ??
    (allHaveInput ? usages.reduce((sum, u) => sum + u.inputTokens, 0) : null);
  const totalOutputTokens =
    finiteOrNull(explicit.totalOutputTokens ?? rawRun.totalOutputTokens) ??
    (allHaveOutput ? usages.reduce((sum, u) => sum + u.outputTokens, 0) : null);

  const currencies = new Set(usages.map((u) => u.currency).filter((c) => typeof c === 'string' && c.trim()));
  const inferredCurrency = currencies.size === 1 ? [...currencies][0] : null;
  const currency =
    optionalString(explicit.currency ?? rawRun.currency, 'currency', 16) || inferredCurrency;

  const completeCaseCost =
    usages.length === cases.length &&
    usages.length > 0 &&
    Boolean(currency) &&
    usages.every((u) => Number.isFinite(u.estimatedCost));
  const totalCost =
    finiteOrNull(explicit.totalCost ?? rawRun.totalCost) ??
    (completeCaseCost ? usages.reduce((sum, u) => sum + u.estimatedCost, 0) : null);
  const costPerValid =
    finiteOrNull(explicit.costPerValid ?? rawRun.costPerValid) ??
    (totalCost !== null && passed > 0 ? totalCost / passed : null);

  const pareto = isPlainObject(explicit.pareto ?? rawRun.pareto)
    ? redactor.object(explicit.pareto ?? rawRun.pareto)
    : null;

  return {
    caseCount,
    repeatK,
    sampleCount,
    passed,
    failed,
    l1PassRate,
    passAllK,
    passAtK,
    reviseRetentionRate,
    p95LatencyMs,
    totalInputTokens,
    totalOutputTokens,
    totalCost,
    costPerValid,
    currency,
    ...(pareto ? { pareto } : {}),
  };
}

function normalizeRunRecord(rawRun, defaults, redactor, createdMs) {
  if (!isPlainObject(rawRun)) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', 'Run snapshot must be a JSON object.');
  }
  const rawCases = rawRun.cases;
  if (!Array.isArray(rawCases) || !rawCases.length) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', 'Run snapshot must contain a nonempty cases array.');
  }
  const seenIds = new Set();
  const cases = rawCases.map((rawCase, index) => {
    const normalized = normalizeCase(rawCase, index, redactor);
    if (seenIds.has(normalized.id)) {
      fail(400, 'INVALID_IMPORT_PAYLOAD', `Duplicate case id in run snapshot: ${normalized.id}`);
    }
    seenIds.add(normalized.id);
    return normalized;
  });

  const provider = normalizeProvider(rawRun.provider ?? defaults.provider, rawRun.provenance ?? defaults.provenance, rawRun.source);
  const provenance = normalizeProvenance(rawRun.provenance ?? defaults.provenance, rawRun.source, provider);
  const variant =
    optionalString(rawRun.variant ?? defaults.variant, 'variant', 160) ||
    optionalString(rawRun.label ?? defaults.label, 'label', 160) ||
    'unknown-variant';
  const agentId = redactor.text(inferAgentId(rawRun.agentId ?? defaults.agentId, variant));
  const rawLabel =
    optionalString(rawRun.label ?? defaults.label, 'label', 200) ||
    (defaults.roleSuffix ? `${variant} (${defaults.roleSuffix})` : variant);
  const label = redactor.text(rawLabel);
  const gitRefRaw = optionalString(rawRun.gitRef ?? defaults.gitRef, 'gitRef', 120);
  const gitRef = gitRefRaw ? redactor.text(gitRefRaw) : null;
  const datasetIdRaw = optionalString(rawRun.datasetId ?? defaults.datasetId, 'datasetId', 160);
  const datasetId = datasetIdRaw ? redactor.text(datasetIdRaw) : null;

  const rawDatasetSha = rawRun.datasetSha256 ?? defaults.datasetSha256;
  const datasetSha256 =
    preserveHexDigest(rawDatasetSha) ||
    optionalString(rawDatasetSha, 'datasetSha256', 128) ||
    sha256(JSON.stringify(cases.map((c) => c.id).sort()));

  const repeatRaw = rawRun.repeatK ?? rawRun.repeat ?? rawRun.k ?? defaults.repeatK ?? 1;
  if (!Number.isSafeInteger(repeatRaw) || repeatRaw < 1 || repeatRaw > 100) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', 'repeatK must be an integer between 1 and 100.');
  }

  const summary = computeSummary(rawRun, cases, repeatRaw, redactor);
  const id = optionalString(rawRun.id, 'id', 128) || randomUUID();

  return {
    id,
    label,
    agent_id: agentId,
    variant: redactor.text(variant),
    git_ref: gitRef,
    provider,
    provenance,
    dataset_id: datasetId,
    dataset_sha256: datasetSha256,
    repeat_k: repeatRaw,
    summary_json: JSON.stringify(redactor.object(summary)),
    cases_json: JSON.stringify(cases),
    created_ms: createdMs,
  };
}

function formatRunMeta(row) {
  return {
    id: row.id,
    label: row.label,
    agentId: row.agent_id,
    variant: row.variant,
    gitRef: row.git_ref ?? null,
    provider: row.provider,
    provenance: row.provenance,
    datasetId: row.dataset_id ?? null,
    datasetSha256: row.dataset_sha256,
    repeatK: row.repeat_k,
    summary: parseJson(row.summary_json, {}),
    createdAt: row.created_ms,
  };
}

function formatReview(row) {
  return {
    id: row.id,
    baselineRunId: row.baseline_run_id,
    candidateRunId: row.candidate_run_id,
    caseId: row.case_id,
    roleScope: row.role_scope,
    decision: row.decision,
    primaryFailure: row.primary_failure ?? null,
    note: row.note,
    linkedQueueId: row.linked_queue_id ?? null,
    linkedCaseId: row.linked_case_id ?? null,
    reviewerId: row.reviewer_id,
    createdAt: row.created_ms,
    updatedAt: row.updated_ms,
  };
}

function isCasePassed(caseRecord) {
  if (!caseRecord) return false;
  return caseRecord.passAllK === 1 || caseRecord.passed === true;
}

function classifyBucket(beforePassed, afterPassed) {
  if (beforePassed && !afterPassed) return 'regressed';
  if (!beforePassed && !afterPassed) return 'stillFailing';
  if (!beforePassed && afterPassed) return 'fixed';
  return 'passing';
}

function extractRoles(caseRecord) {
  if (!caseRecord || !Array.isArray(caseRecord.roleSteps)) return [];
  const roles = [];
  const seen = new Set();
  for (const step of caseRecord.roleSteps) {
    const role = typeof step?.role === 'string' && step.role.trim()
      ? step.role.trim()
      : typeof step?.stage === 'string' && step.stage.trim()
        ? step.stage.trim()
        : null;
    if (role && !seen.has(role)) {
      seen.add(role);
      roles.push(role);
    }
  }
  return roles;
}

function deltaMetric(before, after, { allowDelta = true } = {}) {
  const b = finiteOrNull(before);
  const a = finiteOrNull(after);
  return {
    before: b,
    after: a,
    delta: allowDelta && b !== null && a !== null ? a - b : null,
  };
}

function compactCaseSide(caseRecord) {
  const passed = isCasePassed(caseRecord);
  const checks = Array.isArray(caseRecord.checks) ? caseRecord.checks : [];
  const failures = Array.isArray(caseRecord.failures) ? caseRecord.failures : [];
  const roleSteps = Array.isArray(caseRecord.roleSteps) ? caseRecord.roleSteps : [];
  return {
    passed,
    successes: caseRecord.successes ?? (passed ? 1 : 0),
    total: caseRecord.total ?? 1,
    passAllK: caseRecord.passAllK ?? (passed ? 1 : 0),
    passAtK: caseRecord.passAtK ?? (passed ? 1 : 0),
    failureCode: caseRecord.failureCode ?? null,
    failureCount: failures.length,
    failedChecksCount: checks.filter((check) => check?.pass === false || check?.passed === false).length,
    elapsedMs: finiteOrNull(caseRecord.elapsedMs),
    usage: caseRecord.usage ?? null,
    truncated: Boolean(caseRecord.truncated),
    roleStatuses: roleSteps.map((step) => ({
      role: step.role,
      stage: step.stage,
      status: step.status,
      elapsedMs: finiteOrNull(step.elapsedMs),
    })),
  };
}

/** Ensure single-SQLite comparison storage and review tables exist on `eval-trace.sqlite`. */
export function ensureComparisonSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS eval_run_records (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      variant TEXT NOT NULL,
      git_ref TEXT,
      provider TEXT NOT NULL,
      provenance TEXT NOT NULL,
      dataset_id TEXT,
      dataset_sha256 TEXT NOT NULL,
      repeat_k INTEGER NOT NULL DEFAULT 1,
      summary_json TEXT NOT NULL,
      cases_json TEXT NOT NULL,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS eval_run_records_agent_time ON eval_run_records(agent_id, created_ms DESC);

    CREATE TABLE IF NOT EXISTS comparison_reviews (
      id TEXT PRIMARY KEY,
      baseline_run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      candidate_run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      case_id TEXT NOT NULL,
      role_scope TEXT NOT NULL DEFAULT 'all',
      decision TEXT NOT NULL CHECK(decision IN ('improved','regressed','needs_work','same')),
      primary_failure TEXT,
      note TEXT NOT NULL,
      linked_queue_id TEXT,
      linked_case_id TEXT,
      reviewer_id TEXT NOT NULL,
      created_ms INTEGER NOT NULL,
      updated_ms INTEGER NOT NULL,
      UNIQUE(baseline_run_id, candidate_run_id, case_id, role_scope)
    );
    CREATE INDEX IF NOT EXISTS comparison_reviews_pair ON comparison_reviews(baseline_run_id, candidate_run_id);

    CREATE TABLE IF NOT EXISTS comparison_video_scores (
      run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      case_id TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      artifact_sha256 TEXT NOT NULL,
      reviewer_id TEXT NOT NULL REFERENCES users(id),
      score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
      comment TEXT NOT NULL,
      blind INTEGER NOT NULL CHECK(blind IN (0, 1)),
      blind_review_id TEXT,
      created_ms INTEGER NOT NULL,
      updated_ms INTEGER NOT NULL,
      PRIMARY KEY(run_id, case_id, variant_id, artifact_sha256, reviewer_id)
    );
    CREATE INDEX IF NOT EXISTS comparison_video_scores_case_reviewer
      ON comparison_video_scores(case_id, reviewer_id, run_id);

    CREATE TABLE IF NOT EXISTS comparison_blind_reviews (
      id TEXT PRIMARY KEY,
      reviewer_id TEXT NOT NULL REFERENCES users(id),
      session_digest TEXT NOT NULL,
      baseline_run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      candidate_run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      case_id TEXT NOT NULL,
      side_a_run_id TEXT NOT NULL REFERENCES eval_run_records(id) ON DELETE CASCADE,
      created_ms INTEGER NOT NULL,
      revealed_ms INTEGER,
      UNIQUE(reviewer_id, session_digest, baseline_run_id, candidate_run_id, case_id)
    );
    CREATE INDEX IF NOT EXISTS comparison_blind_reviews_session
      ON comparison_blind_reviews(reviewer_id, session_digest, revealed_ms);
  `);

  const scoreColumns = db.prepare('PRAGMA table_info(comparison_video_scores)').all().map((column) => column.name);
  if (!scoreColumns.includes('blind_review_id')) db.exec('ALTER TABLE comparison_video_scores ADD COLUMN blind_review_id TEXT');

  const hasTriage = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='triage'")
    .get();
  if (hasTriage) {
    const triageCols = db.prepare('PRAGMA table_info(triage)').all().map((column) => column.name);
    if (!triageCols.includes('metadata_json')) {
      db.exec('ALTER TABLE triage ADD COLUMN metadata_json TEXT');
    }
  }
}

/**
 * Import either a paired `kind: 'eval-compare'` payload (auto-splitting into
 * baseline and candidate rows in one SQLite transaction) or a single
 * `kind: 'eval-run'` snapshot.
 */
export function importEvalRuns(db, platform, user, payload, { now = Date.now() } = {}) {
  if (!isPlainObject(payload)) {
    fail(400, 'INVALID_IMPORT_PAYLOAD', 'Import payload must be a JSON object.');
  }
  const serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (serializedBytes > MAX_IMPORT_BYTES) {
    fail(413, 'IMPORT_PAYLOAD_TOO_LARGE', `Import payload exceeds ${MAX_IMPORT_BYTES} bytes.`);
  }

  const redactor = platform?.redactor || DEFAULT_REDACTOR;
  const kind = payload.kind;
  if (kind !== 'eval-compare' && kind !== 'eval-run') {
    fail(400, 'INVALID_IMPORT_KIND', "kind must be 'eval-compare' or 'eval-run'.");
  }

  const insertStmt = db.prepare(`
    INSERT INTO eval_run_records(
      id, label, agent_id, variant, git_ref, provider, provenance,
      dataset_id, dataset_sha256, repeat_k, summary_json, cases_json, created_ms
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);

  if (kind === 'eval-compare') {
    if (!isPlainObject(payload.baseline) || !isPlainObject(payload.candidate)) {
      fail(400, 'INVALID_IMPORT_PAYLOAD', 'eval-compare import requires baseline and candidate objects.');
    }
    const sameVariant = payload.baseline.variant && payload.baseline.variant === payload.candidate.variant;
    const sharedDefaults = {
      agentId: payload.agentId,
      gitRef: payload.gitRef,
      provider: payload.provider,
      provenance: payload.provenance,
      datasetId: payload.datasetId,
      datasetSha256: payload.datasetSha256,
      repeatK: payload.repeat ?? payload.k ?? payload.repeatK ?? 1,
    };

    const baselineRow = normalizeRunRecord(
      {
        ...payload.baseline,
        ...(payload.pareto && !payload.baseline.pareto ? { pareto: payload.pareto } : {}),
      },
      {
        ...sharedDefaults,
        label: payload.baselineLabel ?? payload.baseline.label,
        roleSuffix: sameVariant ? 'baseline' : null,
      },
      redactor,
      now,
    );
    const candidateRow = normalizeRunRecord(
      {
        ...payload.candidate,
        ...(payload.pareto && !payload.candidate.pareto ? { pareto: payload.pareto } : {}),
      },
      {
        ...sharedDefaults,
        label: payload.candidateLabel ?? payload.candidate.label,
        roleSuffix: sameVariant ? 'candidate' : null,
      },
      redactor,
      now + 1,
    );

    if (baselineRow.id === candidateRow.id) {
      fail(400, 'INVALID_IMPORT_PAYLOAD', 'baseline and candidate run ids must be distinct.');
    }

    withTransaction(db, () => {
      for (const row of [baselineRow, candidateRow]) {
        if (db.prepare('SELECT id FROM eval_run_records WHERE id=?').get(row.id)) {
          fail(409, 'EVAL_RUN_EXISTS', `Evaluation run ${row.id} already exists.`);
        }
        insertStmt.run(
          row.id,
          row.label,
          row.agent_id,
          row.variant,
          row.git_ref,
          row.provider,
          row.provenance,
          row.dataset_id,
          row.dataset_sha256,
          row.repeat_k,
          row.summary_json,
          row.cases_json,
          row.created_ms,
        );
      }
      platform?.audit?.(user?.id || 'cli', 'eval_runs_imported', {
        kind: 'eval-compare',
        baselineRunId: baselineRow.id,
        candidateRunId: candidateRow.id,
        agentId: baselineRow.agent_id,
        datasetSha256: baselineRow.dataset_sha256,
      });
    });

    return {
      kind: 'eval-compare',
      baselineRunId: baselineRow.id,
      candidateRunId: candidateRow.id,
      baseline: formatRunMeta(baselineRow),
      candidate: formatRunMeta(candidateRow),
    };
  }

  const runRow = normalizeRunRecord(payload, {}, redactor, now);
  withTransaction(db, () => {
    if (db.prepare('SELECT id FROM eval_run_records WHERE id=?').get(runRow.id)) {
      fail(409, 'EVAL_RUN_EXISTS', `Evaluation run ${runRow.id} already exists.`);
    }
    insertStmt.run(
      runRow.id,
      runRow.label,
      runRow.agent_id,
      runRow.variant,
      runRow.git_ref,
      runRow.provider,
      runRow.provenance,
      runRow.dataset_id,
      runRow.dataset_sha256,
      runRow.repeat_k,
      runRow.summary_json,
      runRow.cases_json,
      runRow.created_ms,
    );
    platform?.audit?.(user?.id || 'cli', 'eval_runs_imported', {
      kind: 'eval-run',
      runId: runRow.id,
      agentId: runRow.agent_id,
      datasetSha256: runRow.dataset_sha256,
    });
  });

  return {
    kind: 'eval-run',
    runId: runRow.id,
    run: formatRunMeta(runRow),
  };
}

/** List saved run metadata without loading heavy `cases_json`. */
export function listEvalRuns(db, { agentId = null, datasetSha256 = null, limit = 100 } = {}) {
  const cleanAgentId = optionalString(agentId, 'agentId', 160);
  const cleanDatasetSha = optionalString(datasetSha256, 'datasetSha256', 128);
  const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(MAX_LIST_RUNS_LIMIT, limit)) : 100;

  const rows = db.prepare(`
    SELECT id, label, agent_id, variant, git_ref, provider, provenance,
           dataset_id, dataset_sha256, repeat_k, summary_json, created_ms
    FROM eval_run_records
    WHERE (? IS NULL OR agent_id = ?)
      AND (? IS NULL OR dataset_sha256 = ?)
    ORDER BY created_ms DESC, rowid DESC
    LIMIT ?
  `).all(cleanAgentId, cleanAgentId, cleanDatasetSha, cleanDatasetSha, safeLimit);

  return {
    runs: rows.map(formatRunMeta),
  };
}

/** Compute paired Before-vs-After comparison metrics, compatibility warnings, and attention-ordered cases. */
export function compareRuns(db, { baselineRunId, candidateRunId, bucket = null, role = null } = {}) {
  const baseId = requireString(baselineRunId, 'baselineRunId', 128);
  const candId = requireString(candidateRunId, 'candidateRunId', 128);

  const filterBucket = optionalString(bucket, 'bucket', 32);
  if (filterBucket && !VALID_BUCKETS.has(filterBucket)) {
    fail(400, 'INVALID_BUCKET', `bucket must be one of: ${[...VALID_BUCKETS].join(', ')}.`);
  }
  const filterRole = optionalString(role, 'role', 64);
  const activeRoleFilter = filterRole && filterRole !== 'all' ? filterRole : null;

  const baselineRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(baseId);
  const candidateRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(candId);
  if (!baselineRow || !candidateRow) {
    fail(404, 'EVAL_RUN_NOT_FOUND', 'Requested baseline or candidate run does not exist.');
  }

  const baselineCases = parseJson(baselineRow.cases_json, []);
  const candidateCases = parseJson(candidateRow.cases_json, []);
  const baselineMap = new Map(baselineCases.map((item) => [item.id, item]));
  const candidateMap = new Map(candidateCases.map((item) => [item.id, item]));

  const sharedIds = [];
  const baselineOnlyIds = [];
  const candidateOnlyIds = [];

  for (const id of baselineMap.keys()) {
    if (candidateMap.has(id)) sharedIds.push(id);
    else baselineOnlyIds.push(id);
  }
  for (const id of candidateMap.keys()) {
    if (!baselineMap.has(id)) candidateOnlyIds.push(id);
  }
  baselineOnlyIds.sort((a, b) => a.localeCompare(b));
  candidateOnlyIds.sort((a, b) => a.localeCompare(b));

  const compatibility = {
    sameDataset:
      baselineRow.dataset_sha256 === candidateRow.dataset_sha256 &&
      baselineOnlyIds.length === 0 &&
      candidateOnlyIds.length === 0,
    sharedCount: sharedIds.length,
    baselineOnlyIds,
    candidateOnlyIds,
    provenanceMismatch: baselineRow.provenance !== candidateRow.provenance,
  };

  const bSum = parseJson(baselineRow.summary_json, {});
  const cSum = parseJson(candidateRow.summary_json, {});
  const beforeCurrency = typeof bSum.currency === 'string' && bSum.currency.trim() ? bSum.currency.trim() : null;
  const afterCurrency = typeof cSum.currency === 'string' && cSum.currency.trim() ? cSum.currency.trim() : null;
  const sameCurrency = !beforeCurrency || !afterCurrency || beforeCurrency === afterCurrency;

  const kpiDelta = {
    l1PassRate: deltaMetric(bSum.l1PassRate, cSum.l1PassRate),
    passAllK: deltaMetric(bSum.passAllK, cSum.passAllK),
    reviseRetentionRate: deltaMetric(bSum.reviseRetentionRate, cSum.reviseRetentionRate),
    p95LatencyMs: deltaMetric(bSum.p95LatencyMs, cSum.p95LatencyMs),
    totalInputTokens: deltaMetric(bSum.totalInputTokens, cSum.totalInputTokens),
    totalOutputTokens: deltaMetric(bSum.totalOutputTokens, cSum.totalOutputTokens),
    totalCost: deltaMetric(bSum.totalCost, cSum.totalCost, { allowDelta: sameCurrency }),
    costPerValid: deltaMetric(bSum.costPerValid, cSum.costPerValid, { allowDelta: sameCurrency }),
    currency: { before: beforeCurrency, after: afterCurrency, delta: null },
  };

  const reviewRows = db.prepare(
    'SELECT * FROM comparison_reviews WHERE baseline_run_id=? AND candidate_run_id=? ORDER BY updated_ms DESC, rowid DESC',
  ).all(baseId, candId);
  const reviewsByCase = new Map();
  for (const row of reviewRows) {
    const formatted = formatReview(row);
    const list = reviewsByCase.get(row.case_id);
    if (list) list.push(formatted);
    else reviewsByCase.set(row.case_id, [formatted]);
  }

  const availableRolesSet = new Set();
  const allPairedCases = [];

  for (const id of sharedIds) {
    const beforeCase = baselineMap.get(id);
    const afterCase = candidateMap.get(id);
    const beforePassed = isCasePassed(beforeCase);
    const afterPassed = isCasePassed(afterCase);
    const bucketName = classifyBucket(beforePassed, afterPassed);

    const roles = [];
    const seenRoles = new Set();
    for (const r of [...extractRoles(beforeCase), ...extractRoles(afterCase)]) {
      if (!seenRoles.has(r)) {
        seenRoles.add(r);
        roles.push(r);
      }
      availableRolesSet.add(r);
    }

    const beforeCompact = compactCaseSide(beforeCase);
    const afterCompact = compactCaseSide(afterCase);
    const caseReviews = reviewsByCase.get(id) || [];
    const primaryReview =
      (activeRoleFilter ? caseReviews.find((rev) => rev.roleScope === activeRoleFilter) : null) ||
      caseReviews.find((rev) => rev.roleScope === 'all') ||
      caseReviews[0] ||
      null;

    const bUsage = beforeCase.usage || {};
    const aUsage = afterCase.usage || {};
    const caseSameCurrency = !bUsage.currency || !aUsage.currency || bUsage.currency === aUsage.currency;

    allPairedCases.push({
      id,
      title: afterCase.title || beforeCase.title || id,
      tags: Array.isArray(afterCase.tags) && afterCase.tags.length ? afterCase.tags : beforeCase.tags || [],
      caseType: afterCase.caseType || beforeCase.caseType || null,
      bucket: bucketName,
      video: Boolean(beforeCase.video && afterCase.video),
      roles,
      before: beforeCompact,
      after: afterCompact,
      delta: {
        elapsedMs: deltaMetric(beforeCompact.elapsedMs, afterCompact.elapsedMs).delta,
        inputTokens: deltaMetric(bUsage.inputTokens, aUsage.inputTokens).delta,
        outputTokens: deltaMetric(bUsage.outputTokens, aUsage.outputTokens).delta,
        estimatedCost: deltaMetric(bUsage.estimatedCost, aUsage.estimatedCost, { allowDelta: caseSameCurrency }).delta,
        failureCount: afterCompact.failureCount - beforeCompact.failureCount,
      },
      review: primaryReview,
      reviews: caseReviews,
    });
  }

  const roleFiltered = activeRoleFilter
    ? allPairedCases.filter((item) => item.roles.includes(activeRoleFilter))
    : allPairedCases;

  const counts = {
    all: roleFiltered.length,
    regressed: 0,
    stillFailing: 0,
    fixed: 0,
    passing: 0,
  };
  for (const item of roleFiltered) {
    counts[item.bucket] += 1;
  }

  const bucketFiltered =
    filterBucket && filterBucket !== 'all'
      ? roleFiltered.filter((item) => item.bucket === filterBucket)
      : roleFiltered;

  bucketFiltered.sort(
    (a, b) => (BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket]) || a.id.localeCompare(b.id),
  );

  return {
    baseline: formatRunMeta(baselineRow),
    candidate: formatRunMeta(candidateRow),
    compatibility,
    kpiDelta,
    counts,
    availableRoles: [...availableRolesSet],
    filters: {
      bucket: filterBucket || 'all',
      role: activeRoleFilter || 'all',
    },
    cases: bucketFiltered,
  };
}

/** Return full before/after case payloads and saved reviews for one case in a comparison pair. */
export function getComparisonCaseDetail(db, { baselineRunId, candidateRunId, caseId, reviewerId = null } = {}) {
  const baseId = requireString(baselineRunId, 'baselineRunId', 128);
  const candId = requireString(candidateRunId, 'candidateRunId', 128);
  const targetCaseId = requireString(caseId, 'caseId', 160);

  const baselineRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(baseId);
  const candidateRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(candId);
  if (!baselineRow || !candidateRow) {
    fail(404, 'EVAL_RUN_NOT_FOUND', 'Requested baseline or candidate run does not exist.');
  }

  const baselineCases = parseJson(baselineRow.cases_json, []);
  const candidateCases = parseJson(candidateRow.cases_json, []);
  const beforeCase = baselineCases.find((item) => item.id === targetCaseId) || null;
  const afterCase = candidateCases.find((item) => item.id === targetCaseId) || null;
  if (!beforeCase && !afterCase) {
    fail(404, 'EVAL_CASE_NOT_FOUND', `Case ${targetCaseId} was not found in either run.`);
  }

  const reviewRows = db.prepare(
    'SELECT * FROM comparison_reviews WHERE baseline_run_id=? AND candidate_run_id=? AND case_id=? ORDER BY updated_ms DESC, rowid DESC',
  ).all(baseId, candId, targetCaseId);

  const bucket =
    beforeCase && afterCase
      ? classifyBucket(isCasePassed(beforeCase), isCasePassed(afterCase))
      : beforeCase
        ? 'baselineOnly'
        : 'candidateOnly';

  const scoreRows = reviewerId && (beforeCase?.video || afterCase?.video)
    ? db.prepare('SELECT * FROM comparison_video_scores WHERE case_id=? AND reviewer_id=? AND run_id IN (?,?)')
      .all(targetCaseId, reviewerId, baseId, candId)
    : [];
  const activeScores = [];
  function videoSummary(runId, caseRecord) {
    if (!caseRecord?.video) return null;
    const variants = caseRecord.video.variants || [];
    const scores = [];
    for (const variant of variants) {
      const row = scoreRows.find((item) => item.run_id === runId && item.variant_id === variant.variantId &&
        item.artifact_sha256 === variant.artifacts?.mp4?.sha256);
      if (row) {
        const score = { runId: row.run_id, caseId: row.case_id, variantId: row.variant_id,
          artifactSha256: row.artifact_sha256, reviewerId: row.reviewer_id, score: row.score,
          comment: row.comment, blind: Boolean(row.blind), createdAt: row.created_ms, updatedAt: row.updated_ms };
        scores.push(score.score);
        activeScores.push(score);
      }
    }
    return { variantCount: variants.length, scoredCount: scores.length,
      meanScore: scores.length ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 100) / 100 : null,
      lowestScore: scores.length ? Math.min(...scores) : null,
      qcBlockCount: variants.reduce((count, variant) => count + (variant.qc || []).filter((item) => item.verdict === 'BLOCK').length, 0) };
  }
  const videoSummaryByRun = { before: videoSummary(baseId, beforeCase), after: videoSummary(candId, afterCase) };

  return {
    caseId: targetCaseId,
    title: afterCase?.title || beforeCase?.title || targetCaseId,
    bucket,
    baselineRun: formatRunMeta(baselineRow),
    candidateRun: formatRunMeta(candidateRow),
    before: beforeCase,
    after: afterCase,
    reviews: reviewRows.map(formatReview),
    ...(beforeCase?.video || afterCase?.video ? { videoScores: activeScores, videoSummary: videoSummaryByRun } : {}),
  };
}

/** Save one authenticated reviewer's score for the exact current MP4. */
export function saveComparisonVideoScore(db, user, input, { now = Date.now(), blind = false, blindReviewId = null } = {}) {
  if (!isPlainObject(input)) fail(400, 'INVALID_REQUEST');
  const runId = requireString(input.runId, 'runId', 128);
  const caseId = requireString(input.caseId, 'caseId', 160);
  const variantId = requireString(input.variantId, 'variantId', 128);
  if (typeof input.artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.artifactSha256)) fail(400, 'INVALID_ARTIFACT_SHA');
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) fail(400, 'INVALID_VIDEO_SCORE');
  if (typeof input.comment !== 'string' || !input.comment.trim() || input.comment.length > 2000) fail(400, 'INVALID_VIDEO_COMMENT');
  if (input.blind !== undefined) fail(400, 'INVALID_BLIND_FLAG');
  const row = db.prepare('SELECT cases_json FROM eval_run_records WHERE id=?').get(runId);
  if (!row) fail(404, 'EVAL_RUN_NOT_FOUND');
  const targetCase = parseJson(row.cases_json, []).find((item) => item.id === caseId);
  const variant = targetCase?.video?.variants?.find((item) => item.variantId === variantId);
  if (!variant || variant.artifacts?.mp4?.sha256 !== input.artifactSha256) fail(409, 'VIDEO_ARTIFACT_MISMATCH');
  const comment = DEFAULT_REDACTOR.text(input.comment.trim());
  db.prepare(`INSERT INTO comparison_video_scores
    (run_id,case_id,variant_id,artifact_sha256,reviewer_id,score,comment,blind,blind_review_id,created_ms,updated_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id,case_id,variant_id,artifact_sha256,reviewer_id)
    DO UPDATE SET score=excluded.score,comment=excluded.comment,blind=excluded.blind,
      blind_review_id=excluded.blind_review_id,
      created_ms=CASE WHEN comparison_video_scores.blind_review_id IS excluded.blind_review_id
        AND comparison_video_scores.blind=excluded.blind THEN comparison_video_scores.created_ms
        ELSE excluded.created_ms END,
      updated_ms=excluded.updated_ms`)
    .run(runId, caseId, variantId, input.artifactSha256, user.id, input.score, comment, blind ? 1 : 0, blindReviewId, now, now);
  const saved = db.prepare(`SELECT * FROM comparison_video_scores
    WHERE run_id=? AND case_id=? AND variant_id=? AND artifact_sha256=? AND reviewer_id=?`)
    .get(runId, caseId, variantId, input.artifactSha256, user.id);
  return { runId, caseId, variantId, artifactSha256: saved.artifact_sha256,
    reviewerId: user.id, score: saved.score, comment: saved.comment, blind: Boolean(saved.blind),
    createdAt: saved.created_ms, updatedAt: saved.updated_ms };
}

/** A blind assignment is bound to the authenticated reviewer session, never chosen by the browser. */
export function startBlindVideoReview(db, user, sessionDigest, input, { now = Date.now() } = {}) {
  if (!isPlainObject(input)) fail(400, 'INVALID_REQUEST');
  const baselineRunId = requireString(input.baselineRunId, 'baselineRunId', 128);
  const candidateRunId = requireString(input.candidateRunId, 'candidateRunId', 128);
  const caseId = requireString(input.caseId, 'caseId', 160);
  if (baselineRunId === candidateRunId) fail(400, 'INVALID_BLIND_PAIR');
  const active = db.prepare(`SELECT baseline_run_id,candidate_run_id,case_id FROM comparison_blind_reviews
    WHERE reviewer_id=? AND session_digest=? AND revealed_ms IS NULL LIMIT 1`).get(user.id, sessionDigest);
  if (active && (active.baseline_run_id !== baselineRunId || active.candidate_run_id !== candidateRunId || active.case_id !== caseId)) {
    fail(423, 'BLIND_REVIEW_ACTIVE');
  }
  const existing = db.prepare(`SELECT id,revealed_ms FROM comparison_blind_reviews
    WHERE reviewer_id=? AND session_digest=? AND baseline_run_id=? AND candidate_run_id=? AND case_id=?`)
    .get(user.id, sessionDigest, baselineRunId, candidateRunId, caseId);
  if (existing?.revealed_ms !== null && existing?.revealed_ms !== undefined) fail(409, 'BLIND_REVIEW_REVEALED');
  const variantSets = [];
  for (const runId of [baselineRunId, candidateRunId]) {
    const row = db.prepare('SELECT cases_json FROM eval_run_records WHERE id=?').get(runId);
    if (!row) fail(404, 'EVAL_RUN_NOT_FOUND');
    const target = parseJson(row.cases_json, []).find((item) => item.id === caseId);
    if (!target?.video?.variants?.length) fail(400, 'BLIND_VIDEO_CASE_REQUIRED');
    variantSets.push(target.video.variants.map((variant) => variant.variantId).sort().join('\u0000'));
  }
  if (variantSets[0] !== variantSets[1]) fail(400, 'BLIND_VARIANTS_MISMATCH');
  const sideARunId = randomInt(2) ? baselineRunId : candidateRunId;
  db.prepare(`INSERT INTO comparison_blind_reviews
    (id,reviewer_id,session_digest,baseline_run_id,candidate_run_id,case_id,side_a_run_id,created_ms)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(reviewer_id,session_digest,baseline_run_id,candidate_run_id,case_id) DO NOTHING`)
    .run(randomUUID(), user.id, sessionDigest, baselineRunId, candidateRunId, caseId, sideARunId, now);
  return db.prepare(`SELECT id FROM comparison_blind_reviews
    WHERE reviewer_id=? AND session_digest=? AND baseline_run_id=? AND candidate_run_id=? AND case_id=?`)
    .get(user.id, sessionDigest, baselineRunId, candidateRunId, caseId).id;
}

export function hasUnrevealedBlindVideoReview(db, user, sessionDigest) {
  return Boolean(db.prepare(`SELECT id FROM comparison_blind_reviews
    WHERE reviewer_id=? AND session_digest=? AND revealed_ms IS NULL LIMIT 1`).get(user.id, sessionDigest));
}

function blindVideoState(db, user, sessionDigest, reviewId) {
  const id = requireString(reviewId, 'reviewId', 128);
  const binding = db.prepare(`SELECT * FROM comparison_blind_reviews
    WHERE id=? AND reviewer_id=? AND session_digest=?`).get(id, user.id, sessionDigest);
  if (!binding) fail(404, 'BLIND_REVIEW_NOT_FOUND');
  const runIds = [binding.side_a_run_id,
    binding.side_a_run_id === binding.baseline_run_id ? binding.candidate_run_id : binding.baseline_run_id];
  const sides = runIds.map((runId, index) => {
    const row = db.prepare('SELECT cases_json FROM eval_run_records WHERE id=?').get(runId);
    const target = parseJson(row?.cases_json, []).find((item) => item.id === binding.case_id);
    if (!target?.video?.variants?.length) fail(409, 'BLIND_VIDEO_CASE_CHANGED');
    return { side: index === 0 ? 'A' : 'B', runId, variants: target.video.variants };
  });
  const scoreRows = db.prepare(`SELECT * FROM comparison_video_scores
    WHERE reviewer_id=? AND case_id=? AND run_id IN (?,?)`)
    .all(user.id, binding.case_id, ...runIds);
  let scoredCount = 0, totalCount = 0;
  for (const side of sides) {
    for (const variant of side.variants) {
      totalCount++;
      variant.savedScore = scoreRows.find((row) => row.run_id === side.runId && row.variant_id === variant.variantId &&
        row.artifact_sha256 === variant.artifacts.mp4.sha256 && row.blind === 1 && row.blind_review_id === binding.id) || null;
      if (variant.savedScore) scoredCount++;
    }
  }
  return { binding, sides, scoredCount, totalCount, complete: totalCount > 0 && scoredCount === totalCount };
}

/** Return only A/B, neutral metadata and short-lived scoped media capabilities. */
export function getBlindVideoReview(db, user, sessionDigest, reviewId, issueMediaGrant) {
  const state = blindVideoState(db, user, sessionDigest, reviewId);
  const granted = new Map();
  const media = (sha256) => {
    if (!granted.has(sha256)) granted.set(sha256, issueMediaGrant(sha256));
    return granted.get(sha256);
  };
  return { reviewId: state.binding.id,
    scoredCount: state.scoredCount, totalCount: state.totalCount, complete: state.complete,
    sides: state.sides.map((side) => ({ side: side.side,
      variants: side.variants.map((variant) => ({
        variantId: variant.variantId,
        mp4: { ...media(variant.artifacts.mp4.sha256), durationSec: variant.artifacts.mp4.durationSec },
        cover: media(variant.artifacts.cover.sha256),
        edlSummary: { durationSec: variant.edlSummary.durationSec, clipCount: variant.edlSummary.clipCount },
        qc: variant.qc.map((check, index) => ({ id: `QC ${index + 1}`,
          ...(typeof check.rawValue !== 'string' ? { rawValue: check.rawValue } : {}),
          ...(typeof check.rawValue !== 'string' && check.unit &&
            /^(%|fps|s|ms|LUFS|dBTP|dB|px|kbps|kHz|Hz|MB|bytes|frames)$/i.test(check.unit)
            ? { unit: check.unit } : {}) })),
        score: variant.savedScore ? { value: variant.savedScore.score, comment: variant.savedScore.comment,
          reviewer: user.username, blind: true, createdAt: variant.savedScore.created_ms,
          updatedAt: variant.savedScore.updated_ms } : null,
      })) })) };
}

export function saveBlindVideoScore(db, user, sessionDigest, input, { now = Date.now() } = {}) {
  if (!isPlainObject(input)) fail(400, 'INVALID_REQUEST');
  const state = blindVideoState(db, user, sessionDigest, input.reviewId);
  if (state.binding.revealed_ms !== null) fail(409, 'BLIND_REVIEW_REVEALED');
  const side = state.sides.find((item) => item.side === input.side);
  if (!side) fail(400, 'INVALID_BLIND_SIDE');
  const variantId = requireString(input.variantId, 'variantId', 128);
  const variant = side.variants.find((item) => item.variantId === variantId);
  if (!variant) fail(404, 'VIDEO_VARIANT_NOT_FOUND');
  const saved = saveComparisonVideoScore(db, user, {
    runId: side.runId, caseId: state.binding.case_id, variantId,
    artifactSha256: variant.artifacts.mp4.sha256, score: input.score, comment: input.comment,
  }, { now, blind: true, blindReviewId: state.binding.id });
  const refreshed = blindVideoState(db, user, sessionDigest, input.reviewId);
  return { reviewId: state.binding.id, side: side.side, variantId, score: saved.score,
    comment: saved.comment, reviewer: user.username, blind: true, createdAt: saved.createdAt,
    updatedAt: saved.updatedAt, scoredCount: refreshed.scoredCount, totalCount: refreshed.totalCount,
    complete: refreshed.complete };
}

export function revealBlindVideoReview(db, user, sessionDigest, reviewId, { now = Date.now() } = {}) {
  const state = blindVideoState(db, user, sessionDigest, reviewId);
  if (!state.complete) fail(409, 'BLIND_REVIEW_INCOMPLETE');
  db.prepare('UPDATE comparison_blind_reviews SET revealed_ms=COALESCE(revealed_ms,?) WHERE id=?').run(now, state.binding.id);
  const aBaseline = state.binding.side_a_run_id === state.binding.baseline_run_id;
  return { reviewId: state.binding.id, caseId: state.binding.case_id,
    baselineRunId: state.binding.baseline_run_id, candidateRunId: state.binding.candidate_run_id,
    mapping: { A: aBaseline ? 'baseline' : 'candidate', B: aBaseline ? 'candidate' : 'baseline' } };
}

/**
 * Upsert a maintainer's review for a compared case. When `enqueueTriage === true`,
 * atomically writes/updates a linked `triage` row with `source_bucket = 'comparison_review'`.
 */
export function saveComparisonReview(db, platform, user, input, { now = Date.now() } = {}) {
  if (!isPlainObject(input)) {
    fail(400, 'INVALID_REQUEST', 'Review payload must be a JSON object.');
  }
  const baselineRunId = requireString(input.baselineRunId, 'baselineRunId', 128);
  const candidateRunId = requireString(input.candidateRunId, 'candidateRunId', 128);
  const caseId = requireString(input.caseId, 'caseId', 160);
  const roleScope = optionalString(input.roleScope, 'roleScope', 64) || 'all';
  if (!/^[a-zA-Z0-9_.:-]+$/.test(roleScope)) {
    fail(400, 'INVALID_REQUEST', 'roleScope contains unsupported characters.');
  }

  const decision = input.decision;
  if (typeof decision !== 'string' || !VALID_DECISIONS.has(decision)) {
    fail(400, 'INVALID_DECISION', `decision must be one of: ${[...VALID_DECISIONS].join(', ')}.`);
  }

  const primaryFailure = optionalString(input.primaryFailure, 'primaryFailure', 16);
  if (primaryFailure && !/^F[1-5]$/.test(primaryFailure)) {
    fail(400, 'INVALID_PRIMARY_FAILURE', 'primaryFailure must be one of F1..F5.');
  }

  const rawNote = requireString(input.note, 'note', 4000);
  if (input.enqueueTriage !== undefined && typeof input.enqueueTriage !== 'boolean') {
    fail(400, 'INVALID_REQUEST', 'enqueueTriage must be boolean.');
  }
  const enqueueTriage = input.enqueueTriage === true;

  const baselineRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(baselineRunId);
  const candidateRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(candidateRunId);
  if (!baselineRow || !candidateRow) {
    fail(404, 'EVAL_RUN_NOT_FOUND', 'Requested baseline or candidate run does not exist.');
  }

  const baselineCases = parseJson(baselineRow.cases_json, []);
  const candidateCases = parseJson(candidateRow.cases_json, []);
  const existsInRuns =
    baselineCases.some((item) => item.id === caseId) ||
    candidateCases.some((item) => item.id === caseId);
  if (!existsInRuns) {
    fail(404, 'EVAL_CASE_NOT_FOUND', `Case ${caseId} was not found in either run.`);
  }

  const redactor = platform?.redactor || DEFAULT_REDACTOR;
  const cleanPayload = redactor.object({
    note: rawNote,
    baselineRunId,
    candidateRunId,
    caseId,
    roleScope,
    decision,
    primaryFailure,
  });
  const redactedNote = cleanPayload.note;
  const reviewerId = user?.id || 'admin';

  const result = withTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM comparison_reviews WHERE baseline_run_id=? AND candidate_run_id=? AND case_id=? AND role_scope=?',
    ).get(baselineRunId, candidateRunId, caseId, roleScope);

    let linkedQueueId = existing?.linked_queue_id || null;
    const linkedCaseId = existing?.linked_case_id || null;
    let triageRow = null;

    if (enqueueTriage) {
      const reason = `comparison_${decision}`;
      const metadataJson = JSON.stringify(
        redactor.object({
          baselineRunId,
          candidateRunId,
          caseId,
          roleScope,
          decision,
          primaryFailure,
        }),
      );
      const sessionKey = `cmp:${baselineRunId}:${candidateRunId}`;
      const taskKey = roleScope === 'all' ? caseId : `${caseId}::${roleScope}`;

      const existingTriage =
        (linkedQueueId && db.prepare('SELECT * FROM triage WHERE id=?').get(linkedQueueId)) ||
        db.prepare(
          'SELECT * FROM triage WHERE owner_id=? AND session_id=? AND task_id=? AND step_index=0',
        ).get(reviewerId, sessionKey, taskKey);

      if (existingTriage) {
        const preservedReasons = parseJson(existingTriage.reasons_json, []).filter(
          (entry) => typeof entry === 'string' && !entry.startsWith('comparison_'),
        );
        const nextReasons = [...new Set([...preservedReasons, reason])];
        db.prepare(
          "UPDATE triage SET text=?, reasons_json=?, source_bucket='comparison_review', metadata_json=?, updated_ms=? WHERE id=?",
        ).run(redactedNote, JSON.stringify(nextReasons), metadataJson, now, existingTriage.id);
        linkedQueueId = existingTriage.id;
        triageRow = db.prepare('SELECT * FROM triage WHERE id=?').get(existingTriage.id);
      } else {
        const newQueueId = randomUUID();
        db.prepare(`
          INSERT INTO triage(
            id, owner_id, task_id, session_id, step_index, trace_id, text,
            reasons_json, status, created_ms, source_bucket, audit_seed, updated_ms, metadata_json
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          newQueueId,
          reviewerId,
          taskKey,
          sessionKey,
          0,
          null,
          redactedNote,
          JSON.stringify([reason]),
          'pending',
          now,
          'comparison_review',
          null,
          now,
          metadataJson,
        );
        linkedQueueId = newQueueId;
        triageRow = db.prepare('SELECT * FROM triage WHERE id=?').get(newQueueId);
      }
    }

    let reviewId;
    let created = false;
    if (existing) {
      reviewId = existing.id;
      db.prepare(`
        UPDATE comparison_reviews
        SET decision=?, primary_failure=?, note=?, linked_queue_id=?, reviewer_id=?, updated_ms=?
        WHERE id=?
      `).run(decision, primaryFailure, redactedNote, linkedQueueId, reviewerId, now, reviewId);
    } else {
      reviewId = randomUUID();
      created = true;
      db.prepare(`
        INSERT INTO comparison_reviews(
          id, baseline_run_id, candidate_run_id, case_id, role_scope, decision,
          primary_failure, note, linked_queue_id, linked_case_id, reviewer_id, created_ms, updated_ms
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        reviewId,
        baselineRunId,
        candidateRunId,
        caseId,
        roleScope,
        decision,
        primaryFailure,
        redactedNote,
        linkedQueueId,
        linkedCaseId,
        reviewerId,
        now,
        now,
      );
    }

    const savedReview = db.prepare('SELECT * FROM comparison_reviews WHERE id=?').get(reviewId);
    platform?.audit?.(reviewerId, 'comparison_review_saved', {
      reviewId,
      baselineRunId,
      candidateRunId,
      caseId,
      roleScope,
      decision,
      primaryFailure,
      enqueueTriage,
      linkedQueueId,
    });

    return {
      created,
      review: formatReview(savedReview),
      ...(triageRow ? { triage: formatTriageItem(triageRow) } : {}),
    };
  });

  return result;
}

/** Resolve rich Before-vs-After comparison context for a `comparison_review` triage item. */
export function getComparisonTriageContext(db, triageRow) {
  if (!triageRow || triageRow.source_bucket !== 'comparison_review') return null;

  const meta = parseJson(triageRow.metadata_json, null);
  const reviewRow = db.prepare(
    'SELECT * FROM comparison_reviews WHERE linked_queue_id=? ORDER BY updated_ms DESC, rowid DESC LIMIT 1',
  ).get(triageRow.id);

  const baselineRunId = meta?.baselineRunId || reviewRow?.baseline_run_id || null;
  const candidateRunId = meta?.candidateRunId || reviewRow?.candidate_run_id || null;
  const caseId = meta?.caseId || reviewRow?.case_id || null;
  const roleScope = meta?.roleScope || reviewRow?.role_scope || 'all';
  const decision = meta?.decision || reviewRow?.decision || null;
  const primaryFailure = meta?.primaryFailure ?? reviewRow?.primary_failure ?? null;

  if (!baselineRunId || !candidateRunId || !caseId) return null;

  const baselineRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(baselineRunId);
  const candidateRow = db.prepare('SELECT * FROM eval_run_records WHERE id=?').get(candidateRunId);
  const beforeCase = baselineRow
    ? parseJson(baselineRow.cases_json, []).find((item) => item.id === caseId) || null
    : null;
  const afterCase = candidateRow
    ? parseJson(candidateRow.cases_json, []).find((item) => item.id === caseId) || null
    : null;

  return {
    reviewId: reviewRow?.id || null,
    baselineRunId,
    candidateRunId,
    caseId,
    roleScope,
    decision,
    primaryFailure,
    note: reviewRow?.note ?? triageRow.text ?? '',
    baselineRun: baselineRow ? formatRunMeta(baselineRow) : null,
    candidateRun: candidateRow ? formatRunMeta(candidateRow) : null,
    caseTitle: afterCase?.title || beforeCase?.title || caseId,
    prompt: afterCase?.prompt || beforeCase?.prompt || null,
    before: beforeCase,
    after: afterCase,
    baselineOutput: beforeCase?.output || '',
    candidateOutput: afterCase?.output || '',
  };
}

/** Record the resulting `cases.id` back onto any `comparison_reviews` row linked to a queue item. */
export function linkComparisonReviewCase(db, queueId, caseId, now = Date.now()) {
  if (!queueId || !caseId) return;
  db.prepare(
    'UPDATE comparison_reviews SET linked_case_id=?, updated_ms=? WHERE linked_queue_id=?',
  ).run(caseId, now, queueId);
}
