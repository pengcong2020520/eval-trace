import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';

const BAGGAGE = new Set(['langfuse.user.id', 'langfuse.session.id', 'langfuse.environment', 'langfuse.version', 'langfuse.trace.metadata.step_id', 'langfuse.trace.metadata.revise_count']);
const digest = (value) => createHash('sha256').update(value).digest();
function fail(code, status = 400) { throw Object.assign(new Error(code), { code, status }); }
function integer(value, min, max, code = 'GO_CONFIGURATION_INVALID') { if (!Number.isSafeInteger(value) || value < min || value > max) fail(code); return value; }
function strongKey(value) { if (typeof value !== 'string' || value.length < 32 || value.length > 512 || /[^\x21-\x7e]/.test(value)) fail('GO_STRONG_KEYS_REQUIRED'); return value; }
function approvedUpstream(value, allowLoopbackForTests) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) fail('GO_UPSTREAM_NOT_ALLOWED');
  const production = url.protocol === 'https:' && url.hostname === 'opencode.ai' && !url.port && url.pathname.replace(/\/$/, '') === '/inference/go/openai/v1';
  const fixture = allowLoopbackForTests && url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname.replace(/\/$/, '') === '/v1';
  if (!production && !fixture) fail('GO_UPSTREAM_NOT_ALLOWED');
  return url.href.replace(/\/$/, '');
}
function safeHeaders(request, secrets) {
  const session = request.headers['x-opencode-session'];
  if (typeof session !== 'string' || !/^[a-f0-9]{64}$/.test(session)) fail('GO_SESSION_REQUIRED');
  const result = { 'x-opencode-session': session, 'user-agent': 'eval-trace/0.2.0' };
  const parent = request.headers.traceparent;
  if (parent !== undefined) {
    if (typeof parent !== 'string' || !/^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/.test(parent) || parent.slice(3, 35) === '0'.repeat(32) || parent.slice(36, 52) === '0'.repeat(16)) fail('GO_TRACE_HEADER_INVALID');
    result.traceparent = parent;
  }
  const baggage = request.headers.baggage;
  if (baggage !== undefined) {
    if (typeof baggage !== 'string' || Buffer.byteLength(baggage) > 4096) fail('GO_BAGGAGE_INVALID');
    const kept = [], seen = new Set();
    for (const entry of baggage.split(',')) {
      const pair = entry.split(';', 1)[0].trim(), separator = pair.indexOf('=');
      if (separator < 1) fail('GO_BAGGAGE_INVALID');
      let key, value;
      try { key = decodeURIComponent(pair.slice(0, separator)); value = decodeURIComponent(pair.slice(separator + 1)); } catch { fail('GO_BAGGAGE_INVALID'); }
      if (!BAGGAGE.has(key)) continue;
      if (seen.has(key) || value.length > 256 || /[\x00-\x1f\x7f]/.test(value) || secrets.some((secret) => value.includes(secret))) fail('GO_BAGGAGE_INVALID');
      seen.add(key); kept.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    }
    if (kept.length) result.baggage = kept.join(',');
  }
  return result;
}
function readBody(request, maxBytes, signal) {
  return new Promise((resolve, reject) => {
    const chunks = []; let bytes = 0;
    const cleanup = () => { request.off('data', data); request.off('end', end); request.off('error', error); request.off('aborted', aborted); signal.removeEventListener('abort', aborted); };
    const error = () => { cleanup(); reject(Object.assign(new Error('GO_REQUEST_INTERRUPTED'), { code: 'GO_REQUEST_INTERRUPTED', status: 400 })); };
    const aborted = () => { cleanup(); request.pause(); reject(Object.assign(new Error('GO_REQUEST_TIMEOUT'), { code: 'GO_REQUEST_TIMEOUT', status: 408 })); };
    const data = (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) { cleanup(); request.pause(); reject(Object.assign(new Error('GO_BODY_TOO_LARGE'), { code: 'GO_BODY_TOO_LARGE', status: 413 })); return; }
      chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks)); };
    request.on('data', data); request.once('end', end); request.once('error', error); request.once('aborted', aborted); signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}
function json(response, status, code, extra = {}) {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
  response.end(JSON.stringify({ error: code, ...extra }));
}
export function sanitizeGoModel(entry, model, secrets = []) {
  if (!entry || entry.id !== model || entry.object !== 'model') fail('GO_CATALOG_INVALID', 502);
  const result = { id: model, object: 'model' };
  const safeString = (value) => typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value) && !secrets.some((secret) => value.includes(secret));
  for (const key of ['canonical_id', 'name', 'type', 'family', 'knowledge', 'release_date', 'last_updated']) if (entry[key] !== undefined) { if (!safeString(entry[key])) fail('GO_CATALOG_INVALID', 502); result[key] = entry[key]; }
  if (!result.canonical_id || !result.release_date || !result.last_updated) fail('GO_CATALOG_ATTESTATION_MISSING', 502);
  if (entry.modalities) {
    result.modalities = {};
    for (const key of ['input', 'output']) { const values = entry.modalities[key]; if (!Array.isArray(values) || values.length > 16 || values.some((value) => !safeString(value) || !/^[a-zA-Z0-9.+/-]+$/.test(value))) fail('GO_CATALOG_INVALID', 502); result.modalities[key] = values; }
  }
  if (entry.limit) { result.limit = {}; for (const key of ['context', 'output']) if (entry.limit[key] !== undefined) result.limit[key] = integer(entry.limit[key], 1, 100000000, 'GO_CATALOG_INVALID'); }
  if (entry.capabilities) {
    result.capabilities = {};
    for (const key of ['structured_output', 'temperature', 'top_p', 'top_k', 'system_updates', 'effort_updates']) if (typeof entry.capabilities[key] === 'boolean') result.capabilities[key] = entry.capabilities[key];
    for (const key of ['tools', 'reasoning']) if (entry.capabilities[key]) {
      const capability = entry.capabilities[key]; result.capabilities[key] = {};
      if (typeof capability.supported === 'boolean') result.capabilities[key].supported = capability.supported;
      if (capability.effort !== undefined) { if (!Array.isArray(capability.effort) || capability.effort.length > 8 || capability.effort.some((value) => !safeString(value))) fail('GO_CATALOG_INVALID', 502); result.capabilities[key].effort = capability.effort; }
    }
  }
  if (entry.cost) {
    const keys = new Set(['text', 'input', 'output', 'price', 'cache', 'read', 'write', 'multipliers', 'when', 'factor', 'utc_days', 'utc_hours', 'in', 'any', 'all', 'gte', 'gt', 'lte', 'lt', 'eq']); let nodes = 0;
    const clean = (value, depth = 0) => {
      if (++nodes > 1000 || depth > 12) fail('GO_CATALOG_INVALID', 502);
      if (typeof value === 'number') { if (!Number.isFinite(value) || value < 0 || value > 1e9) fail('GO_CATALOG_INVALID', 502); return value; }
      if (typeof value === 'string') { if (!safeString(value) || !/^[a-zA-Z0-9_:.-]{1,80}$/.test(value)) fail('GO_CATALOG_INVALID', 502); return value; }
      if (Array.isArray(value)) { if (value.length > 64) fail('GO_CATALOG_INVALID', 502); return value.map((item) => clean(item, depth + 1)); }
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => keys.has(key)).map(([key, child]) => [key, clean(child, depth + 1)]));
      fail('GO_CATALOG_INVALID', 502);
    };
    result.cost = clean(entry.cost);
  }
  // Volatile created, API/provider config and Go account/plan quotas do not attest a model version.
  return result;
}
async function readCatalog(response, maxBytes, signal) {
  const chunks = []; let bytes = 0;
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || !response.body) fail('GO_UPSTREAM_PROTOCOL_INVALID', 502);
  for await (const chunk of response.body) { if (signal.aborted) fail('GO_UPSTREAM_TIMEOUT', 504); bytes += chunk.length; if (bytes > maxBytes) fail('GO_CATALOG_TOO_LARGE', 502); chunks.push(chunk); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('GO_CATALOG_INVALID', 502); }
}

/** Transparent, bounded Go egress. The official native SDK remains the Agent. */
export function createGoProxy({ apiKey, parentKey, model = 'deepseek-v4.1-flash', upstreamBaseUrl = 'https://opencode.ai/inference/go/openai/v1', fetchImpl = globalThis.fetch, onTiming, maxRequestBytes = 1048576, maxResponseBytes = 8388608, maxConcurrent = 8, timeoutMs = 60000, bodyTimeoutMs = 5000, defaultOutputTokens = 8192, maxOutputTokens = 16384, allowLoopbackForTests = false } = {}) {
  strongKey(apiKey); strongKey(parentKey);
  if (apiKey === parentKey) fail('GO_KEYS_MUST_DIFFER');
  if (typeof model !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,128}$/.test(model) || model === apiKey || model === parentKey) fail('GO_MODEL_INVALID');
  const upstream = approvedUpstream(upstreamBaseUrl, allowLoopbackForTests), parentDigest = digest(parentKey);
  integer(maxRequestBytes, 128, 33554432); integer(maxResponseBytes, 128, 16777216); integer(maxConcurrent, 1, 32); integer(timeoutMs, 20, 180000); integer(bodyTimeoutMs, 20, 15000);
  integer(maxOutputTokens, 1, 16384); integer(defaultOutputTokens, 1, maxOutputTokens);
  const controllers = new Set(), sockets = new Set(); let baseUrl = null, closing = false, requests = 0;
  const server = http.createServer(async (request, response) => {
    // Always finish rejected requests without leaving an unread upload on keep-alive.
    response.once('finish', () => { if (!request.complete) request.destroy(); });
    if (request.method === 'GET' && request.url === '/health') { response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end('{"status":"ok"}'); return; }
    const route = request.url;
    const catalog = request.method === 'GET' && route === '/v1/models';
    if (!catalog && (request.method !== 'POST' || !['/v1/responses', '/v1/chat/completions'].includes(route))) { json(response, 404, 'GO_ROUTE_DENIED'); return; }
    if (closing) { json(response, 503, 'GO_SHUTTING_DOWN'); return; }
    const authorization = request.headers.authorization;
    if (typeof authorization !== 'string' || authorization.length > 520 || !authorization.startsWith('Bearer ') || !timingSafeEqual(parentDigest, digest(authorization.slice(7)))) { json(response, 401, 'GO_AUTH_REQUIRED'); return; }
    if (controllers.size >= maxConcurrent) { json(response, 503, 'GO_BUSY'); return; }
    const controller = new AbortController(); controllers.add(controller); requests++;
    const timeout = setTimeout(() => controller.abort(), timeoutMs); timeout.unref();
    const disconnect = () => { if (!response.writableEnded) controller.abort(); };
    response.once('close', disconnect);
    // A worker handles one decision at a time. Never record URLs, headers or content.
    let outbound, sent, received;
    const began = performance.now();
    try {
      if (catalog) {
        if (request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0) fail('GO_GET_BODY_DENIED');
        const tracing = safeHeaders(request, [apiKey, parentKey]);
        const catalogUrl = upstream.startsWith('https://opencode.ai/') ? 'https://opencode.ai/inference/go/v1/models' : `${upstream}/models`;
        outbound = await fetchImpl(catalogUrl, { headers: { accept: 'application/json', ...tracing }, signal: controller.signal, redirect: 'manual' });
        if (!outbound.ok) { await outbound.body?.cancel().catch(() => {}); json(response, outbound.status >= 400 && outbound.status <= 599 ? outbound.status : 502, 'GO_UPSTREAM_REJECTED', { upstreamStatus: outbound.status }); return; }
        const body = await readCatalog(outbound, Math.min(maxResponseBytes, 1048576), controller.signal);
        if (!Array.isArray(body.data)) fail('GO_CATALOG_INVALID', 502);
        const matches = body.data.filter((entry) => entry.id === model);
        if (matches.length !== 1) fail('GO_MODEL_NOT_AVAILABLE', 503);
        const selected = sanitizeGoModel(matches[0], model, [apiKey, parentKey]);
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify({ object: 'list', data: [selected] })); return;
      }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '') || (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')) fail('GO_JSON_REQUIRED', 415);
      const length = request.headers['content-length'];
      if (length && Number(length) > maxRequestBytes) fail('GO_BODY_TOO_LARGE', 413);
      const tracing = safeHeaders(request, [apiKey, parentKey]);
      const bodySignal = AbortSignal.any([controller.signal, AbortSignal.timeout(bodyTimeoutMs)]);
      let input;
      try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBody(request, maxRequestBytes, bodySignal))); } catch (error) { if (error.code?.startsWith?.('GO_')) throw error; fail('GO_JSON_INVALID'); }
      if (!input || Array.isArray(input) || typeof input !== 'object') fail('GO_JSON_INVALID');
      if (input.model !== model) fail('GO_MODEL_DENIED');
      if (input.stream !== undefined && typeof input.stream !== 'boolean') fail('GO_STREAM_INVALID');
      const responses = route === '/v1/responses';
      const fields = ['max_output_tokens', 'max_tokens', 'max_completion_tokens'];
      for (const field of fields) if (input[field] !== undefined) integer(input[field], 1, maxOutputTokens, 'GO_OUTPUT_LIMIT_DENIED');
      if ((responses && (input.max_tokens !== undefined || input.max_completion_tokens !== undefined)) || (!responses && input.max_output_tokens !== undefined) || (!responses && input.max_tokens !== undefined && input.max_completion_tokens !== undefined)) fail('GO_OUTPUT_LIMIT_AMBIGUOUS');
      if (responses && input.max_output_tokens === undefined) input.max_output_tokens = defaultOutputTokens;
      if (!responses && input.max_tokens === undefined && input.max_completion_tokens === undefined) input.max_tokens = defaultOutputTokens;
      const serialized = JSON.stringify(input);
      if (Buffer.byteLength(serialized) > maxRequestBytes) fail('GO_BODY_TOO_LARGE', 413);
      sent = performance.now();
      outbound = await fetchImpl(upstream + route.slice(3), { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: input.stream ? 'text/event-stream' : 'application/json', 'accept-encoding': 'identity', ...tracing }, body: serialized, signal: controller.signal, redirect: 'manual' });
      received = performance.now();
      if (!outbound.ok) {
        await outbound.body?.cancel().catch(() => {});
        const status = outbound.status >= 400 && outbound.status <= 599 ? outbound.status : 502;
        json(response, status, outbound.status === 429 ? 'GO_UPSTREAM_THROTTLED' : 'GO_UPSTREAM_REJECTED', { upstreamStatus: outbound.status }); return;
      }
      const type = outbound.headers.get('content-type') || '';
      if (!/^(application\/json|text\/event-stream)(?:\s*;|$)/i.test(type) || !outbound.body) fail('GO_UPSTREAM_PROTOCOL_INVALID', 502);
      if ((input.stream === true && !/^text\/event-stream(?:\s*;|$)/i.test(type)) || (input.stream !== true && !/^application\/json(?:\s*;|$)/i.test(type))) fail('GO_UPSTREAM_PROTOCOL_INVALID', 502);
      const declared = Number(outbound.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxResponseBytes) fail('GO_RESPONSE_TOO_LARGE', 502);
      let transferred = 0;
      for await (const chunk of outbound.body) {
        if (controller.signal.aborted) fail('GO_UPSTREAM_TIMEOUT', 504);
        transferred += chunk.length;
        if (transferred > maxResponseBytes) fail('GO_RESPONSE_TOO_LARGE', 502);
        if (!response.headersSent) response.writeHead(outbound.status, { 'content-type': type, 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        if (!response.write(chunk)) await once(response, 'drain', { signal: controller.signal });
      }
      if (!response.headersSent) fail('GO_UPSTREAM_EMPTY', 502);
      response.end();
    } catch (error) {
      const interrupted = controller.signal.aborted;
      controller.abort();
      const known = typeof error.code === 'string' && /^GO_[A-Z0-9_]{1,76}$/.test(error.code);
      const code = known ? error.code : interrupted ? 'GO_UPSTREAM_TIMEOUT' : 'GO_UPSTREAM_FAILED';
      if (response.headersSent) response.destroy(); else json(response, known ? error.status || 502 : code === 'GO_UPSTREAM_TIMEOUT' ? 504 : 502, code);
    } finally {
      if (sent !== undefined && onTiming) {
        const end = performance.now();
        onTiming({ offsetMs: began, setupMs: Math.round(sent - began),
          headersMs: received === undefined ? null : Math.round(received - sent),
          bodyMs: received === undefined ? null : Math.round(end - received),
          totalMs: Math.round(end - began), status: outbound?.status ?? null, complete: response.writableEnded });
      }
      clearTimeout(timeout); response.off('close', disconnect); controllers.delete(controller);
      if (outbound?.body && !outbound.body.locked) await outbound.body.cancel().catch(() => {});
    }
  });
  server.headersTimeout = 5000; server.requestTimeout = bodyTimeoutMs + 1000; server.keepAliveTimeout = 1000; server.maxHeadersCount = 40;
  server.maxConnections = Math.max(8, maxConcurrent * 4);
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('clientError', (_error, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
  return {
    get baseUrl() { return baseUrl; },
    stats() { return { active: controllers.size, requests, closing }; },
    async listen(port = 0, host = '127.0.0.1') {
      integer(port, 0, 65535); if (closing || baseUrl) fail('GO_LISTEN_STATE_INVALID');
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
      baseUrl = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}`;
      return baseUrl;
    },
    async close() {
      if (closing) return;
      closing = true; for (const controller of controllers) controller.abort();
      const stopped = new Promise((resolve) => server.close(resolve));
      for (const socket of sockets) socket.destroy(); await stopped;
    },
  };
}

function nonnegative(value, integer = false) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && (!integer || Number.isSafeInteger(value)); }
export function sanitizeGoReceipt(body, { model, secrets = [] } = {}) {
  if (body?.status !== 'completed' || body.model !== model || typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(body.id) || secrets.some((secret) => body.id.includes(secret))) fail('GO_LIVE_COMPLETION_INVALID');
  const usage = body.usage;
  if (!usage || !nonnegative(usage.input_tokens, true) || !nonnegative(usage.output_tokens, true) || !nonnegative(usage.total_tokens, true) || usage.total_tokens !== usage.input_tokens + usage.output_tokens) fail('GO_LIVE_USAGE_INVALID');
  if (usage.opencode?.billing_source !== 'go' || !nonnegative(usage.cost) || !nonnegative(usage.opencode.list_cost) || !nonnegative(usage.opencode.allowance)) fail('GO_LIVE_BILLING_INVALID');
  return { status: 'passed', apiId: body.id, model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens, billingSource: 'go', cashCostUsd: usage.cost, listCostUsd: usage.opencode.list_cost, reportedAllowance: usage.opencode.allowance, allowanceUnit: 'provider-defined', subscriptionAllocationUsd: null, providerRevision: null };
}
