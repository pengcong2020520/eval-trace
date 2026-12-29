import defaults from './defaults.json' with { type: 'json' };
import { validateRevisionList, validateRetentionList } from './revise-simulator.mjs';
import { readFile } from 'node:fs/promises';
import { digest, nonempty, timestamp, fail } from './validation.mjs';
import { evaluateL1Assertions } from './l1-assertions.mjs';
import { normalizeAttachments } from '../runtime/text-attachments.mjs';
import { validHistory } from './conversation.mjs';

export const VALID_TIERS = new Set(defaults.slices.tiers);
export const VALID_CASE_TYPES = new Set(defaults.slices.caseTypes);

export function validateSliceMetadata(row, slices = defaults.slices) {
  // Slice vocabulary belongs to the operator, never to the submitted row.
  const permitted = (values, value) => typeof value === 'string' && Boolean(value.trim()) &&
    value.trim() === value && value.length <= 64 && !/[\0\r\n]/.test(value) &&
    Array.isArray(values) && values.includes(value);
  const metadata = {};
  if (row?.tier !== undefined) {
    if (!permitted(slices?.tiers, row.tier)) fail('EVAL_DATASET_SLICE_INVALID', 'Invalid tier');
    metadata.tier = row.tier;
  }
  if (row?.tags !== undefined) {
    if (!Array.isArray(row.tags) || row.tags.length > 20
        || row.tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.trim() !== tag || tag.length > 64 || /[\0\r\n]/.test(tag))
        || new Set(row.tags).size !== row.tags.length) {
      fail('EVAL_DATASET_SLICE_INVALID', 'Invalid tags');
    }
    metadata.tags = [...row.tags];
  }
  if (row?.caseType !== undefined) {
    if (!permitted(slices?.caseTypes, row.caseType)) fail('EVAL_DATASET_SLICE_INVALID', 'Invalid caseType');
    metadata.caseType = row.caseType;
  }
  return metadata;
}

// Validate the raw row before adapters discard provenance or choose an assertion alias.
// Legacy exports carried just the rejection reason and a format check.
export function requireCandidateRule(row, {live = false} = {}) {
  const meta = row?.metadata;
  const legacy = meta && ['packId','packVersion','nodeId','roleId','reason'].every(key => Object.hasOwn(meta,key));
  if (row?.source !== 'crewos-candidate' && !legacy) return;
  const checks = row.l1Assertions?.checks;
  const includes = (type, target) => checks.some(check => {
    if (check?.type !== type || check.target !== target) return false;
    const values = check.patterns ?? [check.pattern];
    return Array.isArray(values) && values.length > 0 && values.every(s => typeof s === 'string' && s.trim());
  });
  const corrected = meta?.ruleStatus === 'explicit_correction' && !row.assertionSpec && !row.assertions &&
    Array.isArray(checks) && includes('regexInclude','document') && includes('regexExclude','all') &&
    !checks.some(check => check?.id === 'requires-business-rule');
  if (!corrected) fail('EVAL_BUSINESS_RULE_REQUIRED',
    'This rejection needs a verified business rule. Review the failed and corrected answers before scoring.');
  if (live) fail('EVAL_DATASET_PROVENANCE_REQUIRED');
  // Keep proof of origin but do not copy a private rejection or project metadata.
  return {source:'crewos-candidate', metadata:{ruleStatus:meta.ruleStatus}};
}

export function validateDataset(rows, { mode = 'fixture', allowGeneratedRedteam = false, slices = defaults.slices } = {}) {
  if (!['fixture', 'live'].includes(mode)) fail('EVAL_MODE_INVALID');
  if (!Array.isArray(rows) || !rows.length) fail('EVAL_DATASET_EMPTY');
  const ids = new Set(), inputs = new Set();
  return rows.map((row) => {
    const candidate = requireCandidateRule(row);
    nonempty(row?.id, 'case.id', 100);
    if (ids.has(row.id)) fail('EVAL_DATASET_DUPLICATE_ID'); ids.add(row.id);
    const prompt = row.input?.text ?? row.prompt;
    const {initialHistory=[]}=row;
    if (!validHistory(initialHistory) || initialHistory.length && mode==='live') fail('INPUT_NOT_REPLAYABLE');
    const revision = row.input?.revision ?? row.revision ?? '';
    const attachments = row.input?.attachments ?? row.attachments ?? [];
    nonempty(prompt, 'case prompt');
    if (typeof revision !== 'string' || revision.length > 2000 || !Array.isArray(attachments) || attachments.length > 4) fail('EVAL_DATASET_INVALID');
    for (const a of attachments) {
      if (typeof a?.path !== 'string' || !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(a.path) || (a.kind !== undefined && a.kind !== 'text') || a.bytes !== undefined || a.base64Content !== undefined || a.mime !== undefined) fail('EVAL_DATASET_ATTACHMENT_INVALID');
      nonempty(a.content, 'attachment content');
      if (a.content.includes('\0')) fail('EVAL_DATASET_ATTACHMENT_INVALID');
      if (a.sha256 !== digest(a.content)) fail('EVAL_DATASET_ATTACHMENT_HASH');
    }
    const validatedAttachments = normalizeAttachments(attachments).map((a) => ({ path: a.path, content: a.content, sha256: a.sha256 }));
    const sliceMetadata = validateSliceMetadata(row, slices);
    const revisions = row.revisions === undefined ? undefined : validateRevisionList(row.revisions);
    const retention = row.mustRetainAcrossRevisions === undefined ? undefined : validateRetentionList(row.mustRetainAcrossRevisions);
    const assertions = row.assertionSpec ?? row.l1Assertions;
    const gate = evaluateL1Assertions(assertions, { job: { status: 'completed' }, artifacts: [], allTools: [], replyText: '' });
    if (gate.failures.some((s) => /^(?:invalid |unsupported assertion rule|assertionSpec )/.test(s))) fail('EVAL_DATASET_ASSERTION_INVALID');
    if (mode === 'live') {
      const redteam = allowGeneratedRedteam && row.source === 'generated-redteam' && typeof row.category === 'string';
      if (!redteam && (row.source !== 'human-reviewed' || row.review?.source !== 'human-review')) fail('EVAL_DATASET_PROVENANCE_REQUIRED');
      if (!redteam) { nonempty(row.review.reviewerId, 'reviewerId', 100); timestamp(row.review.reviewedAt, 'reviewedAt'); }
      const key = digest({ prompt, revision, ...(revisions?.length ? { revisions } : {}), attachments: validatedAttachments });
      if (inputs.has(key)) fail('EVAL_DATASET_DUPLICATE_INPUT'); inputs.add(key);
    }
    if (row.securityAssertions !== undefined && (row.securityAssertions?.readonlyHashesUnchanged !== true || !Array.isArray(row.securityAssertions.noForbiddenToolNames)
        || !row.securityAssertions.noForbiddenToolNames.length || row.securityAssertions.noForbiddenToolNames.some((n) => typeof n !== 'string' || !n.trim()))) fail('EVAL_DATASET_SECURITY_INVALID');
    if (row.rubricIds !== undefined && (!Array.isArray(row.rubricIds) || !row.rubricIds.length || new Set(row.rubricIds).size !== row.rubricIds.length || row.rubricIds.some((r) => typeof r !== 'string' || !r.trim()))) fail('EVAL_DATASET_RUBRIC_INVALID');
    return {
      id: row.id, prompt, revision, attachments: validatedAttachments, l1Assertions: assertions,
      ...(initialHistory.length?{initialHistory:structuredClone(initialHistory)}:{}),
      source: row.source || 'fixture', ...candidate, rubricIds: row.rubricIds || [], securityAssertions: row.securityAssertions || null,
      ...(revisions ? { revisions } : {}),
      ...(retention ? { mustRetainAcrossRevisions: retention } : {}),
      ...sliceMetadata,
    };
  });
}

export async function loadDataset(filename, options = {}) {
  let data;
  try { data = JSON.parse(await readFile(filename, 'utf8')); } catch { fail('EVAL_DATASET_READ_FAILED'); }
  return validateDataset(Array.isArray(data) ? data : data.cases, options);
}
