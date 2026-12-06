import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createReplayTap } from '../scripts/replay-tap.mjs';
import { buildReplayRequest, defaultTapeDir } from './replay-request.mjs';
import { DEMO_PROMPT, DEMO_REVISION, DEMO_ATTACHMENTS } from '../eval/scenario.mjs';
import { assertTrustedCatalogue, loadVersionedCatalogue } from '../agents/catalogue.mjs';

function replayError(code, message = code) {
  return Object.assign(new Error(message), { code });
}

export async function consumeResponsesSse(response, { requiredSkills = ['spec-writer'] } = {}) {
  if (!response.ok) {
    let code = 'REPLAY_UPSTREAM_FAILED';
    try {
      code = (await response.json()).error || code;
    } catch {}
    throw replayError(code);
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    throw replayError('REPLAY_COMPLETION_INVALID');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let text = '';
  let completed = null;
  let bytes = 0;
  let seen = false;

  function frame(raw) {
    const payload = raw
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!payload || payload === '[DONE]') return;
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      throw replayError('REPLAY_COMPLETION_INVALID');
    }
    if (completed) throw replayError('REPLAY_COMPLETION_INVALID');
    if (event.type === 'response.output_text.delta') {
      if (typeof event.delta !== 'string') throw replayError('REPLAY_COMPLETION_INVALID');
      text += event.delta;
    } else if (event.type === 'response.completed') {
      completed = event.response;
      if (!completed || completed.status !== 'completed') throw replayError('REPLAY_COMPLETION_INVALID');
    } else {
      throw replayError('REPLAY_COMPLETION_INVALID');
    }
    seen = true;
  }

  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 262144) throw replayError('REPLAY_COMPLETION_TOO_LARGE');
      pending += decoder.decode(chunk, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      let end;
      while ((end = pending.indexOf('\n\n')) >= 0) {
        frame(pending.slice(0, end));
        pending = pending.slice(end + 2);
      }
    }
    pending += decoder.decode();
    if (pending.trim()) throw replayError('REPLAY_COMPLETION_INVALID');
  } catch (error) {
    if (error.code) throw error;
    throw replayError('REPLAY_COMPLETION_INVALID');
  }

  const output = completed?.output;
  const messages = Array.isArray(output) ? output.filter((item) => item?.type === 'message') : [];
  if (
    messages.some(
      (message) =>
        !Array.isArray(message.content) ||
        message.content.some((content) => content?.type !== 'output_text' || typeof content.text !== 'string'),
    )
  ) {
    throw replayError('REPLAY_COMPLETION_INVALID');
  }
  const finalText = messages.flatMap((message) => message.content).map((item) => item.text).join('');
  if (!seen || !completed || !text.trim() || finalText !== text) {
    throw replayError('REPLAY_COMPLETION_INVALID');
  }

  const rawTools = completed.protocolEvidence?.tools;
  if (requiredSkills.length === 0) {
    return { text, tools: Array.isArray(rawTools) ? rawTools : [] };
  }
  if (!Array.isArray(rawTools)) {
    throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
  }
  const satisfied = requiredSkills.every((skillName) =>
    rawTools.some((tool) => tool.name === 'skill_read' && tool.skillName === skillName && tool.status === 'completed'),
  );
  if (!satisfied) {
    throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
  }
  return { text, tools: rawTools };
}

export function createReplayProvider({
  tapeDir = null,
  fetchImpl = globalThis.fetch,
  catalogue = null,
  agentDir = null,
} = {}) {
  const resolvedCatalogue = catalogue
    ? assertTrustedCatalogue(catalogue)
    : agentDir
      ? loadVersionedCatalogue({ root: agentDir })
      : null;
  const defaultVariant = resolvedCatalogue ? resolvedCatalogue.variants[resolvedCatalogue.stable] : null;
  const packTapeDir =
    !tapeDir && resolvedCatalogue?.root && existsSync(path.join(resolvedCatalogue.root, 'replay-tapes'))
      ? path.join(resolvedCatalogue.root, 'replay-tapes')
      : null;
  const tap = createReplayTap({ tapeDir: tapeDir || packTapeDir || defaultTapeDir });
  let started = null;
  let closed = false;

  const availableVariants = resolvedCatalogue
    ? [
        resolvedCatalogue.stable,
        ...Object.keys(resolvedCatalogue.variants).filter((name) => name !== resolvedCatalogue.stable),
      ]
    : [];

  return {
    agentId: resolvedCatalogue?.agentId || 'doc-architect',
    catalogue: resolvedCatalogue,
    availableVariants,
    requiredSkills: defaultVariant ? [...defaultVariant.requiredSkills] : ['spec-writer'],
    workflow: defaultVariant ? defaultVariant.workflow : null,
    scenario: { prompt: DEMO_PROMPT, revision: DEMO_REVISION, attachments: structuredClone(DEMO_ATTACHMENTS) },
    async generate({ prompt, step, revision = '', attachments = [], variant = null, signal }) {
      if (closed) throw replayError('REPLAY_PROVIDER_CLOSED');
      const activeVariant = resolvedCatalogue
        ? variant
          ? resolvedCatalogue.variants[variant]
          : defaultVariant
        : null;
      if (resolvedCatalogue && !activeVariant) {
        throw replayError('INVALID_VARIANT', 'Unknown replay variant');
      }

      const requiredSkills = activeVariant ? [...activeVariant.requiredSkills] : ['spec-writer'];
      const allowedSteps = activeVariant ? activeVariant.steps.map((item) => item.id) : null;
      const useCustomPackRequest = Boolean(
        activeVariant &&
          !(activeVariant.id === 'doc-architect' && !packTapeDir && !tapeDir && requiredSkills.length === 1 && requiredSkills[0] === 'spec-writer'),
      );
      const customInstructions = useCustomPackRequest
        ? requiredSkills.length === 1
          ? activeVariant.skills.find((item) => item.id === requiredSkills[0])?.text || activeVariant.instructions
          : activeVariant.instructions
        : null;

      const body = await buildReplayRequest({
        prompt,
        step,
        revision,
        attachments,
        ...(allowedSteps ? { allowedSteps } : {}),
        ...(useCustomPackRequest ? { instructions: customInstructions, skills: requiredSkills } : {}),
      });
      started ||= tap.listen();
      const port = await started;
      const response = await fetchImpl(`http://127.0.0.1:${port}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      });
      const result = await consumeResponsesSse(response, { requiredSkills });
      if (requiredSkills.length > 0) {
        if (!useCustomPackRequest) {
          const skillSha256 = createHash('sha256').update(body.instructions).digest('hex');
          if (!result.tools.every((tool) => tool.name === 'skill_read' && tool.skillName === 'spec-writer' && tool.sha256 === skillSha256)) {
            throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
          }
        } else {
          const expectedHashes = new Map(activeVariant.skills.map((item) => [item.id, item.sha256]));
          const allRequiredVerified = requiredSkills.every((skillId) =>
            result.tools.some(
              (tool) =>
                tool.name === 'skill_read' &&
                tool.skillName === skillId &&
                tool.status === 'completed' &&
                (!tool.sha256 || tool.sha256 === expectedHashes.get(skillId)),
            ),
          );
          if (!allRequiredVerified) {
            throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
          }
        }
      }
      return {
        ...result,
        ...(activeVariant ? { variant: activeVariant.variant, agentHash: activeVariant.hash } : {}),
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          estimatedCost: 0,
          currency: 'CNY',
          source: 'handwritten-protocol-fixture',
        },
      };
    },
    async close() {
      closed = true;
      if (started) {
        await started;
        await tap.close();
      }
    },
  };
}
