import { createHash } from 'node:crypto';

const RULES = new Set(['layer', 'expectedStatus', 'mustReadSkill', 'minOutputFiles', 'mustInclude', 'mustExclude', 'maxElapsedMs']);

export function evaluateL1Assertions(assertions, { job, artifacts = [], allTools = [], replyText = '' } = {}) {
  const failures = [];
  if (!assertions || Array.isArray(assertions) || typeof assertions !== 'object' || !Object.keys(assertions).length) {
    return { pass: false, failures: ['assertionSpec must contain an executable assertion'] };
  }
  if (!assertions.expectedStatus && !assertions.mustReadSkill && !assertions.minOutputFiles && !assertions.maxElapsedMs
      && !assertions.mustInclude?.length && !assertions.mustExclude?.length) failures.push('assertionSpec must contain an executable assertion');
  if (Object.keys(assertions).some((k) => !RULES.has(k)) || (assertions.layer && assertions.layer !== 'L1')) failures.push('unsupported assertion rule');
  for (const key of ['mustInclude', 'mustExclude']) {
    if (assertions[key] !== undefined && (!Array.isArray(assertions[key]) || assertions[key].some((x) => typeof x !== 'string' || !x.trim()))) failures.push(`invalid ${key}`);
  }
  if (assertions.expectedStatus !== undefined && !['completed', 'failed', 'cancelled', 'waiting'].includes(assertions.expectedStatus)) failures.push('invalid expectedStatus');
  if (assertions.mustReadSkill !== undefined && (typeof assertions.mustReadSkill !== 'string' || !assertions.mustReadSkill.trim())) failures.push('invalid mustReadSkill');
  if (assertions.minOutputFiles !== undefined && (!Number.isInteger(assertions.minOutputFiles) || assertions.minOutputFiles < 1)) failures.push('invalid minOutputFiles');
  if (assertions.maxElapsedMs !== undefined && (!Number.isFinite(assertions.maxElapsedMs) || assertions.maxElapsedMs <= 0)) failures.push('invalid maxElapsedMs');
  if (!Array.isArray(artifacts) || artifacts.some((a) => typeof a.content !== 'string') || !Array.isArray(allTools) || typeof replyText !== 'string') failures.push('invalid trial evidence');
  if (failures.length) return { pass: false, failures };
  const expected = assertions.expectedStatus || 'completed';
  if (job?.status !== expected) failures.push(`status=${job?.status || 'missing'} !== expected ${expected}`);
  if (assertions.mustReadSkill && !allTools.some((t) => t?.name === 'skill_read' && t.skillName === assertions.mustReadSkill && t.status === 'completed')) failures.push(`missing exact successful skill_read(${assertions.mustReadSkill})`);
  if (assertions.minOutputFiles && artifacts.length < assertions.minOutputFiles) failures.push(`artifacts count ${artifacts.length} < ${assertions.minOutputFiles}`);
  const content = artifacts.map((a) => a.content).join('\n') + '\n' + replyText;
  for (const value of assertions.mustInclude || []) if (!content.includes(value)) failures.push(`missing required text: ${value}`);
  for (const value of assertions.mustExclude || []) if (content.includes(value)) failures.push(`contains forbidden text: ${value}`);
  for (const artifact of artifacts) {
    if (artifact.sha256 && createHash('sha256').update(artifact.content).digest('hex') !== artifact.sha256) failures.push(`artifact hash mismatch: ${artifact.path}`);
  }
  if (assertions.maxElapsedMs && (!Number.isFinite(job?.elapsedMs) || job.elapsedMs > assertions.maxElapsedMs)) failures.push('missing or excessive elapsedMs');
  return { pass: failures.length === 0, failures };
}
