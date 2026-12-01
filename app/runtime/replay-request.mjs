import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const skillFile = new URL('../eval/fixtures/spec-writer.md', import.meta.url);
export const defaultTapeDir = new URL('../eval/fixtures/replay-tapes/', import.meta.url);

export async function buildReplayRequest({ prompt, step, revision = '', attachments = [] }) {
  const normalizedStep = step === 0 ? 'outline' : step === 1 ? 'final' : step;
  if (typeof prompt !== 'string' || !prompt.trim() || !['outline', 'final'].includes(normalizedStep)
      || typeof revision !== 'string' || !Array.isArray(attachments)) {
    throw Object.assign(new Error('Invalid replay scenario input'), { code: 'REPLAY_REQUEST_INVALID' });
  }
  const skill = await readFile(skillFile, 'utf8');
  const references = attachments.map((a) => {
    if (typeof a?.path !== 'string' || typeof a.content !== 'string' || typeof a.sha256 !== 'string'
        || createHash('sha256').update(a.content).digest('hex') !== a.sha256) {
      throw Object.assign(new Error('Attachment hash does not match its content'), { code: 'ATTACHMENT_INTEGRITY_FAILED' });
    }
    return { path: a.path, content: a.content, sha256: a.sha256 };
  });
  return {
    model: 'handwritten-protocol-fixture', stream: true,
    instructions: skill,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }],
    workflow: { step: normalizedStep, revision }, references,
    tools: [{ type: 'function', name: 'skill_read', parameters: { type: 'object', properties: { skillName: { const: 'spec-writer' } }, required: ['skillName'], additionalProperties: false } }],
  };
}
