import http from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import { createRedactor } from '../observability/redaction.mjs';

function safeEqual(a, b) { const left = Buffer.from(a || ''), right = Buffer.from(b || ''); return left.length === right.length && timingSafeEqual(left, right); }
function responseError(res, status, code) { if (res.headersSent) return res.destroy(); res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code, message: code } })); }
const inputKinds = new Set(['function_call', 'function_call_output', 'reasoning', 'image', 'computer_call', 'computer_call_output']);
const messageRoles = new Set(['system', 'developer', 'user', 'assistant', 'tool']);
const characters = (value) => value == null ? 0 : typeof value === 'string' ? value.length : JSON.stringify(value).length;
// Deliberately persist only sizes and fixed category labels. Input/tool text and
// attacker-controlled type/role/name fields cannot become report keys.
export function requestComposition(body) {
  const input = {};
  for (const item of Array.isArray(body.input) ? body.input : []) {
    const key = item?.type === 'message' ? `message:${messageRoles.has(item.role) ? item.role : 'other'}` : inputKinds.has(item?.type) ? item.type : 'other';
    const part = input[key] ||= { characters: 0, items: 0 };
    part.characters += characters(item); part.items++;
  }
  return { instructions: { characters: characters(body.instructions), items: body.instructions == null ? 0 : 1 },
    tools: { characters: characters(body.tools), items: Array.isArray(body.tools) ? body.tools.length : 0 }, input };
}
export function createCapabilityTap({ upstreamBaseUrl, gatewayApiKey, billingProvider = null, fetchImpl = fetch, secrets = [], maxRequestBytes = 1024 * 1024, maxFrameBytes = 1024 * 1024, maxConcurrent = 4, timeoutMs = 180000, onRequest = () => {}, onGeneration = () => {} }) {
  const upstream = new URL(upstreamBaseUrl);
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password || upstream.search || upstream.hash || !gatewayApiKey) throw new TypeError('Valid upstream and gateway key are required');
  if (upstream.protocol === 'http:' && !(upstream.hostname === 'localhost' || upstream.hostname === '127.0.0.1' || upstream.hostname === '[::1]' || /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(upstream.hostname))) throw new TypeError('Remote upstream requires HTTPS');
  const directGo = upstream.origin === 'https://opencode.ai' && upstream.pathname.replace(/\/$/, '') === '/inference/go/openai/v1';
  const configuredGoProxy = billingProvider === 'opencode-go' && upstream.protocol === 'http:' && upstream.hostname === 'go-gateway' && upstream.port === '18080' && upstream.pathname.replace(/\/$/, '') === '/v1';
  if (billingProvider !== null && (billingProvider !== 'opencode-go' || (!directGo && !configuredGoProxy))) throw new TypeError('Go billing provenance requires the exact Go origin or trusted go-gateway:18080/v1 sidecar');
  for (const limit of [maxRequestBytes, maxFrameBytes, maxConcurrent, timeoutMs]) if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('Invalid Tap limits');
  const redactor = createRedactor({ secrets: [gatewayApiKey, ...secrets] }), slots = new Map(), requests = new Set(), pending = new Set();
  let port, closed = false;
  function issue(ownerId) {
    for (const [token, slot] of slots) if (slot.ownerId === ownerId) revoke(token);
    const token = randomBytes(16).toString('hex'), apiKey = `rtk_${randomBytes(24).toString('base64url')}`;
    slots.set(token, { ownerId, apiKey, active: null });
    return { token, apiKey, get baseUrl() { if (!port) throw new Error('Tap not started'); return `http://127.0.0.1:${port}/rt/${token}/v1`; } };
  }
  function revoke(token) { const slot = slots.get(token); if (slot?.active) slot.active.controller.abort(); slots.delete(token); }
  function bind(token, { threadId, turnId, observation, expectedModel = null, maxOutputTokens = null, allowedTools = null }) {
    const slot = slots.get(token);
    if (!slot || !threadId || !turnId) throw new Error('Active runtime slot and exact turn are required');
    if (slot.active) throw Object.assign(new Error('Owner already has an active turn'), { code: 'RUNTIME_BUSY' });
    if (maxOutputTokens !== null && (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 65536)) throw new TypeError('Invalid trusted output cap');
    if (allowedTools !== null && (!Array.isArray(allowedTools) || allowedTools.length > 16 || allowedTools.some(name=>typeof name!=='string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name)))) throw new TypeError('Invalid trusted tool allowlist');
    const active = { threadId, turnId, observation, expectedModel, maxOutputTokens, allowedTools:allowedTools===null?null:new Set(allowedTools), controller: new AbortController(), requestSequence: 0 }; slot.active = active;
    return () => { if (slot.active === active) { active.controller.abort(); slot.active = null; } };
  }
  async function handle(req, res) {
    const match = /^\/rt\/([a-f0-9]{32})\/v1\/responses$/.exec(req.url || '');
    if (!match || req.method !== 'POST') return responseError(res, 404, 'INVALID_TAP_ROUTE');
    const slot = slots.get(match[1]);
    if (!slot || !safeEqual(req.headers.authorization, `Bearer ${slot.apiKey}`)) return responseError(res, 401, 'INVALID_RUNTIME_CAPABILITY');
    const active = slot.active;
    if (!active || active.controller.signal.aborted) return responseError(res, 403, 'TURN_INACTIVE');
    if (requests.size >= maxConcurrent) return responseError(res, 503, 'TAP_BUSY');
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'gzip') return responseError(res, 415, 'CONTENT_ENCODING_REJECTED');
    const controller = new AbortController(); requests.add(controller);
    const onClose = () => { if (!res.writableFinished) controller.abort(); };
    res.on('close', onClose);
    const signal = AbortSignal.any([controller.signal, active.controller.signal, AbortSignal.timeout(timeoutMs)]);
    const abortBody = () => { if (!req.complete) req.destroy(); };
    signal.addEventListener('abort', abortBody, { once: true });
    let requestRecord = null, startMs = null, firstDeltaMs = null;
    try {
      let size = 0; const chunks = [];
      for await (const chunk of req) { signal.throwIfAborted(); size += chunk.length; if (size > maxRequestBytes) return responseError(res, 413, 'TAP_BODY_TOO_LARGE'); chunks.push(chunk); }
      if (slot.active !== active || signal.aborted || !slots.has(match[1])) return responseError(res, 403, 'TURN_INACTIVE');
      let input;
      try { const raw = Buffer.concat(chunks); input = JSON.parse((req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw, { maxOutputLength: maxRequestBytes }) : raw).toString('utf8')); } catch { return responseError(res, 400, 'INVALID_MODEL_REQUEST'); }
      if (!input || typeof input !== 'object' || input.stream !== true) return responseError(res, 400, 'STREAM_REQUIRED');
      if (active.expectedModel && input.model !== active.expectedModel) return responseError(res, 400, 'REQUESTED_MODEL_MISMATCH');
      if (active.maxOutputTokens !== null) input.max_output_tokens = active.maxOutputTokens;
      if (active.allowedTools) input.tools=(Array.isArray(input.tools)?input.tools:[]).flatMap(tool=>{
        if(tool.type==='namespace') {const tools=(Array.isArray(tool.tools)?tool.tools:[]).filter(item=>item.type==='function' && active.allowedTools.has(item.name));return tools.length?[{...tool,tools}]:[];}
        return tool.type==='function' && active.allowedTools.has(tool.name)?[tool]:[];
      });
      startMs = Date.now();
      requestRecord = { ownerId: slot.ownerId, threadId: active.threadId, turnId: active.turnId,
        requestIndex: ++active.requestSequence, composition: requestComposition(input), status: 'started', ttftMs: null, elapsedMs: null };
      onRequest(requestRecord);
      const forwarded = await fetchImpl(new URL(`${upstream.pathname.replace(/\/$/, '')}/responses`, upstream.origin), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${gatewayApiKey}`,
        'user-agent': 'eval-trace/0.2.0', 'x-opencode-session': createHash('sha256').update(`${slot.ownerId}:${active.threadId}`).digest('hex'), ...active.observation?.headers() }, body: JSON.stringify(input), signal, redirect: 'error' });
      if (!forwarded.ok) { await forwarded.body?.cancel(); return responseError(res, forwarded.status, 'MODEL_UPSTREAM_REJECTED'); }
      if (!forwarded.body || !forwarded.headers.get('content-type')?.includes('text/event-stream')) return responseError(res, 502, 'MODEL_STREAM_REQUIRED');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      let buffer = Buffer.alloc(0), recorded = false;
      function recordCompletion(completed) {
      if (!completed || completed.status !== 'completed') throw Object.assign(new Error('No valid model completion frame'), { code: 'MODEL_STREAM_INCOMPLETE' });
      if ((directGo || configuredGoProxy) && completed.model !== input.model) throw Object.assign(new Error('Go returned another model'), { code: 'MODEL_IDENTITY_MISMATCH' });
      const usage = completed.usage || {}, endMs = Date.now();
      const inputTokens = Number(usage.input_tokens), outputTokens = Number(usage.output_tokens), cachedInputTokens = Number(usage.input_tokens_details?.cached_tokens || 0), reasoningTokens = Number(usage.output_tokens_details?.reasoning_tokens || 0);
      if ([inputTokens, outputTokens, cachedInputTokens, reasoningTokens].some((value) => !Number.isSafeInteger(value) || value < 0) || cachedInputTokens > inputTokens || reasoningTokens > outputTokens) throw Object.assign(new Error('Invalid model token counts'), { code: 'MODEL_USAGE_INVALID' });
      const record = { inputTokens, outputTokens, cachedInputTokens, reasoningTokens,
        fallback: Boolean(completed.model && completed.model !== input.model), model: completed.model || input.model, requestedModel: input.model,
        ttftMs: firstDeltaMs === null ? null : firstDeltaMs - startMs, elapsedMs: endMs - startMs };
      if ((directGo || configuredGoProxy) && usage.opencode?.billing_source === 'go') {
        const fields = [usage.cost, usage.opencode.list_cost, usage.opencode.allowance];
        if (fields.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) record.providerBilling = { source: 'opencode-go', cashCostUsd: fields[0], listCostUsd: fields[1], reportedAllowance: fields[2], allowanceUnit: 'provider-defined' };
      }
      Object.assign(requestRecord, record, { status: 'completed' });
      active.observation?.child({ name: 'invoke-codex-generation', startMs, endMs, status: 'OK', attributes: { 'langfuse.observation.type': 'generation',
        'langfuse.observation.input': JSON.stringify(redactor.object(input)), 'langfuse.observation.output': JSON.stringify(redactor.object(completed.output || [])),
        'gen_ai.request.index': requestRecord.requestIndex,
        'gen_ai.request.model': input.model, 'gen_ai.response.model': record.model, 'gen_ai.gateway.fallback_triggered': record.fallback,
        'gen_ai.usage.input_tokens': inputTokens, 'gen_ai.usage.cached_input_tokens': cachedInputTokens, 'gen_ai.usage.uncached_input_tokens': inputTokens - cachedInputTokens,
        'gen_ai.usage.output_tokens': outputTokens, 'gen_ai.usage.reasoning_tokens': reasoningTokens, 'latency.ttft_ms': record.ttftMs === null ? 'unavailable' : record.ttftMs,
        'gen_ai.response.finish_reasons': ['stop'], 'gen_ai.reasoning.mode': (completed.output || []).some((item) => item.type === 'reasoning' && item.summary?.length) ? 'summary' : 'unavailable' } });
      onGeneration(requestRecord);
      recorded = true;
      }
      for await (const chunk of forwarded.body) {
        signal.throwIfAborted(); buffer = Buffer.concat([buffer, chunk]);
        while (true) {
          const lf = buffer.indexOf('\n\n'), crlf = buffer.indexOf('\r\n\r\n');
          const boundary = lf < 0 ? crlf : crlf < 0 ? lf : Math.min(lf, crlf);
          if (boundary < 0) break;
          const width = boundary === crlf ? 4 : 2, rawFrame = buffer.subarray(0, boundary + width);
          if (rawFrame.length > maxFrameBytes) throw Object.assign(new Error('SSE frame is too large'), { code: 'MODEL_FRAME_TOO_LARGE' });
          const data = rawFrame.toString('utf8').split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
          if (data && data !== '[DONE]') {
            let event; try { event = JSON.parse(data); } catch { throw Object.assign(new Error('Malformed SSE event'), { code: 'MODEL_EVENT_INVALID' }); }
            if (event.type === 'response.output_text.delta' && firstDeltaMs === null) firstDeltaMs = Date.now();
            if (['response.completed','response.incomplete','response.failed'].includes(event.type)) { if (recorded) throw new Error('Duplicate completion frame'); recordCompletion(event.response); }
          }
          // Validate the terminal frame before any of its bytes reach Codex, preserving raw SSE framing.
          if (!res.write(rawFrame)) await once(res, 'drain', { signal });
          buffer = buffer.subarray(boundary + width);
        }
        if (buffer.length > maxFrameBytes) throw Object.assign(new Error('SSE frame is too large'), { code: 'MODEL_FRAME_TOO_LARGE' });
      }
      if (!recorded || buffer.toString('utf8').trim()) throw Object.assign(new Error('No complete terminal stream'), { code: 'MODEL_STREAM_INCOMPLETE' });
      res.end();
    } catch (error) {
      if (requestRecord) requestRecord.status = 'failed';
      active.observation?.child({ name: 'invoke-codex-generation', startMs: Date.now(), endMs: Date.now(), status: 'ERROR', statusMessage: redactor.text(String(error.code || 'TAP_STREAM_FAILED')), attributes: {} });
      responseError(res, signal.aborted ? 504 : 502, signal.aborted ? 'TAP_ABORTED' : 'TAP_STREAM_FAILED');
    } finally {
      if (requestRecord) { requestRecord.ttftMs ??= firstDeltaMs === null ? null : firstDeltaMs - startMs; requestRecord.elapsedMs ??= Date.now() - startMs; if (requestRecord.status === 'started') requestRecord.status = 'failed'; }
      signal.removeEventListener('abort', abortBody); controller.abort(); requests.delete(controller); res.off('close', onClose);
    }
  }
  const server = http.createServer((req, res) => { const promise = handle(req, res).catch(() => responseError(res, 502, 'TAP_FAILED')).finally(() => pending.delete(promise)); pending.add(promise); });
  server.requestTimeout = Math.min(timeoutMs, 30000); server.headersTimeout = Math.min(timeoutMs, 10000);
  return { issue, revoke, bind,
    async listen() { if (closed) throw new Error('Tap closed'); await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); }); port = server.address().port; return port; },
    async close() { if (closed) return; closed = true; for (const token of slots.keys()) revoke(token); for (const controller of requests) controller.abort(); await new Promise((resolve) => { if (!server.listening) return resolve(); server.close(resolve); server.closeAllConnections(); }); await Promise.allSettled([...pending]); },
  };
}
