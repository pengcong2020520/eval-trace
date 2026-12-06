import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertTrustedCatalogue, loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { createObservability } from '../observability/bridge.mjs';
import { normalizeAttachments } from './text-attachments.mjs';

const MAX_BYTES = 1024 * 1024;
const PARENT_SECRETS = new Set(['APP_DATA_DIR', 'APP_ADMIN_PASSWORD', 'AGENT_GATEWAY_KEY', 'EVAL_JUDGE_API_KEY',
  'OTEL_INGEST_TOKEN', 'LANGFUSE_OTEL_BASIC_AUTH', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const error = (code) => Object.assign(new Error(code), { code });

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
export function createExternalAdapter({ url = null, command = null, catalogue = null, timeoutMs = 180000, fetchImpl = fetch, observability = null } = {}) {
  if (Boolean(url) === Boolean(command)) throw new TypeError('Set exactly one external agent URL or command');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) throw new TypeError('Invalid external agent timeout');
  if (url) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash || parsed.search ||
        (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) throw new TypeError('External HTTP agents require HTTPS or a loopback URL');
  }
  const trusted = assertTrustedCatalogue(catalogue || loadVersionedCatalogue());
  const variants = [trusted.stable, ...Object.keys(trusted.variants).filter((id) => id !== trusted.stable)];
  observability ||= createObservability();
  return {
    mode: 'external', evidenceMode: 'external-agent', sandbox: 'directory-isolated-external', catalogue: trusted,
    agentId: trusted.agentId, availableVariants: variants, requiredSkills: trusted.variants[trusted.stable].requiredSkills,
    descriptorHashFor: (variant) => trusted.variants[variant]?.hash || null, observability,
    async generate(input) {
      const descriptor = trusted.variants[input.variant || trusted.stable];
      if (!descriptor || (input.expectedDescriptorHash && input.expectedDescriptorHash !== descriptor.hash)) throw error('INVALID_VARIANT');
      const attachments = normalizeAttachments(input.attachments || []);
      const payload = {
        prompt: input.prompt, step: input.step, stepConfig: input.stepConfig, revision: input.revision || '',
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
        const usage = result.usage ? { ...result.usage, source: 'external-agent' } : null;
        input.observationContext?.child({ name: 'invoke-external-agent', startMs, endMs: Date.now(), status: 'OK', attributes: {
          'external.transport': url ? 'webhook' : 'cli', 'external.agent.hash': descriptor.hash, 'external.input.sha256': sha256(JSON.stringify(payload)),
          'external.output.sha256': sha256(result.text),
        } });
        return { text: result.text, tools: result.tools || [], usage, telemetry: result.telemetry || null,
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
