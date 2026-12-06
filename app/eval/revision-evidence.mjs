import { digest, nonempty, fail } from './validation.mjs';

export const JUDGE_USER_AGENT = 'eval-trace/0.2.0';
export function judgeSessionId(rubric, input) { return digest({ rubric, input }); }

/** A response fingerprint is strongest; a configured model ID remains declared provenance. */
export function revisionContext({ revisionPolicy = 'response-revision' } = {}) {
  if (!['response-revision', 'declared-model'].includes(revisionPolicy)) fail('JUDGE_REVISION_POLICY_INVALID');
  return { revisionPolicy };
}

export async function readBoundedJson(response, maxBytes = 262144) {
  if (!response.body) fail('JUDGE_RESPONSE_INVALID');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) fail('JUDGE_RESPONSE_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail('JUDGE_RESPONSE_INVALID'); }
}

export function validateRevisionEvidence(evidence, { model, modelRevision, revisionPolicy = 'response-revision', requestIds } = {}) {
  revisionContext({ revisionPolicy });
  if (!evidence || evidence.kind !== revisionPolicy || evidence.model !== model || evidence.modelRevision !== modelRevision ||
      !Array.isArray(evidence.responses) || evidence.responses.length !== 2 ||
      evidence.responses.some((row, index) => row.requestId !== requestIds?.[index] || row.model !== model ||
        (revisionPolicy === 'response-revision' && row.modelRevision !== modelRevision))) fail('JUDGE_REVISION_EVIDENCE_INVALID');
  nonempty(modelRevision, 'model revision', 200);
  return evidence;
}
