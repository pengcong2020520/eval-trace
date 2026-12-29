import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertTrustedCatalogue, loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createObservability } from '../observability/bridge.mjs';
import { redact } from '../observability/redaction.mjs';
import { normalizeAttachments } from './text-attachments.mjs';

const MAX_BYTES = 1024 * 1024;
export const MAX_EXTERNAL_AGENT_TIMEOUT_MS = 1_500_000;
const DEFAULT_EXTERNAL_AGENT_TIMEOUT_MS = 180_000;
export const MAX_EXTERNAL_SPANS = 20;
const MAX_ROLE_STEPS = 20;
const MAX_AGGREGATED_ROLE_STEPS = 40;
const MAX_ROLE_OUTPUT_BYTES = 32 * 1024;
const MAX_ARTIFACTS = 8;
const MAX_ARTIFACT_PREVIEW_BYTES = 16 * 1024;
const MAX_TOOL_CALLS = 16;
const MAX_SKILLS = 16;
const MAX_LABEL = 80;
const MAX_ERROR_CHARS = 500;
const MAX_ELAPSED_MS = 24 * 60 * 60 * 1000;
const SPAN_KINDS = new Set(['agent', 'tool', 'generation', 'span', 'chain']);
const OK_STATUS = new Set(['ok', 'completed', 'success', 'succeeded', 'passed']);
const ERROR_STATUS = new Set(['error', 'failed', 'failure', 'cancelled', 'canceled']);
const PARENT_SECRETS = new Set(['APP_DATA_DIR', 'APP_ADMIN_PASSWORD', 'AGENT_GATEWAY_KEY', 'EVAL_JUDGE_API_KEY',
  'OTEL_INGEST_TOKEN', 'LANGFUSE_OTEL_BASIC_AUTH', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const error = (code) => Object.assign(new Error(code), { code });

export function resolveExternalAgentTimeoutMs(value = process.env.EXTERNAL_AGENT_TIMEOUT_MS) {
  if (value === undefined) return DEFAULT_EXTERNAL_AGENT_TIMEOUT_MS;
  if (typeof value === 'string') {
    if (!/^[1-9]\d*$/.test(value.trim())) throw new TypeError('Invalid external agent timeout');
    value = Number(value.trim());
  }
  if (!Number.isSafeInteger(value) || value < 1000 || value > MAX_EXTERNAL_AGENT_TIMEOUT_MS) {
    throw new TypeError('Invalid external agent timeout');
  }
  return value;
}

function boundedUtf8(text, maxBytes) {
  if (typeof text !== 'string') return { text: '', truncated: false };
  if (Buffer.byteLength(text) <= maxBytes) return { text, truncated: false };
  return { text: Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, ''), truncated: true };
}

function safeLabel(value, max = MAX_LABEL) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function optionalNumber(value, { integer = false, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return null;
  if (integer && !Number.isSafeInteger(value)) return null;
  return value;
}

function redactLabel(value, redactor, max = MAX_LABEL) {
  const label = safeLabel(value, max);
  return label ? safeLabel(redactor.text(label), max) : null;
}

function spanKind(value, role) {
  const label = safeLabel(value, 32);
  if (label && SPAN_KINDS.has(label)) return label;
  return role ? 'agent' : 'span';
}

function spanStatus(value, hasError) {
  if (hasError) return 'ERROR';
  if (value == null || value === '') return 'OK';
  const label = safeLabel(value, 32);
  if (!label) return 'OK';
  const token = label.toLowerCase();
  if (ERROR_STATUS.has(token)) return 'ERROR';
  if (OK_STATUS.has(token)) return 'OK';
  return 'OK';
}

function sanitizeSkills(value, redactor) {
  if (value == null) return [];
  if (!Array.isArray(value)) return [];
  const skills = [];
  for (const item of value) {
    if (skills.length >= MAX_SKILLS) break;
    const skill = redactLabel(item, redactor, MAX_LABEL);
    if (skill) skills.push(skill);
  }
  return skills;
}

function sanitizeToolCalls(value, redactor) {
  if (value == null) return [];
  if (!Array.isArray(value)) return [];
  const calls = [];
  for (const item of value) {
    if (calls.length >= MAX_TOOL_CALLS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const tool = redactLabel(item.tool || item.name, redactor, 64);
    if (!tool) continue;
    const call = { tool };
    const target = redactLabel(item.target ?? item.path, redactor, 240);
    const status = redactLabel(item.status, redactor, 32);
    if (target) call.target = target;
    if (status) call.status = status;
    calls.push(call);
  }
  return calls;
}

function sanitizeArtifactPath(value, redactor) {
  const cleaned = redactLabel(value, redactor, 240);
  if (!cleaned || cleaned.includes('\\') || cleaned.startsWith('/')) return null;
  const parts = cleaned.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return cleaned;
}

function sanitizeArtifacts(value, redactor) {
  if (!Array.isArray(value)) return [];
  const artifacts = [];
  for (const item of value) {
    if (artifacts.length >= MAX_ARTIFACTS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const artifactPath = sanitizeArtifactPath(item.path, redactor);
    if (!artifactPath) continue;
    const artifact = { path: artifactPath };
    if (typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)) artifact.sha256 = item.sha256;
    if (typeof item.preview === 'string') {
      const preview = boundedUtf8(redactor.text(item.preview), MAX_ARTIFACT_PREVIEW_BYTES);
      artifact.preview = preview.text;
      artifact.truncated = preview.truncated || item.truncated === true;
    } else if (item.truncated === true) artifact.truncated = true;
    artifacts.push(artifact);
  }
  return artifacts;
}

function sanitizeRoleStep(raw, redactor = redact) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const role = redactLabel(raw.role, redactor, 64);
  const stage = redactLabel(raw.stage, redactor, 64);
  const status = redactLabel(raw.status, redactor, 32);
  const elapsedMs = optionalNumber(raw.elapsedMs ?? raw.durationMs, { max: MAX_ELAPSED_MS });
  const inputTokens = optionalNumber(raw.inputTokens, { integer: true });
  const outputTokens = optionalNumber(raw.outputTokens, { integer: true });
  const estimatedCost = optionalNumber(raw.estimatedCost);
  const currency = raw.currency === 'CNY' || raw.currency === 'USD' ? raw.currency : null;
  const skillsUsed = sanitizeSkills(raw.skillsUsed, redactor);
  const toolCalls = sanitizeToolCalls(raw.toolCalls, redactor);
  const bloatCount = optionalNumber(raw.bloatCount, { integer: true, max: 1_000_000 });
  const output = typeof raw.output === 'string' ? boundedUtf8(redactor.text(raw.output), MAX_ROLE_OUTPUT_BYTES) : null;
  const artifacts = sanitizeArtifacts(raw.artifacts, redactor);
  const errorText = typeof raw.error === 'string' ? boundedUtf8(redactor.text(raw.error), MAX_ERROR_CHARS).text : '';
  const truncated = raw.truncated === true || Boolean(output?.truncated) || artifacts.some((item) => item.truncated);
  const step = {};
  if (role) step.role = role;
  if (stage) step.stage = stage;
  if (status) step.status = status;
  if (elapsedMs != null) step.elapsedMs = elapsedMs;
  if (inputTokens != null) step.inputTokens = inputTokens;
  if (outputTokens != null) step.outputTokens = outputTokens;
  if (estimatedCost != null) step.estimatedCost = estimatedCost;
  if (currency) step.currency = currency;
  if (skillsUsed.length) step.skillsUsed = skillsUsed;
  if (toolCalls.length) step.toolCalls = toolCalls;
  if (bloatCount != null) step.bloatCount = bloatCount;
  if (output) step.output = output.text;
  if (artifacts.length) step.artifacts = artifacts;
  if (errorText) step.error = errorText;
  if (!Object.keys(step).length) return null;
  step.truncated = truncated;
  return step;
}

function sanitizeExternalSpan(raw, redactor) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const role = redactLabel(raw.role, redactor, 64);
  const stage = redactLabel(raw.stage, redactor, 64);
  const name = redactLabel(raw.name, redactor, MAX_LABEL) || role || stage;
  if (!name) return null;
  const elapsedMs = optionalNumber(raw.elapsedMs ?? raw.durationMs, { max: MAX_ELAPSED_MS });
  const reportedElapsed = raw.elapsedMs != null || raw.durationMs != null;
  if (reportedElapsed && elapsedMs == null) return null;
  const errorText = typeof raw.error === 'string' ? boundedUtf8(redactor.text(raw.error), MAX_ERROR_CHARS).text : '';
  return {
    name,
    kind: spanKind(raw.kind, role),
    status: spanStatus(raw.status, Boolean(errorText)),
    elapsedMs,
    role,
    stage,
    skillsUsed: sanitizeSkills(raw.skillsUsed, redactor),
    toolCalls: sanitizeToolCalls(raw.toolCalls, redactor),
    inputTokens: optionalNumber(raw.inputTokens, { integer: true }),
    outputTokens: optionalNumber(raw.outputTokens, { integer: true }),
    estimatedCost: optionalNumber(raw.estimatedCost),
    currency: raw.currency === 'CNY' || raw.currency === 'USD' ? raw.currency : null,
    bloatCount: optionalNumber(raw.bloatCount, { integer: true, max: 1_000_000 }),
    error: errorText,
  };
}

function placeSpanTimes(spans, callStartMs, callEndMs) {
  const start = Number.isFinite(callStartMs) ? callStartMs : 0;
  const end = Number.isFinite(callEndMs) ? Math.max(start, callEndMs) : start;
  const windowMs = end - start;
  const reported = spans.map((span) => span.elapsedMs ?? 0);
  const sum = reported.reduce((total, value) => total + value, 0);
  const scale = sum > windowMs && sum > 0 ? windowMs / sum : 1;
  let cursor = start;
  return spans.map((span, index) => {
    const remaining = Math.max(0, end - cursor);
    let duration = sum === 0 ? 0 : reported[index] * scale;
    duration = index === spans.length - 1 && scale < 1 ? remaining : Math.min(remaining, Math.round(duration));
    const startMs = cursor;
    const endMs = Math.min(end, startMs + duration);
    cursor = endMs;
    return { startMs, endMs };
  });
}

function recordExternalSpans(observation, spans, callStartMs, callEndMs, redactor) {
  if (!observation || typeof observation.child !== 'function' || !Array.isArray(spans)) return 0;
  const accepted = [];
  for (const raw of spans) {
    if (accepted.length >= MAX_EXTERNAL_SPANS) break;
    const span = sanitizeExternalSpan(raw, redactor);
    if (span) accepted.push(span);
  }
  const placed = placeSpanTimes(accepted, callStartMs, callEndMs);
  for (let index = 0; index < accepted.length; index++) {
    const span = accepted[index];
    const attributes = { 'langfuse.observation.type': span.kind };
    if (span.role) attributes['external.role'] = span.role;
    if (span.stage) attributes['external.stage'] = span.stage;
    if (span.skillsUsed.length) attributes['external.skills_used'] = span.skillsUsed;
    if (span.toolCalls.length) attributes['external.tool_calls'] = span.toolCalls;
    if (span.elapsedMs != null) attributes['external.elapsed_ms'] = span.elapsedMs;
    if (span.inputTokens != null) attributes['gen_ai.usage.input_tokens'] = span.inputTokens;
    if (span.outputTokens != null) attributes['gen_ai.usage.output_tokens'] = span.outputTokens;
    if (span.estimatedCost != null) attributes['external.estimated_cost'] = span.estimatedCost;
    if (span.currency) attributes['external.currency'] = span.currency;
    if (span.bloatCount != null) attributes['external.bloat_count'] = span.bloatCount;
    if (span.error) attributes['external.error'] = span.error;
    observation.child({
      name: span.name,
      startMs: placed[index].startMs,
      endMs: placed[index].endMs,
      status: span.status,
      ...(span.error ? { statusMessage: span.error } : {}),
      attributes,
    });
  }
  return accepted.length;
}

function sanitizeTelemetry(raw, redactor) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw || null;
  const { spans: _spans, roleStep, roleSteps, ...rest } = raw;
  const clean = redactor.object(rest);
  const step = sanitizeRoleStep(roleStep, redactor);
  const steps = Array.isArray(roleSteps)
    ? roleSteps.map((item) => sanitizeRoleStep(item, redactor)).filter(Boolean).slice(0, MAX_ROLE_STEPS)
    : [];
  if (step) clean.roleStep = step;
  if (steps.length) clean.roleSteps = steps;
  return clean;
}

/** Collect already-returned per-turn role metadata into one bounded trial array. */
export function roleStepsFromTurns(turns, taskId = null, redactor = redact) {
  if (!Array.isArray(turns)) return [];
  const steps = [];
  for (const turn of turns) {
    if (steps.length >= MAX_AGGREGATED_ROLE_STEPS) break;
    if (taskId && turn?.taskId !== taskId) continue;
    const telemetry = turn?.telemetry;
    if (!telemetry || typeof telemetry !== 'object' || Array.isArray(telemetry)) continue;
    const candidates = [];
    if (telemetry.roleStep && typeof telemetry.roleStep === 'object' && !Array.isArray(telemetry.roleStep)) candidates.push(telemetry.roleStep);
    if (Array.isArray(telemetry.roleSteps)) {
      for (const item of telemetry.roleSteps) {
        if (item && typeof item === 'object' && !Array.isArray(item)) candidates.push(item);
      }
    }
    const seen = new Set();
    for (const raw of candidates) {
      if (steps.length >= MAX_AGGREGATED_ROLE_STEPS) break;
      const step = sanitizeRoleStep(raw, redactor);
      if (!step) continue;
      const key = JSON.stringify(step);
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push(step);
    }
  }
  return steps;
}

async function boundedResponse(response) {
  if (!response.ok || !response.body) throw error('EXTERNAL_AGENT_HTTP_FAILED');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw error('EXTERNAL_AGENT_RESPONSE_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw error('EXTERNAL_AGENT_RESPONSE_INVALID'); }
}

async function runCommand(command, payload, { signal }) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-'));
  try {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !PARENT_SECRETS.has(key))),
    });
    const terminate = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    const chunks = [];
    let size = 0, stderrBytes = 0, settled = false;
    const completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) { terminate(); reject(error('EXTERNAL_AGENT_RESPONSE_TOO_LARGE')); }
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderrBytes += chunk.length;
        if (stderrBytes > MAX_BYTES) terminate();
      });
      child.once('close', (code) => {
        settled = true;
        if (code !== 0) return reject(error('EXTERNAL_AGENT_COMMAND_FAILED'));
        const output = Buffer.concat(chunks).toString('utf8');
        if (!output.endsWith('\n') || output.trimEnd().includes('\n')) return reject(error('EXTERNAL_AGENT_RESPONSE_INVALID'));
        try { resolve(JSON.parse(output)); }
        catch { reject(error('EXTERNAL_AGENT_RESPONSE_INVALID')); }
      });
    });
    const onAbort = () => terminate();
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdin.on('error', () => {});
    if (signal.aborted) terminate();
    child.stdin.end(JSON.stringify(payload) + '\n');
    try { return await completion; }
    finally { signal.removeEventListener('abort', onAbort); if (!settled) terminate(); }
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

/** A transport adapter only: the external process owns its own agent loop. */
export function createExternalAdapter({ url = null, command = null, catalogue = null, timeoutMs = undefined, fetchImpl = fetch, observability = null } = {}) {
  if (Boolean(url) === Boolean(command)) throw new TypeError('Set exactly one external agent URL or command');
  timeoutMs = resolveExternalAgentTimeoutMs(timeoutMs);
  if (url) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash || parsed.search ||
        (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) throw new TypeError('External HTTP agents require HTTPS or a loopback URL');
  }
  const trusted = assertTrustedCatalogue(catalogue || loadVersionedCatalogue());
  const variants = [trusted.stable, ...Object.keys(trusted.variants).filter((id) => id !== trusted.stable)];
  observability ||= createObservability();
  return {
    mode: 'external', evidenceMode: 'external-agent', sandbox: 'directory-isolated-external', catalogue: trusted, supportsHistory:true,
    agentId: trusted.agentId, availableVariants: variants, requiredSkills: trusted.variants[trusted.stable].requiredSkills,
    descriptorHashFor: (variant) => trusted.variants[variant]?.hash || null, observability,
    async generate(input) {
      const descriptor = trusted.variants[input.variant || trusted.stable];
      if (!descriptor || (input.expectedDescriptorHash && input.expectedDescriptorHash !== descriptor.hash)) throw error('INVALID_VARIANT');
      const attachments = normalizeAttachments(input.attachments || []);
      const payload = {
        prompt: input.prompt, step: input.step, stepConfig: input.stepConfig, revision: input.revision || '',
        ...(input.history?.length?{history:input.history}:{}),
        attachments: attachments.map(({ path, content, sha256 }) => ({ path, content, sha256 })),
        agent: { id: descriptor.id, version: descriptor.version, variant: descriptor.variant, hash: descriptor.hash,
          instructions: descriptor.instructions, skills: descriptor.skills.map(({ id, text, sha256, required }) => ({ id, text, sha256, required })),
          workflow: descriptor.workflow },
        ownerId: input.ownerId, threadId: input.threadId, taskId: input.taskId,
      };
      if (Buffer.byteLength(JSON.stringify(payload)) > MAX_BYTES) throw error('EXTERNAL_AGENT_PAYLOAD_TOO_LARGE');
      const before = attachments.map(({ content }) => sha256(content));
      const startMs = Date.now();
      const controller = new AbortController();
      const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        const result = url
          ? await boundedResponse(await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...input.observationContext?.headers() },
              body: JSON.stringify(payload), signal, redirect: 'error' }))
          : await runCommand(command, payload, { signal });
        if (signal.aborted) throw error('EXTERNAL_AGENT_TIMEOUT');
        if (attachments.some(({ content }, index) => sha256(content) !== before[index])) throw error('ATTACHMENT_CHANGED');
        if (!result || typeof result.text !== 'string' || !result.text.trim() || Buffer.byteLength(result.text) > 256 * 1024 ||
            (result.tools !== undefined && !Array.isArray(result.tools)) || (result.usage !== undefined && (!result.usage || typeof result.usage !== 'object')))
          throw error('EXTERNAL_AGENT_RESPONSE_INVALID');
        const usage = result.usage ? { ...result.usage, source: result.usage.source === 'replay-fixture' ? 'replay-fixture' : 'external-agent' } : null;
        const endMs = Date.now();
        input.observationContext?.child({ name: 'invoke-external-agent', startMs, endMs, status: 'OK', attributes: {
          'external.transport': url ? 'webhook' : 'cli', 'external.agent.hash': descriptor.hash, 'external.input.sha256': sha256(JSON.stringify(payload)),
          'external.output.sha256': sha256(result.text),
        } });
        recordExternalSpans(input.observationContext, result.telemetry?.spans, startMs, endMs, observability.redactor);
        const telemetry = result.telemetry && typeof result.telemetry === 'object'
          ? sanitizeTelemetry(result.telemetry, observability.redactor)
          : (result.telemetry || null);
        return { text: result.text, tools: result.tools || [], usage, telemetry,
          variant: descriptor.variant, agentHash: descriptor.hash };
      } catch (rawCause) {
        const cause = signal.aborted ? error(input.signal?.aborted ? 'EXTERNAL_AGENT_CANCELLED' : 'EXTERNAL_AGENT_TIMEOUT') : rawCause;
        input.observationContext?.child({ name: 'invoke-external-agent', startMs, endMs: Date.now(), status: 'ERROR', statusMessage: String(cause.code || 'EXTERNAL_AGENT_FAILED'), attributes: { 'external.transport': url ? 'webhook' : 'cli' } });
        throw cause;
      } finally { clearTimeout(timer); }
    },
    async close() { await observability.close(); },
  };
}
