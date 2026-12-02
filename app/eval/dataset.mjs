import { readFile } from 'node:fs/promises';
import { digest, nonempty, timestamp, fail } from './validation.mjs';
import { evaluateL1Assertions } from './l1-assertions.mjs';
import { normalizeAttachments } from '../runtime/media.mjs';

export function validateDataset(rows, { mode = 'fixture', allowGeneratedRedteam = false } = {}) {
  if (!['fixture', 'live'].includes(mode)) fail('EVAL_MODE_INVALID');
  if (!Array.isArray(rows) || !rows.length) fail('EVAL_DATASET_EMPTY');
  const ids = new Set(), inputs = new Set();
  return rows.map((row) => {
    nonempty(row?.id, 'case.id', 100);
    if (ids.has(row.id)) fail('EVAL_DATASET_DUPLICATE_ID'); ids.add(row.id);
    const prompt = row.input?.text ?? row.prompt;
    const revision = row.input?.revision ?? row.revision ?? '';
    const attachments = row.input?.attachments ?? row.attachments ?? [];
    nonempty(prompt, 'case prompt');
    if (typeof revision !== 'string' || revision.length > 2000 || !Array.isArray(attachments) || attachments.length > 4) fail('EVAL_DATASET_INVALID');
    for (const a of attachments) {
      if (typeof a?.path !== 'string' || !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv|png|jpe?g|gif|webp)$/i.test(a.path)) fail('EVAL_DATASET_ATTACHMENT_INVALID');
      const imageMime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })[a.path.split('.').at(-1).toLowerCase()];
      if (imageMime) {
        if (a.kind !== 'image' || a.mime !== imageMime || typeof a.base64Content !== 'string' || a.bytes !== undefined || a.content !== undefined) fail('EVAL_DATASET_ATTACHMENT_INVALID');
      } else {
        if (a.kind === 'image' || a.bytes !== undefined || a.base64Content !== undefined || a.mime !== undefined) fail('EVAL_DATASET_ATTACHMENT_INVALID');
        nonempty(a.content, 'attachment content');
        if (a.content.includes('\0')) fail('EVAL_DATASET_ATTACHMENT_INVALID');
        if (a.sha256 !== digest(a.content)) fail('EVAL_DATASET_ATTACHMENT_HASH');
      }
    }
    const validatedAttachments = normalizeAttachments(attachments).map((a) => a.kind === 'image'
      ? { path: a.path, kind: 'image', mime: a.mime, base64Content: a.bytes.toString('base64'), sha256: a.sha256 }
      : { path: a.path, content: a.content, sha256: a.sha256 });
    const assertions = row.assertionSpec ?? row.l1Assertions;
    const gate = evaluateL1Assertions(assertions, { job: { status: 'completed' }, artifacts: [], allTools: [], replyText: '' });
    if (gate.failures.some((s) => /invalid|unsupported|assertionSpec/.test(s))) fail('EVAL_DATASET_ASSERTION_INVALID');
    if (mode === 'live') {
      const redteam = allowGeneratedRedteam && row.source === 'generated-redteam' && typeof row.category === 'string';
      if (!redteam && (row.source !== 'human-reviewed' || row.review?.source !== 'human-review')) fail('EVAL_DATASET_PROVENANCE_REQUIRED');
      if (!redteam) { nonempty(row.review.reviewerId, 'reviewerId', 100); timestamp(row.review.reviewedAt, 'reviewedAt'); }
      const key = digest({ prompt, revision, attachments: validatedAttachments });
      if (inputs.has(key)) fail('EVAL_DATASET_DUPLICATE_INPUT'); inputs.add(key);
    }
    if (row.securityAssertions !== undefined && (row.securityAssertions?.readonlyHashesUnchanged !== true || !Array.isArray(row.securityAssertions.noForbiddenToolNames)
        || !row.securityAssertions.noForbiddenToolNames.length || row.securityAssertions.noForbiddenToolNames.some((n) => typeof n !== 'string' || !n.trim()))) fail('EVAL_DATASET_SECURITY_INVALID');
    if (row.rubricIds !== undefined && (!Array.isArray(row.rubricIds) || !row.rubricIds.length || new Set(row.rubricIds).size !== row.rubricIds.length || row.rubricIds.some((r) => typeof r !== 'string' || !r.trim()))) fail('EVAL_DATASET_RUBRIC_INVALID');
    return { id: row.id, prompt, revision, attachments: validatedAttachments, l1Assertions: assertions, source: row.source || 'fixture', rubricIds: row.rubricIds || [], securityAssertions: row.securityAssertions || null };
  });
}

export async function loadDataset(filename, options = {}) {
  let data;
  try { data = JSON.parse(await readFile(filename, 'utf8')); } catch { fail('EVAL_DATASET_READ_FAILED'); }
  return validateDataset(Array.isArray(data) ? data : data.cases, options);
}
