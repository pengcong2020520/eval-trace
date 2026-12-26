import { createHash } from 'node:crypto';
import { agentRules, evaluateAgentRules } from './agent-assertions.mjs';
import { validateDocChecks, evaluateDocChecks } from './doc-checks.mjs';

const RULES = new Set(['layer', 'expectedStatus', 'mustReadSkill', 'minOutputFiles', 'mustInclude', 'mustExclude', 'atMostOnce', 'expectedReplies', 'maxElapsedMs', 'checks', ...agentRules]);

export function evaluateL1Assertions(assertions, { job, artifacts = [], allTools = [], replyText = '', attachments = [], prompt = '', output, usage } = {}) {
  const failures = [];
  if (!assertions || Array.isArray(assertions) || typeof assertions !== 'object' || !Object.keys(assertions).length) {
    return { pass: false, failures: ['assertionSpec must contain an executable assertion'], checks: [] };
  }
  if (!assertions.expectedStatus && !assertions.mustReadSkill && !assertions.minOutputFiles && !assertions.maxElapsedMs
      && !assertions.expectedReplies?.length && !assertions.mustInclude?.length && !assertions.atMostOnce?.length && !assertions.mustExclude?.length && !assertions.checks?.length
      && !agentRules.some(key => assertions[key] !== undefined)) {
    failures.push('assertionSpec must contain an executable assertion');
  }
  if (Object.keys(assertions).some((k) => !RULES.has(k)) || (assertions.layer && assertions.layer !== 'L1')) failures.push('unsupported assertion rule');
  for (const key of ['mustInclude', 'mustExclude', 'atMostOnce', 'expectedReplies']) {
    if (assertions[key] !== undefined && (!Array.isArray(assertions[key]) || assertions[key].some((x) => typeof x !== 'string' || !x.trim()))) failures.push(`invalid ${key}`);
  }
  if (assertions.expectedStatus !== undefined && !['completed', 'failed', 'cancelled', 'waiting'].includes(assertions.expectedStatus)) failures.push('invalid expectedStatus');
  if (assertions.mustReadSkill !== undefined && (typeof assertions.mustReadSkill !== 'string' || !assertions.mustReadSkill.trim())) failures.push('invalid mustReadSkill');
  if (assertions.minOutputFiles !== undefined && (!Number.isInteger(assertions.minOutputFiles) || assertions.minOutputFiles < 1)) failures.push('invalid minOutputFiles');
  if (assertions.maxElapsedMs !== undefined && (!Number.isFinite(assertions.maxElapsedMs) || assertions.maxElapsedMs <= 0)) failures.push('invalid maxElapsedMs');
  if (assertions.checks !== undefined) {
    for (const err of validateDocChecks(assertions.checks)) failures.push(`invalid checks: ${err}`);
  }
  if (!Array.isArray(artifacts) || artifacts.some((a) => typeof a?.content !== 'string') || !Array.isArray(allTools)
      || typeof replyText !== 'string' || !Array.isArray(attachments) || typeof prompt !== 'string') {
    failures.push('invalid trial evidence');
  }
  if (failures.length) return { pass: false, failures, checks: [] };
  const expected = assertions.expectedStatus || 'completed';
  failures.push(...evaluateAgentRules(assertions,{ job, artifacts, allTools, replyText, output, usage }));
  if (job?.status !== expected) failures.push(`status=${job?.status || 'missing'} !== expected ${expected}`);
  if (assertions.mustReadSkill && !allTools.some((t) => t?.name === 'skill_read' && t.skillName === assertions.mustReadSkill && t.status === 'completed')) failures.push(`missing exact successful skill_read(${assertions.mustReadSkill})`);
  if (assertions.minOutputFiles && artifacts.length < assertions.minOutputFiles) failures.push(`artifacts count ${artifacts.length} < ${assertions.minOutputFiles}`);
  const content = artifacts.map((a) => a.content).join('\n') + '\n' + replyText;
  if (assertions.expectedReplies !== undefined) {
    const answer = replyText || (artifacts.length===1 ? artifacts[0].content : '');
    if (!Array.isArray(assertions.expectedReplies) || !assertions.expectedReplies.length) failures.push('invalid expectedReplies');
    else if (typeof answer!=='string' || !assertions.expectedReplies.some(v=>typeof v==='string' && answer.trim()===v.trim()))
      failures.push('response differs from reference');
  }
  for (const value of assertions.mustInclude || []) if (!content.includes(value)) failures.push(`missing required text: ${value}`);
  for (const value of assertions.mustExclude || []) if (content.includes(value)) failures.push(`contains forbidden text: ${value}`);
  for (const value of assertions.atMostOnce || []) {
    const first = content.indexOf(value);
    if (first >= 0 && content.includes(value, first + value.length)) failures.push(`repeated text: ${value}`);
  }
  for (const artifact of artifacts) {
    if (artifact.sha256 && createHash('sha256').update(artifact.content).digest('hex') !== artifact.sha256) failures.push(`artifact hash mismatch: ${artifact.path}`);
  }
  if (assertions.maxElapsedMs && (!Number.isFinite(job?.elapsedMs) || job.elapsedMs > assertions.maxElapsedMs)) failures.push('missing or excessive elapsedMs');
  let checkResults = [];
  if (assertions.checks?.length) {
    const evaluated = evaluateDocChecks(assertions.checks, { artifacts, replyText, attachments, prompt });
    checkResults = evaluated.checks;
    failures.push(...evaluated.failures);
  }
  return { pass: failures.length === 0, failures, checks: checkResults };
}
