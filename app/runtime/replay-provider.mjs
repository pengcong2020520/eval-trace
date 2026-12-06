import { createHash } from 'node:crypto';
import { createReplayTap } from '../scripts/replay-tap.mjs';
import { buildReplayRequest, defaultTapeDir } from './replay-request.mjs';
import { DEMO_PROMPT, DEMO_REVISION, DEMO_ATTACHMENTS } from '../eval/scenario.mjs';

function replayError(code, message = code) { return Object.assign(new Error(message), { code }); }

export async function consumeResponsesSse(response) {
  if (!response.ok) {
    let code = 'REPLAY_UPSTREAM_FAILED';
    try { code = (await response.json()).error || code; } catch {}
    throw replayError(code);
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) throw replayError('REPLAY_COMPLETION_INVALID');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', text = '', completed = null, bytes = 0, seen = false;
  function frame(raw) {
    const payload = raw.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!payload || payload === '[DONE]') return;
    let event;
    try { event = JSON.parse(payload); } catch { throw replayError('REPLAY_COMPLETION_INVALID'); }
    if (completed) throw replayError('REPLAY_COMPLETION_INVALID');
    if (event.type === 'response.output_text.delta') {
      if (typeof event.delta !== 'string') throw replayError('REPLAY_COMPLETION_INVALID');
      text += event.delta;
    } else if (event.type === 'response.completed') {
      completed = event.response;
      if (!completed || completed.status !== 'completed') throw replayError('REPLAY_COMPLETION_INVALID');
    } else throw replayError('REPLAY_COMPLETION_INVALID');
    seen = true;
  }
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 262144) throw replayError('REPLAY_COMPLETION_TOO_LARGE');
      pending += decoder.decode(chunk, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      let end;
      while ((end = pending.indexOf('\n\n')) >= 0) { frame(pending.slice(0, end)); pending = pending.slice(end + 2); }
    }
    pending += decoder.decode();
    if (pending.trim()) throw replayError('REPLAY_COMPLETION_INVALID');
  } catch (error) {
    if (error.code) throw error;
    throw replayError('REPLAY_COMPLETION_INVALID');
  }
  const output = completed?.output;
  const messages = Array.isArray(output) ? output.filter((x) => x?.type === 'message') : [];
  if (messages.some((x) => !Array.isArray(x.content) || x.content.some((c) => c?.type !== 'output_text' || typeof c.text !== 'string'))) throw replayError('REPLAY_COMPLETION_INVALID');
  const finalText = messages.flatMap((x) => x.content).map((x) => x.text).join('');
  if (!seen || !completed || !text.trim() || finalText !== text) throw replayError('REPLAY_COMPLETION_INVALID');
  const tools = completed.protocolEvidence?.tools;
  if (!Array.isArray(tools) || !tools.some((t) => t.name === 'skill_read' && t.skillName === 'spec-writer' && t.status === 'completed')) throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
  return { text, tools };
}

export function createReplayProvider({ tapeDir = defaultTapeDir, fetchImpl = globalThis.fetch } = {}) {
  const tap = createReplayTap({ tapeDir });
  let started = null;
  let closed = false;
  return {
    agentId: 'doc-architect',
    requiredSkills: ['spec-writer'],
    scenario: { prompt: DEMO_PROMPT, revision: DEMO_REVISION, attachments: structuredClone(DEMO_ATTACHMENTS) },
    async generate({ prompt, step, revision = '', attachments = [], signal }) {
      if (closed) throw replayError('REPLAY_PROVIDER_CLOSED');
      const body = await buildReplayRequest({ prompt, step, revision, attachments });
      started ||= tap.listen();
      const port = await started;
      const response = await fetchImpl(`http://127.0.0.1:${port}/v1/responses`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      });
      const result = await consumeResponsesSse(response);
      const skillSha256 = createHash('sha256').update(body.instructions).digest('hex');
      if (!result.tools.every((t) => t.name === 'skill_read' && t.skillName === 'spec-writer' && t.sha256 === skillSha256)) throw replayError('REPLAY_REQUIRED_SKILL_MISSING');
      return {
        ...result,
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', source: 'handwritten-protocol-fixture' },
      };
    },
    async close() {
      closed = true;
      if (started) { await started; await tap.close(); }
    },
  };
}
