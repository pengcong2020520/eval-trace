import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoProxy, sanitizeGoReceipt } from '../app/eval/acquisition/opencode-go.mjs';

const apiKey = 'go-protocol-fixture-key-'.repeat(3), parentKey = 'parent-protocol-fixture-key-'.repeat(3), session = 'a'.repeat(64), model = 'deepseek-v4.1-flash';
const billing = { input_tokens: 23, output_tokens: 7, total_tokens: 30, cost: 0, opencode: { billing_source: 'go', list_cost: 0.00014, allowance: 0.00014 } };
async function setup(t, handler, options = {}) {
  const upstream = http.createServer(handler), sockets = new Set();
  upstream.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = createGoProxy({ apiKey, parentKey, upstreamBaseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, allowLoopbackForTests: true, ...options });
  await proxy.listen();
  t.after(async () => { await proxy.close(); const stopped = new Promise((resolve) => upstream.close(resolve)); for (const socket of sockets) socket.destroy(); await stopped; });
  return proxy;
}
async function call(proxy, { route = '/v1/responses', method = 'POST', body = { model, input: 'A fixture coding harness request.' }, headers = {} } = {}) {
  return fetch(proxy.baseUrl + route, { method, headers: { authorization: `Bearer ${parentKey}`, 'x-opencode-session': session, 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
async function eventually(predicate) { const deadline = Date.now() + 3000; while (!(await predicate())) { if (Date.now() > deadline) assert.fail('Observable state did not settle'); await delay(10); } }

test('Go JSON passes vendor billing byte-for-byte and keeps credentials behind the proxy', async (t) => {
  const raw = JSON.stringify({ id: 'resp_protocol_fixture', model, status: 'completed', usage: billing, output: [{ type: 'message', content: [{ type: 'output_text', text: 'def add(a, b): return a + b' }] }] });
  let captured;
  const proxy = await setup(t, async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    captured = { headers: request.headers, body: JSON.parse(body), path: request.url };
    response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'vendor-secret=not-forwarded' }); response.end(raw);
  });
  const response = await call(proxy, { headers: { cookie: 'caller-cookie=not-forwarded', 'user-agent': 'arbitrary-caller', traceparent: `00-${'b'.repeat(32)}-${'c'.repeat(16)}-01`, baggage: 'langfuse.user.id=fixture-owner,authorization=private,langfuse.environment=eval' } });
  assert.equal(response.status, 200); assert.equal(await response.text(), raw); assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(captured.headers.authorization, `Bearer ${apiKey}`); assert.equal(captured.headers.cookie, undefined);
  assert.equal(captured.headers['x-opencode-session'], session); assert.equal(captured.headers['user-agent'], 'eval-trace/0.2.0');
  assert.equal(captured.headers.baggage, 'langfuse.user.id=fixture-owner,langfuse.environment=eval'); assert.match(captured.headers.traceparent, /^00-/);
  assert.equal(captured.body.model, model); assert.equal(captured.body.max_output_tokens, 8192); assert.equal(captured.path, '/v1/responses');
});
test('Go SSE is streamed without replacing completion or billing frames; chat has a bounded default', async (t) => {
  const first = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"fixture字"}\n\n';
  const last = `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'fixture', model, status: 'completed', usage: billing } })}\n\n`;
  let chat;
  const proxy = await setup(t, async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    if (request.url.endsWith('/chat/completions')) { chat = JSON.parse(body); response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ model, usage: billing })); }
    else { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(first); await delay(30); response.end(last); }
  });
  const response = await call(proxy, { body: { model, input: 'Fixture coding harness', stream: true, max_output_tokens: 128 } });
  const reader = response.body.getReader(), initial = await reader.read(); assert.equal(new TextDecoder().decode(initial.value), first);
  let rest = ''; while (true) { const next = await reader.read(); if (next.done) break; rest += new TextDecoder().decode(next.value); }
  assert.equal(rest, last);
  const chatResponse = await call(proxy, { route: '/v1/chat/completions', body: { model, messages: [{ role: 'user', content: 'Fixture' }] } });
  assert.equal(chatResponse.status, 200); assert.deepEqual((await chatResponse.json()).usage, billing); assert.equal(chat.max_tokens, 8192);
});
test('authentication, exact session header, model, token cap, protocol and route fail before upstream', async (t) => {
  let calls = 0; const proxy = await setup(t, (_request, response) => { calls++; response.end('{}'); });
  const cases = [
    [{ headers: { authorization: `Bearer ${apiKey}` } }, 401, 'GO_AUTH_REQUIRED'],
    [{ headers: { 'x-opencode-session': '', 'x-session-id': session } }, 400, 'GO_SESSION_REQUIRED'],
    [{ headers: { 'x-opencode-session': 'not-a-server-session' } }, 400, 'GO_SESSION_REQUIRED'],
    [{ body: { model: 'different-model', input: 'same' } }, 400, 'GO_MODEL_DENIED'],
    [{ body: { model, max_output_tokens: 16385 } }, 400, 'GO_OUTPUT_LIMIT_DENIED'],
    [{ body: { model, max_output_tokens: 0 } }, 400, 'GO_OUTPUT_LIMIT_DENIED'],
    [{ body: { model, max_tokens: 1 } }, 400, 'GO_OUTPUT_LIMIT_AMBIGUOUS'],
    [{ body: { model, stream: 'true' } }, 400, 'GO_STREAM_INVALID'],
    [{ body: '{invalid' }, 400, 'GO_JSON_INVALID'],
    [{ headers: { 'content-type': 'text/plain' } }, 415, 'GO_JSON_REQUIRED'],
    [{ route: '/v1/usage', method: 'GET' }, 404, 'GO_ROUTE_DENIED'],
    [{ route: '/v1/responses?model=other' }, 404, 'GO_ROUTE_DENIED'],
    [{ headers: { traceparent: `00-${'0'.repeat(32)}-${'0'.repeat(16)}-01` } }, 400, 'GO_TRACE_HEADER_INVALID'],
  ];
  for (const [request, status, code] of cases) { const response = await call(proxy, request); assert.equal(response.status, status); assert.equal((await response.json()).error, code); }
  assert.equal(calls, 0);
  const health = await call(proxy, { route: '/health', method: 'GET', headers: { authorization: '' } }); assert.deepEqual(await health.json(), { status: 'ok' });
});
test('oversized requests and responses are bounded, vendor errors do not echo either key', async (t) => {
  let state = 'error';
  const proxy = await setup(t, (_request, response) => {
    response.writeHead(state === 'error' ? 401 : 200, { 'content-type': 'application/json' });
    response.end(state === 'error' ? JSON.stringify({ error: `${apiKey} ${parentKey}` }) : JSON.stringify({ text: 'x'.repeat(400) }));
  }, { maxRequestBytes: 128, maxResponseBytes: 256 });
  const oversized = await call(proxy, { body: { model, input: 'x'.repeat(200) } }); assert.equal(oversized.status, 413);
  const vendorError = await call(proxy); assert.equal(vendorError.status, 401); const error = await vendorError.text();
  assert.ok(!error.includes(apiKey)); assert.ok(!error.includes(parentKey)); assert.equal(JSON.parse(error).upstreamStatus, 401);
  state = 'large'; const large = await call(proxy); assert.equal(large.status, 502); assert.equal((await large.json()).error, 'GO_RESPONSE_TOO_LARGE');
});
test('parent concurrency and upstream timeout are enforced without an unbounded queue', async (t) => {
  let entered = false;
  const proxy = await setup(t, (_request, _response) => { entered = true; }, { maxConcurrent: 1, timeoutMs: 100 });
  const first = call(proxy); await eventually(() => entered);
  const second = await call(proxy); assert.equal(second.status, 503); assert.equal((await second.json()).error, 'GO_BUSY');
  const timed = await first; assert.equal(timed.status, 504); assert.equal((await timed.json()).error, 'GO_UPSTREAM_TIMEOUT');
  await eventually(() => proxy.stats().active === 0);
});
test('client disconnect aborts vendor streaming and releases the parent slot', async (t) => {
  let disconnected = false;
  const proxy = await setup(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: {"fixture":"first"}\n\n');
    response.once('close', () => { disconnected = true; });
  });
  const response = await call(proxy, { body: { model, stream: true, input: 'Fixture' } });
  const reader = response.body.getReader(); await reader.read(); await reader.cancel();
  await eventually(() => disconnected && proxy.stats().active === 0);
});
test('a paused downstream applies backpressure and aborts its bounded producer', async (t) => {
  let produced = 0, cancelled = false;
  const proxy = await setup(t, (_request, response) => response.end(), { maxResponseBytes: 16777216, fetchImpl: async (_url, options) => {
    const body = new ReadableStream({ pull(controller) { produced++; controller.enqueue(new Uint8Array(16384)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    options.signal.addEventListener('abort', () => { cancelled = true; }, { once: true });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  } });
  const request = http.request(proxy.baseUrl + '/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${parentKey}`, 'content-type': 'application/json', 'x-opencode-session': session } });
  request.on('error', () => {});
  const response = await new Promise((resolve) => { request.once('response', resolve); request.end(JSON.stringify({ model, stream: true })); });
  response.pause(); await delay(100); const stalled = produced; await delay(50);
  assert.ok(produced < 1024, `Producer exceeded the paused downstream bound: ${produced}`);
  assert.equal(produced, stalled); response.destroy(); request.destroy();
  await eventually(() => cancelled && proxy.stats().active === 0);
});
test('weak/shared credentials and unapproved upstreams cannot start a Go gateway', () => {
  assert.throws(() => createGoProxy({ apiKey: 'short', parentKey }), /STRONG/);
  assert.throws(() => createGoProxy({ apiKey, parentKey: apiKey }), /DIFFER/);
  for (const upstreamBaseUrl of ['https://example.invalid/v1', 'http://opencode.ai/inference/go/openai/v1', 'https://opencode.ai/inference/go/openai/v1?key=hidden']) assert.throws(() => createGoProxy({ apiKey, parentKey, upstreamBaseUrl }), /UPSTREAM/);
  assert.throws(() => createGoProxy({ apiKey, parentKey, maxRequestBytes: 33554433 }), /CONFIGURATION/);
  assert.doesNotThrow(() => createGoProxy({ apiKey, parentKey, maxRequestBytes: 33554432, maxConcurrent: 4 }));
});
test('a live receipt preserves zero cash versus allowance and never invents a provider revision', () => {
  const body = { id: 'resp_fixture', model, status: 'completed', usage: billing, output: [{ text: `Never print ${apiKey}` }] };
  const receipt = sanitizeGoReceipt(body, { model, secrets: [apiKey] });
  assert.equal(receipt.cashCostUsd, 0); assert.equal(receipt.listCostUsd, 0.00014); assert.equal(receipt.reportedAllowance, 0.00014); assert.equal(receipt.allowanceUnit, 'provider-defined'); assert.equal(receipt.providerRevision, null);
  assert.equal(receipt.subscriptionAllocationUsd, null); assert.ok(!JSON.stringify(receipt).includes(apiKey)); assert.equal(receipt.output, undefined);
  assert.throws(() => sanitizeGoReceipt({ ...body, id: apiKey }, { model, secrets: [apiKey] }), /COMPLETION/);
  assert.throws(() => sanitizeGoReceipt({ ...body, usage: { ...billing, opencode: { ...billing.opencode, allowance: undefined } } }, { model }), /BILLING/);
});
test('authenticated catalog returns only stable configured metadata, with no account or credential fields', async (t) => {
  let received;
  const proxy = await setup(t, (request, response) => {
    received = { path: request.url, headers: request.headers };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'other', object: 'model' }, { id: model, object: 'model', created: 1234, canonical_id: 'deepseek/deepseek-v4.1-flash-1017', last_updated: '2026-10-17', release_date: '2026-10-17', modalities: { input: ['text', 'image/png'], output: ['text'] }, limit: { context: 1000000, output: 384000 }, capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ['low'] }, structured_output: true, secret: apiKey }, cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } }, secret: apiKey }, go: { account: apiKey }, api: { base_url: 'private' }, secret: parentKey }] }));
  });
  const denied = await call(proxy, { route: '/v1/models', method: 'GET', headers: { authorization: '' } }); assert.equal(denied.status, 401);
  const response = await call(proxy, { route: '/v1/models', method: 'GET' }); assert.equal(response.status, 200);
  const catalog = await response.json(); assert.equal(catalog.data.length, 1); const selected = catalog.data[0];
  assert.equal(selected.canonical_id, 'deepseek/deepseek-v4.1-flash-1017'); assert.deepEqual(selected.modalities.input, ['text', 'image/png']);
  assert.equal(selected.capabilities.structured_output, true); assert.equal(selected.created, undefined); assert.equal(selected.go, undefined); assert.equal(selected.api, undefined);
  assert.ok(!JSON.stringify(catalog).includes(apiKey)); assert.ok(!JSON.stringify(catalog).includes(parentKey));
  assert.equal(received.path, '/v1/models'); assert.equal(received.headers.authorization, undefined); assert.equal(received.headers['x-opencode-session'], session);
});

test('proxy records elapsed phases without retaining prompts, headers or response data',async t=>{
  const spans = [];
  const proxy = await setup(t,(_req,res)=>{
    res.writeHead(200,{'content-type':'application/json'});
    res.end('{"text":"private"}');
  },{onTiming:span=>spans.push(span)});
  const response = await call(proxy);
  assert.equal((await response.json()).text,'private');
  await eventually(()=>spans.length===1);
  assert.deepEqual(Object.keys(spans[0]).sort(),['bodyMs','complete','headersMs','offsetMs','setupMs','status','totalMs']);
  assert.ok(spans[0].complete && spans[0].status===200);
  assert.ok(spans[0].headersMs>=0 && spans[0].totalMs>=spans[0].bodyMs);
});
