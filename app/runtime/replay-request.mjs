import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

import { loadWalkthrough } from '../eval/walkthrough.mjs';
import { validHistory } from '../eval/conversation.mjs';

export function variantRequestOptions(variant) {
  const skills = [...variant.requiredSkills];
  return {
    allowedSteps: variant.steps.map(step => step.id),
    instructions: skills.length === 1
      ? variant.skills.find(item => item.id === skills[0]).text
      : variant.instructions,
    skills,
  };
}

export const defaultTapeDir = new URL('../eval/fixtures/replay-tapes/', import.meta.url);

function buildSkillReadTools(skills) {
  if (!skills.length) {
    return [];
  }
  const skillNameSchema = skills.length === 1 ? { const: skills[0] } : { enum: skills };
  return [
    {
      type: 'function',
      name: 'skill_read',
      parameters: {
        type: 'object',
        properties: { skillName: skillNameSchema },
        required: ['skillName'],
        additionalProperties: false,
      },
    },
  ];
}

export async function buildReplayRequest({
  prompt,
  history = [],
  step,
  revision = '',
  attachments = [],
  allowedSteps = null,
  instructions = null,
  skills = null,
}) {
  const bundled = allowedSteps === null && instructions === null && skills === null;
  const demo = bundled ? loadWalkthrough() : null;
  const validSteps = bundled ? Object.keys(demo.fixture.outputs) : allowedSteps;
  if (!Array.isArray(validSteps) || !validSteps.length || !bundled &&
      (typeof instructions !== 'string' || !instructions.trim() || (skills !== null && !Array.isArray(skills)))) {
    throw Object.assign(new Error('Incomplete replay profile'), { code: 'REPLAY_REQUEST_INVALID' });
  }
  const normalizedStep = typeof step === 'number' ? validSteps[step] : step;
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    !validHistory(history) ||
    typeof normalizedStep !== 'string' ||
    !validSteps.includes(normalizedStep) ||
    typeof revision !== 'string' ||
    !Array.isArray(attachments)
  ) {
    throw Object.assign(new Error('Invalid replay scenario input'), { code: 'REPLAY_REQUEST_INVALID' });
  }
  const resolvedInstructions = typeof instructions === 'string' ? instructions : await readFile(demo.skillFile, 'utf8');
  const resolvedSkills = bundled ? demo.skills : skills ?? [];
  const references = attachments.map((attachment) => {
    if (
      typeof attachment?.path !== 'string' ||
      typeof attachment.content !== 'string' ||
      typeof attachment.sha256 !== 'string' ||
      createHash('sha256').update(attachment.content).digest('hex') !== attachment.sha256
    ) {
      throw Object.assign(new Error('Attachment hash does not match its content'), { code: 'ATTACHMENT_INTEGRITY_FAILED' });
    }
    return { path: attachment.path, content: attachment.content, sha256: attachment.sha256 };
  });
  return {
    model: 'handwritten-protocol-fixture',
    stream: true,
    instructions: resolvedInstructions,
    input: [...history,{role:'user',content:prompt}].map(({role,content})=>({
      type:'message',role,content:[{type:role==='assistant'?'output_text':'input_text',text:content}],
    })),
    workflow: { step: normalizedStep, revision },
    references,
    tools: buildSkillReadTools(resolvedSkills),
  };
}
