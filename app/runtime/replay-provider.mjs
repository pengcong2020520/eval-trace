import { bundledReplayProfile, packReplayProfile } from '../eval/replay-profile.mjs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createReplayTap } from '../scripts/replay-tap.mjs';
import { buildReplayRequest, defaultTapeDir, variantRequestOptions } from './replay-request.mjs';
import { loadWalkthrough } from '../eval/walkthrough.mjs';
import { scenarioFromData } from '../agents/scenario.mjs';
import { assertTrustedCatalogue, loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createObservability } from '../observability/bridge.mjs';

function replayError(code, message = code) {
  return Object.assign(new Error(message), { code });
}

export async function consumeResponsesSse(response, { requiredSkills = [] } = {}) {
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

  const rawUsage = completed.usage || completed.protocolEvidence?.usage || null;
  const fixtureUsage =
    rawUsage && typeof rawUsage === 'object'
      ? {
          inputTokens:
            Number.isSafeInteger(rawUsage.inputTokens ?? rawUsage.input_tokens) &&
            (rawUsage.inputTokens ?? rawUsage.input_tokens) >= 0
              ? (rawUsage.inputTokens ?? rawUsage.input_tokens)
              : 0,
          outputTokens:
            Number.isSafeInteger(rawUsage.outputTokens ?? rawUsage.output_tokens) &&
            (rawUsage.outputTokens ?? rawUsage.output_tokens) >= 0
              ? (rawUsage.outputTokens ?? rawUsage.output_tokens)
              : 0,
        }
      : null;
  const rawDelay = completed.protocolEvidence?.simulatedDelayMs;
  const simulatedDelayMs =
    Number.isFinite(rawDelay) && rawDelay > 0 && rawDelay <= 250 ? Math.trunc(rawDelay) : 0;

  const rawTools = completed.protocolEvidence?.tools;
  if (Array.isArray(rawTools) && rawTools.some(tool => !tool ||
      (tool.name === 'skill_read' && !requiredSkills.includes(tool.skillName)))) {
    throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
  }
  if (requiredSkills.length === 0) {
    return {
      text,
      tools: Array.isArray(rawTools) ? rawTools : [],
      ...(fixtureUsage ? { fixtureUsage } : {}),
      ...(simulatedDelayMs ? { simulatedDelayMs } : {}),
    };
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
  return {
    text,
    tools: rawTools,
    ...(fixtureUsage ? { fixtureUsage } : {}),
    ...(simulatedDelayMs ? { simulatedDelayMs } : {}),
  };
}

function sleepMs(ms, signal = null) {
  if (!ms || ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// A standalone version may share the tapes of the catalogue that owns it.
// Reject coincidental matches based on names alone, including identical skill IDs.
function tapeDirectory(catalogue) {
  if (!catalogue) return defaultTapeDir;
  const own = path.join(catalogue.root, 'replay-tapes');
  if (existsSync(own) || existsSync(path.join(catalogue.root, 'catalogue.json'))) return own;
  const parent = path.dirname(catalogue.root);
  if (!existsSync(path.join(parent, 'catalogue.json'))) return own;
  const root = loadVersionedCatalogue({ root: parent });
  const descriptor = root.variants[catalogue.stable];
  return descriptor && descriptor.hash === catalogue.variants[catalogue.stable].hash &&
    path.resolve(parent, descriptor.bundleDirectory) === catalogue.root ? path.join(parent, 'replay-tapes') : own;
}

export function replayUsage(recorded) {
  return {
    inputTokens: recorded?.inputTokens ?? 0,
    outputTokens: recorded?.outputTokens ?? 0,
    estimatedCost: 0,
    currency: 'CNY',
    source: 'handwritten-protocol-fixture',
  };
}

export function createReplayProvider({
  tapeDir = null,
  fetchImpl = globalThis.fetch,
  catalogue = null,
  agentDir = null,
  scenario,
} = {}) {
  const resolvedCatalogue = catalogue
    ? assertTrustedCatalogue(catalogue)
    : agentDir
      ? loadVersionedCatalogue({ root: agentDir })
      : null;
  const selected = resolvedCatalogue ?? loadVersionedCatalogue();
  const stable = selected.variants[selected.stable];
  const defaultVariant = resolvedCatalogue ? stable : null;
  const demoSkills = defaultVariant ? [] : loadWalkthrough().skills;
  const tap = createReplayTap({ tapeDir: tapeDir ?? tapeDirectory(resolvedCatalogue) });
  const observability = createObservability();
  let started = null;
  let closed = false;

  const availableVariants = resolvedCatalogue
    ? [
        resolvedCatalogue.stable,
        ...Object.keys(resolvedCatalogue.variants).filter((name) => name !== resolvedCatalogue.stable),
      ]
    : [];

  return {
    supportsHistory: true,
    replayProfile: resolvedCatalogue ? packReplayProfile(resolvedCatalogue,tapeDir)
      : tapeDir || scenario !== undefined ? null : bundledReplayProfile(),
    agentId: selected.agentId,
    agentVersion: stable.version,
    catalogue: resolvedCatalogue,
    availableVariants,
    requiredSkills: defaultVariant ? [...defaultVariant.requiredSkills] : [...demoSkills],
    workflow: stable.workflow,
    observability,
    scenario: scenario === undefined ? structuredClone(!resolvedCatalogue && tapeDir ? null : selected.scenario) : scenarioFromData(scenario),
    async generate({ prompt, history, step, revision = '', attachments = [], variant = null, observationContext = null, signal }) {
      if (closed) throw replayError('REPLAY_PROVIDER_CLOSED');
      const activeVariant = resolvedCatalogue
        ? variant
          ? Object.hasOwn(resolvedCatalogue.variants, variant) && resolvedCatalogue.variants[variant]
          : defaultVariant
        : null;
      if (resolvedCatalogue && !activeVariant) {
        throw replayError('INVALID_VARIANT', 'Unknown replay variant');
      }
      if (observationContext && activeVariant?.hash) {
        try {
          observationContext.setVersion(activeVariant.hash);
        } catch {}
      }

      const options = activeVariant ? variantRequestOptions(activeVariant) : {};
      const requiredSkills = options.skills ?? demoSkills;
      const effectiveBody = await buildReplayRequest({ prompt, history, step, revision, attachments, ...options });
      started ||= tap.listen();
      const port = await started;
      const response = await fetchImpl(`http://127.0.0.1:${port}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(effectiveBody),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      });
      const result = await consumeResponsesSse(response, { requiredSkills });
      const expectedHashes = activeVariant
        ? new Map(activeVariant.skills.map(item => [item.id, item.sha256]))
        : new Map(requiredSkills.map(id => [id, createHash('sha256').update(effectiveBody.instructions).digest('hex')]));
      if (!result.tools.every(tool => tool.name !== 'skill_read' ||
        (tool.status === 'completed' && expectedHashes.has(tool.skillName) && tool.sha256 === expectedHashes.get(tool.skillName)))) {
        throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
      }
      if (result.simulatedDelayMs > 0) {
        await sleepMs(result.simulatedDelayMs, signal);
      }
      if (observationContext && Array.isArray(result.tools)) {
        const nowMs = Date.now();
        for (let i = 0; i < result.tools.length; i++) {
          const tool = result.tools[i];
          const outputText =
            typeof tool.output === 'string'
              ? tool.output
              : tool.output !== undefined
                ? JSON.stringify(tool.output)
                : '';
          const payloadBytes = Number.isFinite(tool.payloadBytes)
            ? tool.payloadBytes
            : Buffer.byteLength(outputText || JSON.stringify(tool), 'utf8');
          const fedBytes = Number.isFinite(tool.fedBytes) ? tool.fedBytes : payloadBytes;
          observationContext.child({
            name: `tool-${String(tool.name || 'unknown').replace(/_/g, '-')}`,
            startMs: Math.max(0, nowMs - Math.max(1, result.tools.length - i)),
            endMs: nowMs,
            status: tool.status === 'completed' ? 'OK' : 'ERROR',
            attributes: {
              'langfuse.observation.type': 'tool',
              'tool.name': String(tool.name || 'unknown'),
              ...(tool.skillName ? { 'tool.skill_name': tool.skillName } : {}),
              'tool.side_effect': 'read',
              'tool.payload_bytes': payloadBytes,
              'tool.fed_bytes': fedBytes,
              ...(outputText ? { 'langfuse.observation.output': outputText } : {}),
            },
          });
        }
      }
      return {
        text: result.text,
        tools: result.tools,
        ...(activeVariant ? { variant: activeVariant.variant, agentHash: activeVariant.hash } : {}),
        usage: replayUsage(result.fixtureUsage),
      };
    },
    async close() {
      closed = true;
      if (started) {
        await started;
        await tap.close();
      }
      await observability.close();
    },
  };
}
