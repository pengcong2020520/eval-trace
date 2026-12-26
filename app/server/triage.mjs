import defaults from '../eval/defaults.json' with { type: 'json' };
import { createHash, randomUUID } from 'node:crypto';

export const CONTEXT_BLOAT_BYTE_THRESHOLD = 16384;
export const HIGH_EDIT_DISTANCE_THRESHOLD = defaults.triage.editDistanceThreshold;
export const DEFAULT_SATURATION_MIN_BASE = 30;
export const DEFAULT_SATURATION_WINDOW_SIZE = 18;
export const MAX_GREEN_AUDIT_SAMPLE_COUNT = 20;

export const KNOWN_L1_ERROR_CODES = new Set([
  'REPLAY_TAPE_MISSING',
  'REPLAY_UPSTREAM_FAILED',
  'REPLAY_COMPLETION_INVALID',
  'REPLAY_COMPLETION_TOO_LARGE',
  'REPLAY_REQUIRED_SKILL_MISSING',
  'REPLAY_PROVIDER_CLOSED',
  'OUTPUT_FORMAT_INVALID',
  'CHECK_FAILED',
  'ARTIFACT_CHECK_FAILED',
  'ARTIFACT_EXISTS',
  'ATTACHMENT_CHANGED',
  'PROVIDER_CONTRACT_INVALID',
  'PROVIDER_FAILED',
  'STREAM_OUTPUT_TOO_LARGE',
  'EXTERNAL_AGENT_HTTP_FAILED',
  'EXTERNAL_AGENT_COMMAND_FAILED',
  'EXTERNAL_AGENT_TIMEOUT',
  'EXTERNAL_AGENT_RESPONSE_INVALID',
  'EXTERNAL_AGENT_RESPONSE_TOO_LARGE',
  'EXTERNAL_AGENT_PAYLOAD_TOO_LARGE',
  'EXTERNAL_AGENT_CANCELLED',
  'EXTERNAL_AGENT_FAILED',
  'NATIVE_TURN_TIMEOUT',
  'NATIVE_TURN_FAILED',
  'NATIVE_OUTPUT_EMPTY',
  'NATIVE_RUNTIME_CLOSED',
  'NATIVE_TURN_CANCELLED',
  'MODEL_USAGE_MISSING',
  'MODEL_USAGE_INVALID',
  'MODEL_STREAM_INCOMPLETE',
  'MODEL_UPSTREAM_REJECTED',
  'MODEL_STREAM_REQUIRED',
  'MODEL_FRAME_TOO_LARGE',
  'MODEL_EVENT_INVALID',
  'TAP_ABORTED',
  'TAP_STREAM_FAILED',
  'TAP_FAILED',
  'DELTA_BACKPRESSURE_LIMIT',
  'DELTA_SINK_FAILED',
  'BUDGET_EXHAUSTED',
  'INVALID_VARIANT',
  'SCENE_UNAVAILABLE',
  'MODEL_UNAVAILABLE',
  'RUNTIME_BUSY',
  'RUNTIME_RESTARTED',
  'RUNTIME_FAILED',
]);

const SIGNAL_WEIGHTS = {
  'handoff-acknowledged': 3,
  'stopped-status-consistent': 3,
  cross_judge_disagreement: 2,
  judge_disagreement: 2,
  diagnostic_unavailable: 1,
  explicit_negative_feedback: 3.0,
  high_edit_distance: 2.5,
  user_cancelled: 2.0,
  revise_gte_2: 2.0,
  high_revision_count: 2.0,
  task_failed: 3.0,
  task_unconfirmed: 3.0,
  stratified_positive_sample: 0.5,
  length_truncated: 1.8,
  context_bloat: 1.5,
  green_baseline_audit: 0.5,
};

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

function payloadByteSize(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  if (Buffer.isBuffer(value)) return value.length;
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return 0;
  }
}

/**
 * Tier 1 classifier: deterministic L1 / contract / engineering failures stay in
 * engineering counters and are never auto-enqueued into the human review queue.
 */
export function isKnownL1Error(code) {
  if (typeof code !== 'string' || !code.trim()) return false;
  if (KNOWN_L1_ERROR_CODES.has(code)) return true;
  if (/^(?:REPLAY_|EXTERNAL_AGENT_|NATIVE_|MODEL_|TAP_|DELTA_|CHECK_|ARTIFACT_)/.test(code)) return true;
  if (/(?:_CHECK_FAILED|_FORMAT_INVALID|_CONTRACT_INVALID|_TIMEOUT)$/.test(code)) return true;
  return false;
}

/** Extract finish reason from a provider result, telemetry record, or span snapshot. */
export function extractFinishReason(generated) {
  if (!generated || typeof generated !== 'object') return null;
  for (const candidate of [
    generated.finish_reason,
    generated.finishReason,
    generated.usage?.finish_reason,
    generated.usage?.finishReason,
    generated.telemetry?.finish_reason,
    generated.telemetry?.finishReason,
  ]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  if (Array.isArray(generated.telemetry?.requests)) {
    for (const req of generated.telemetry.requests) {
      const reason = req?.finish_reason || req?.finishReason;
      if (reason === 'length') return 'length';
    }
  }
  const spans = generated.observation?.snapshot?.spans;
  if (Array.isArray(spans)) {
    for (const span of spans) {
      const reasons = span?.attributes?.['gen_ai.response.finish_reasons'];
      if (Array.isArray(reasons) && reasons.includes('length')) return 'length';
      if (span?.attributes?.finish_reason === 'length' || span?.attributes?.finishReason === 'length') return 'length';
    }
  }
  return null;
}

/** True when any observed tool payload exceeds the context-bloat byte threshold. */
export function hasContextBloat(generated, thresholdBytes = CONTEXT_BLOAT_BYTE_THRESHOLD) {
  if (!generated || typeof generated !== 'object') return false;
  if (Array.isArray(generated.tools)) {
    for (const tool of generated.tools) {
      if (!tool || typeof tool !== 'object') continue;
      for (const key of ['payloadBytes', 'payload_bytes', 'fedBytes', 'fed_bytes', 'outputBytes', 'bytes', 'size']) {
        if (typeof tool[key] === 'number' && Number.isFinite(tool[key]) && tool[key] > thresholdBytes) return true;
      }
      for (const key of ['output', 'result', 'payload', 'content', 'text', 'arguments', 'input']) {
        if (tool[key] !== undefined && payloadByteSize(tool[key]) > thresholdBytes) return true;
      }
      if (payloadByteSize(tool) > thresholdBytes) return true;
    }
  }
  const spans = generated.observation?.snapshot?.spans;
  if (Array.isArray(spans)) {
    for (const span of spans) {
      const attrs = span?.attributes;
      if (!attrs || typeof attrs !== 'object') continue;
      if (
        (typeof attrs['tool.payload_bytes'] === 'number' && attrs['tool.payload_bytes'] > thresholdBytes) ||
        (typeof attrs['tool.fed_bytes'] === 'number' && attrs['tool.fed_bytes'] > thresholdBytes)
      ) {
        return true;
      }
      if (attrs['langfuse.observation.type'] === 'tool' && payloadByteSize(attrs['langfuse.observation.output']) > thresholdBytes) {
        return true;
      }
    }
  }
  return false;
}

export function triagePolicy(options = {}, env = process.env) {
  const number = (value) => typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  const revisionThreshold = number(options.revisionThreshold ?? env.EVAL_TRIAGE_REVISION_THRESHOLD ?? defaults.triage.revisionThreshold);
  const editDistanceThreshold = number(options.editDistanceThreshold ?? env.EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD ?? HIGH_EDIT_DISTANCE_THRESHOLD);
  const positiveSampleRate = number(options.positiveSampleRate ?? env.EVAL_POSITIVE_SAMPLE_RATE ?? defaults.triage.positiveSampleRate);
  if (!Number.isSafeInteger(revisionThreshold) || revisionThreshold < 1 || revisionThreshold > 10)
    throw new TypeError('EVAL_TRIAGE_REVISION_THRESHOLD must be an integer from 1 to 10');
  if (!(editDistanceThreshold > 0 && editDistanceThreshold <= 1))
    throw new TypeError('EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD must be in (0, 1]');
  if (!(positiveSampleRate >= 0 && positiveSampleRate <= 1))
    throw new TypeError('EVAL_POSITIVE_SAMPLE_RATE must be in [0, 1]');
  return { revisionThreshold, editDistanceThreshold, positiveSampleRate };
}

/** Detect Tier 2 implicit gray-zone anomaly signals from generation or adoption facts. */
export function detectImplicitSignals(generated = null, { editDistance = null, reviseCount = null, cancelled = false, revisionThreshold = defaults.triage.revisionThreshold, editDistanceThreshold = HIGH_EDIT_DISTANCE_THRESHOLD } = {}) {
  const reasons = [];
  if (typeof reviseCount === 'number' && Number.isFinite(reviseCount) && reviseCount >= revisionThreshold) {
    reasons.push(revisionThreshold === 2 ? 'revise_gte_2' : 'high_revision_count');
  }
  if (cancelled) {
    reasons.push('user_cancelled');
  }
  if (extractFinishReason(generated) === 'length') {
    reasons.push('length_truncated');
  }
  if (hasContextBloat(generated)) {
    reasons.push('context_bloat');
  }
  if (typeof editDistance === 'number' && Number.isFinite(editDistance) && editDistance >= editDistanceThreshold) {
    reasons.push('high_edit_distance');
  }
  return reasons;
}

/** Merge two reason lists while preserving first-seen order and eliminating duplicates. */
export function mergeReasons(existing = [], incoming = []) {
  const merged = [];
  const seen = new Set();
  for (const list of [existing, incoming]) {
    if (!Array.isArray(list)) continue;
    for (const reason of list) {
      if (typeof reason !== 'string' || !reason.trim() || seen.has(reason)) continue;
      seen.add(reason);
      merged.push(reason);
    }
  }
  return merged;
}

/**
 * Pure priority ranker for unlabelled triage items.
 * Prioritizes multi-signal items, rare/novel signal signatures, and high-uncertainty items.
 */
export function rankUnlabelledQueue(items = []) {
  if (!Array.isArray(items)) return [];
  const unlabelled = items.filter((item) => item && !['annotated', 'reviewed'].includes(item.status));
  const signatureCounts = new Map();
  const reasonCounts = new Map();

  const prepared = unlabelled.map((item) => {
    const reasons = mergeReasons(Array.isArray(item.reasons) ? item.reasons : []);
    const signature = [...reasons].sort().join('|') || 'none';
    signatureCounts.set(signature, (signatureCounts.get(signature) || 0) + 1);
    for (const reason of reasons) {
      reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
    }
    return { item, reasons, signature };
  });

  const scored = prepared.map(({ item, reasons, signature }) => {
    const signalWeight = reasons.reduce((sum, reason) => sum + (SIGNAL_WEIGHTS[reason] ?? 1.5), 0);
    const multiSignalBonus = reasons.length > 1 ? (reasons.length - 1) * 2.0 : 0;
    const sigFreq = signatureCounts.get(signature) || 1;
    const rarestReasonFreq = reasons.length
      ? Math.min(...reasons.map((reason) => reasonCounts.get(reason) || 1))
      : sigFreq;
    const noveltyBonus = 1.5 / Math.sqrt(sigFreq) + 1.0 / Math.sqrt(rarestReasonFreq);

    let uncertainty = 0;
    if (typeof item.uncertainty === 'number' && Number.isFinite(item.uncertainty)) {
      uncertainty = Math.max(0, Math.min(1, item.uncertainty));
    } else if (typeof item.judgeConfidence === 'number' && Number.isFinite(item.judgeConfidence)) {
      const clamped = Math.max(0, Math.min(1, item.judgeConfidence));
      uncertainty = 1 - clamped;
    } else if (typeof item.judgeProbability === 'number' && Number.isFinite(item.judgeProbability)) {
      const clamped = Math.max(0, Math.min(1, item.judgeProbability));
      uncertainty = 1 - Math.abs(2 * clamped - 1);
    }
    const uncertaintyBonus = uncertainty * 3.0;
    const priorityScore = Math.round((signalWeight + multiSignalBonus + noveltyBonus + uncertaintyBonus) * 10000) / 10000;

    return {
      item,
      priorityScore,
      priorityFactors:{signalWeight,multiSignalBonus,noveltyBonus,uncertaintyBonus,similarPending:sigFreq},
      signalCount: reasons.length,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
      id: String(item.id || item.queueId || ''),
    };
  });

  scored.sort((a, b) => (
    b.priorityScore - a.priorityScore ||
    b.signalCount - a.signalCount ||
    a.createdAt - b.createdAt ||
    a.id.localeCompare(b.id)
  ));

  return scored.map(({ item, priorityScore, priorityFactors }) => ({ ...item, priorityScore, priorityFactors }));
}

/**
 * Pure theoretical saturation evaluator for convergent reviews.
 * Saturation requires at least `minBase` convergent reviews AND a trailing
 * window of `windowSize` consecutive reviews with zero taxonomy mutations.
 */
export function checkTheoreticalSaturation(
  auditEntries = [],
  { minBase = DEFAULT_SATURATION_MIN_BASE, windowSize = DEFAULT_SATURATION_WINDOW_SIZE } = {},
) {
  if (!Number.isSafeInteger(minBase) || minBase < 1) throw new TypeError('minBase must be a positive integer');
  if (!Number.isSafeInteger(windowSize) || windowSize < 1) throw new TypeError('windowSize must be a positive integer');
  const list = Array.isArray(auditEntries) ? auditEntries : [];
  const convergent = list.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const mode = entry.reviewMode ?? entry.review_mode ?? entry.mode;
    return !mode || mode === 'convergent' || mode === 'taxonomy';
  });

  const totalConvergentReviews = convergent.filter(entry =>
    (entry.reviewMode ?? entry.review_mode ?? entry.mode) !== 'taxonomy').length;
  let consecutiveCleanReviews = 0;
  for (const entry of convergent) {
    const added = Boolean(entry.addedNewCategory ?? entry.added_new_category);
    const modified = Boolean(entry.modifiedCategoryBoundary ?? entry.modified_category_boundary);
    if (added || modified) {
      consecutiveCleanReviews = 0;
    } else {
      consecutiveCleanReviews += 1;
    }
  }

  const baseMet = totalConvergentReviews >= minBase;
  const windowMet = consecutiveCleanReviews >= windowSize;
  const saturated = baseMet && windowMet;

  let reason;
  if (saturated) {
    reason = `Theoretical saturation reached (${totalConvergentReviews} convergent reviews; ${consecutiveCleanReviews} consecutive zero-mutation reviews).`;
  } else if (!baseMet) {
    reason = `Minimum convergent review base not reached (${totalConvergentReviews}/${minBase}).`;
  } else {
    reason = `Trailing zero-mutation window not reached (${consecutiveCleanReviews}/${windowSize} consecutive clean reviews).`;
  }

  return {
    totalConvergentReviews,
    consecutiveCleanReviews,
    windowSize,
    minBase,
    saturated,
    reason,
  };
}

/** Deterministically select up to `count` clean candidates using a seeded SHA-256 order. */
export function selectGreenAuditSample(candidates = [], { count = 5, seed = 0 } = {}) {
  if (!Array.isArray(candidates) || count <= 0) return [];
  const seedKey = String(seed);
  return [...candidates]
    .map((candidate) => ({
      candidate,
      rank: sha256(`${seedKey}:${candidate.owner_id}:${candidate.session_id}:${candidate.id}:${candidate.step_index}`),
    }))
    .sort((a, b) => (
      a.rank.localeCompare(b.rank) ||
      (a.candidate.created_ms || 0) - (b.candidate.created_ms || 0) ||
      String(a.candidate.id).localeCompare(String(b.candidate.id))
    ))
    .slice(0, count)
    .map((entry) => entry.candidate);
}

/** Ensure triage funnel, known L1 error counter, saturation audit, and TDD columns exist on `eval-trace.sqlite`. */
export function ensureTriageSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS known_l1_errors (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      step_index INTEGER NOT NULL,
      error_code TEXT NOT NULL,
      trace_id TEXT,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS known_l1_errors_code ON known_l1_errors(error_code);
    CREATE INDEX IF NOT EXISTS known_l1_errors_owner ON known_l1_errors(owner_id);
    CREATE TABLE IF NOT EXISTS saturation_log (
      id TEXT PRIMARY KEY,
      case_id TEXT UNIQUE NOT NULL REFERENCES cases(id),
      queue_id TEXT NOT NULL REFERENCES triage(id),
      reviewer_id TEXT NOT NULL,
      review_mode TEXT NOT NULL,
      verdict INTEGER NOT NULL,
      primary_failure TEXT,
      added_new_category INTEGER NOT NULL DEFAULT 0,
      modified_category_boundary INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL
    );
  `);
  const triageCols = db.prepare('PRAGMA table_info(triage)').all().map((column) => column.name);
  if (!triageCols.includes('source_bucket')) {
    db.exec("ALTER TABLE triage ADD COLUMN source_bucket TEXT NOT NULL DEFAULT 'anomaly_funnel'");
  }
  if (!triageCols.includes('audit_seed')) {
    db.exec('ALTER TABLE triage ADD COLUMN audit_seed TEXT');
  }
  if (!triageCols.includes('sampling_json')) {
    db.exec('ALTER TABLE triage ADD COLUMN sampling_json TEXT');
  }
  if (!triageCols.includes('updated_ms')) {
    db.exec('ALTER TABLE triage ADD COLUMN updated_ms INTEGER');
  }
  const caseCols = db.prepare('PRAGMA table_info(cases)').all().map((column) => column.name);
  if (!caseCols.includes('tdd_status')) {
    db.exec("ALTER TABLE cases ADD COLUMN tdd_status TEXT NOT NULL DEFAULT 'unverified'");
  }
}

/** Tier 1 persistence: record a deterministic L1/engineering failure without enqueuing human triage. */
export function recordKnownL1Error(db, { ownerId, taskId, sessionId, stepIndex, errorCode, traceId = null, now = Date.now() }) {
  db.prepare(
    'INSERT INTO known_l1_errors(id,owner_id,task_id,session_id,step_index,error_code,trace_id,created_ms) VALUES(?,?,?,?,?,?,?,?)',
  ).run(randomUUID(), ownerId, taskId, sessionId, stepIndex, errorCode, traceId, now);
}

/**
 * Tier 2/3 persistence: insert or merge reasons on the deduplicated triage cluster
 * without creating duplicate queue rows.
 */
export function enqueueOrMergeTriage(
  db,
  { ownerId, taskId, sessionId, stepIndex, traceId = null, text = '', reasons = [], sourceBucket = 'anomaly_funnel', auditSeed = null, sampling = null, now = Date.now() },
) {
  const cleanReasons = mergeReasons(reasons);
  if (!cleanReasons.length) return null;

  const existing = db.prepare(
    'SELECT * FROM triage WHERE owner_id=? AND session_id=? AND task_id=? AND step_index=?',
  ).get(ownerId, sessionId, taskId, stepIndex);

  if (existing) {
    // A later negative signal takes precedence. Keep the original sampling receipt for audit.
    const reclassify = sourceBucket === 'anomaly_funnel' &&
      ['stratified_positive_sample', 'weekly_green_audit'].includes(existing.source_bucket);
    const mergedReasons = mergeReasons(reclassify ? [] : parseJson(existing.reasons_json, []), cleanReasons);
    const nextText = typeof text === 'string' && text.length > 0 ? text : existing.text;
    const keepFailure = parseJson(existing.reasons_json, []).some(reason => ['task_failed', 'task_unconfirmed'].includes(reason));
    const nextTraceId = keepFailure ? existing.trace_id : traceId || existing.trace_id || null;
    db.prepare(
      'UPDATE triage SET trace_id=?,text=?,reasons_json=?,source_bucket=?,updated_ms=? WHERE id=?',
    ).run(nextTraceId, nextText, JSON.stringify(mergedReasons), reclassify ? sourceBucket : existing.source_bucket, now, existing.id);
    return {
      inserted: false,
      item: db.prepare('SELECT * FROM triage WHERE id=?').get(existing.id),
    };
  }

  const id = randomUUID();
  db.prepare(
    'INSERT INTO triage(id,owner_id,task_id,session_id,step_index,trace_id,text,reasons_json,status,created_ms,source_bucket,audit_seed,sampling_json,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, ownerId, taskId, sessionId, stepIndex, traceId, text || '', JSON.stringify(cleanReasons), 'pending', now, sourceBucket, auditSeed, sampling ? JSON.stringify(sampling) : null, now);

  return {
    inserted: true,
    item: db.prepare('SELECT * FROM triage WHERE id=?').get(id),
  };
}

/** Update trace_id on an existing triage row on later turns, preserving the original failure for review. */
export function refreshTriageTrace(db, { ownerId, taskId, sessionId, stepIndex, traceId, now = Date.now() }) {
  if (!traceId) return;
  db.prepare(
    `UPDATE triage SET trace_id=?,updated_ms=? WHERE owner_id=? AND session_id=? AND task_id=? AND step_index=?
     AND NOT EXISTS (SELECT 1 FROM json_each(reasons_json) WHERE value IN ('task_failed','task_unconfirmed'))`,
  ).run(traceId, now, ownerId, sessionId, taskId, stepIndex);
}

/** Append an immutable theoretical saturation audit entry for a convergent annotation. */
export function recordSaturationAudit(
  db,
  { caseId, queueId, reviewerId, reviewMode, verdict, primaryFailure = null, addedNewCategory = false, modifiedCategoryBoundary = false, now = Date.now() },
) {
  if (reviewMode !== 'convergent') return false;
  db.prepare(
    'INSERT INTO saturation_log(id,case_id,queue_id,reviewer_id,review_mode,verdict,primary_failure,added_new_category,modified_category_boundary,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(case_id) DO NOTHING',
  ).run(
    randomUUID(),
    caseId,
    queueId,
    reviewerId,
    reviewMode,
    verdict,
    primaryFailure || null,
    addedNewCategory ? 1 : 0,
    modifiedCategoryBoundary ? 1 : 0,
    now,
  );
  return true;
}

/** Format a raw SQLite triage row for HTTP responses. */
export function formatTriageItem(row) {
  return {
    id: row.id,
    queueId: row.id,
    taskId: row.task_id,
    threadId: row.session_id,
    stepIndex: row.step_index,
    traceId: row.trace_id,
    text: row.text,
    reasons: parseJson(row.reasons_json, []),
    sourceBucket: row.source_bucket || 'anomaly_funnel',
    ...(row.sampling_json ? { sampling: parseJson(row.sampling_json) } : {}),
    status: row.status,
    createdAt: row.created_ms,
    updatedAt: row.updated_ms ?? row.created_ms,
  };
}

// Automatic sampling and manual audits use the same eligibility rules across every step.
function cleanCandidates(db, { task, seedKey }) {
  return db.prepare(`
    SELECT t.owner_id, t.id, t.session_id, t.step_index, t.result_json, t.created_ms,
           q.id AS existing_queue_id, q.source_bucket AS existing_bucket, q.audit_seed AS existing_seed
    FROM tasks t
    JOIN users u ON u.id = t.owner_id
    LEFT JOIN triage q ON q.owner_id = t.owner_id AND q.session_id = t.session_id AND q.task_id = t.id AND q.step_index = t.step_index
    WHERE t.status = 'completed'
      ${task ? 'AND t.owner_id = ? AND t.id = ?' : ''}
      AND t.error_json IS NULL
      AND u.username NOT LIKE 'eval_trial_%'
      AND NOT EXISTS (
        SELECT 1 FROM turns tr
        WHERE tr.owner_id = t.owner_id AND tr.task_id = t.id AND tr.status IN ('failed', 'unconfirmed')
      )
      AND NOT EXISTS (
        SELECT 1 FROM feedback f
        WHERE f.owner_id = t.owner_id AND f.task_id = t.id AND f.rating = 'down'
      )
      AND NOT EXISTS (
        SELECT 1 FROM known_l1_errors e
        WHERE e.owner_id = t.owner_id AND e.task_id = t.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM triage other
        WHERE other.owner_id = t.owner_id AND other.session_id = t.session_id AND other.task_id = t.id
          ${task ? '' : "AND NOT (other.step_index = t.step_index AND other.source_bucket = 'weekly_green_audit' AND other.audit_seed IS ?)"}
      )
  `).all(...(task ? [task.owner_id, task.id] : [seedKey])).filter((row) => {
    const result = parseJson(row.result_json, {});
    if (result?.error) return false;
    if (Array.isArray(result?.checks) && result.checks.some((check) => check?.passed === false)) return false;
    return true;
  });
}

export function positiveSampleDecision(task, rate) {
  const variant = task.agent_variant || 'default';
  const attachments = parseJson(task.attachments_json, []).length ? 'with-attachments' : 'text-only';
  const stratum = `${variant}:${attachments}:${task.revise_count > 0 ? 'revised' : 'direct'}`;
  const method = 'stratified-sha256-v1';
  const key = JSON.stringify([method, stratum, task.owner_id, task.session_id, task.id, task.step_index]);
  const draw = Number.parseInt(sha256(key).slice(0, 8), 16) / 0x100000000;
  return draw < rate ? { method, stratum, rate } : null;
}

export function sampleCompletedTask(db, task, policy) {
  if (!policy.positiveSampleRate) return;
  const sampling = positiveSampleDecision(task, policy.positiveSampleRate);
  if (!sampling) return;
  const [candidate] = cleanCandidates(db, { task });
  if (!candidate) return;
  const sourceBucket = 'stratified_positive_sample';
  enqueueOrMergeTriage(db, {
    ownerId: task.owner_id, sessionId: task.session_id, taskId: task.id, stepIndex: task.step_index,
    traceId: parseJson(candidate.result_json)?.traceId,
    reasons: [sourceBucket], sourceBucket, sampling,
  });
}

/**
 * Tier 3 Anti-Goodhart green baseline audit: deterministically sample clean,
 * completed, zero-error, unqueued tasks into `triage` with `weekly_green_audit`.
 */
export function sampleGreenBaseline(db, { count = 5, seed = 0, now = Date.now() } = {}) {
  const seedKey = String(seed);
  const candidates = cleanCandidates(db, { seedKey });
  const selected = selectGreenAuditSample(candidates, { count, seed: seedKey });
  const sampled = [];
  const items = [];
  let alreadyQueuedCount = 0;

  for (const candidate of selected) {
    if (candidate.existing_queue_id) {
      alreadyQueuedCount += 1;
      const existing = db.prepare('SELECT * FROM triage WHERE id=?').get(candidate.existing_queue_id);
      if (existing) items.push(formatTriageItem(existing));
      continue;
    }
    const lastTurn = db.prepare(
      'SELECT trace_id FROM turns WHERE owner_id=? AND task_id=? AND step_index=? ORDER BY created_ms DESC,rowid DESC LIMIT 1',
    ).get(candidate.owner_id, candidate.id, candidate.step_index);
    const result = enqueueOrMergeTriage(db, {
      ownerId: candidate.owner_id,
      taskId: candidate.id,
      sessionId: candidate.session_id,
      stepIndex: candidate.step_index,
      traceId: lastTurn?.trace_id || null,
      text: '',
      reasons: ['green_baseline_audit'],
      sourceBucket: 'weekly_green_audit',
      auditSeed: seedKey,
      sampling: { method: 'weekly_green_audit', seed: seedKey },
      now,
    });
    if (result?.item) {
      const formatted = formatTriageItem(result.item);
      items.push(formatted);
      if (result.inserted) sampled.push(formatted);
      else alreadyQueuedCount += 1;
    }
  }

  return {
    sampled,
    items,
    sampledCount: sampled.length,
    alreadyQueuedCount,
    eligibleCount: candidates.length,
    seed,
    count,
    sourceBucket: 'weekly_green_audit',
  };
}

/** Summarize deterministic Tier 1 counters, Tier 2/3 queue distribution, and theoretical saturation. */
export function summarizeTriage(db, { minBase = DEFAULT_SATURATION_MIN_BASE, windowSize = DEFAULT_SATURATION_WINDOW_SIZE } = {}) {
  const errorRows = db.prepare(
    'SELECT error_code, COUNT(*) AS count FROM known_l1_errors GROUP BY error_code ORDER BY error_code',
  ).all();
  const byCode = {};
  let totalErrors = 0;
  for (const row of errorRows) {
    byCode[row.error_code] = row.count;
    totalErrors += row.count;
  }

  const triageRows = db.prepare('SELECT status, reasons_json, source_bucket FROM triage').all();
  const byBucket = { anomaly_funnel: 0, weekly_green_audit: 0, stratified_positive_sample: 0 };
  const byReason = {};
  let pending = 0;
  let annotated = 0;
  for (const row of triageRows) {
    if (row.status === 'annotated') annotated += 1;
    else pending += 1;
    const bucket = row.source_bucket || 'anomaly_funnel';
    byBucket[bucket] = (byBucket[bucket] || 0) + 1;
    for (const reason of parseJson(row.reasons_json, [])) {
      byReason[reason] = (byReason[reason] || 0) + 1;
    }
  }

  const saturationRows = db.prepare(
    'SELECT review_mode, added_new_category, modified_category_boundary FROM saturation_log ORDER BY created_ms, rowid',
  ).all();
  const saturation = checkTheoreticalSaturation(saturationRows, { minBase, windowSize });

  const tddRows = db.prepare('SELECT tdd_status, COUNT(*) AS count FROM cases GROUP BY tdd_status').all();
  const tddByStatus = { unverified: 0, verified_red_green: 0, failed_tdd: 0 };
  for (const row of tddRows) {
    const key = row.tdd_status || 'unverified';
    tddByStatus[key] = (tddByStatus[key] || 0) + row.count;
  }

  return {
    knownL1Errors: {
      total: totalErrors,
      byCode,
    },
    queue: {
      total: triageRows.length,
      pending,
      annotated,
      byBucket,
      byReason,
    },
    saturation,
    tddVerification: tddByStatus,
  };
}
