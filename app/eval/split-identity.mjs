import { digest, fail } from './validation.mjs';

const normalizeText = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').trim();

export function caseInputFingerprint(row) {
  const prompt = row?.input?.text ?? row?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim()) fail('EVAL_DATASET_INVALID', 'Every case needs a prompt');
  const attachments = row?.input?.attachments ?? row?.attachments ?? [];
  if (!Array.isArray(attachments)) fail('EVAL_DATASET_INVALID', 'Case attachments must be an array');
  const normalizedAttachments = attachments.map((attachment) => {
    if (typeof attachment?.path !== 'string' || typeof attachment.content !== 'string') {
      fail('EVAL_DATASET_INVALID', 'Every attachment needs a path and content');
    }
    return { path: attachment.path, content: normalizeText(attachment.content) };
  }).sort((a, b) => a.path.localeCompare(b.path) || a.content.localeCompare(b.content));
  return digest(JSON.stringify({ prompt: normalizeText(prompt), attachments: normalizedAttachments }));
}

/** Compare case identity and canonical prompt plus attachment contents before any trial. */
export function assertDisjointSplits(train, val, holdout) {
  const splits = { train, val, holdout };
  const seenIds = new Map();
  const seenInputs = new Map();
  const digests = {};
  for (const [name, cases] of Object.entries(splits)) {
    if (!Array.isArray(cases) || !cases.length) fail('EVAL_DATASET_EMPTY', `${name} must contain cases`);
    const rows = [];
    for (const row of cases) {
      if (typeof row?.id !== 'string' || !row.id.trim()) fail('EVAL_DATASET_INVALID', `${name} case needs an id`);
      const inputSha256 = caseInputFingerprint(row);
      const previousId = seenIds.get(row.id);
      const previousInput = seenInputs.get(inputSha256);
      if (previousId || previousInput) {
        fail('DATA_LEAKAGE_DETECTED', `${name}:${row.id} overlaps ${previousId || previousInput}`);
      }
      seenIds.set(row.id, `${name}:${row.id}`);
      seenInputs.set(inputSha256, `${name}:${row.id}`);
      rows.push({ id: row.id, inputSha256 });
    }
    digests[name] = digest(JSON.stringify(rows.sort((a, b) => a.id.localeCompare(b.id))));
  }
  return digests;
}
