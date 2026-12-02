import test from 'node:test';
import assert from 'node:assert/strict';
import { createRedactor } from '../app/observability/redaction.mjs';
import { createObservability } from '../app/observability/bridge.mjs';
import { createCapabilityTap } from '../app/runtime/capability-tap.mjs';
import { gzipSync } from 'node:zlib';
import { createApplication } from '../app/server/application.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const sampleSpan = (n = 0) => ({ name: 'workflow-step-execute', traceId: 'a'.repeat(32), spanId: n.toString(16).padStart(16, '0'), startMs: 1, endMs: 2, status: 'OK', attributes: { note: 'safe' } });
const completion = (output = '# Result') => `event: response.output_text.delta\r\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: output })}\r\n\r\nevent: response.completed\r\ndata: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', model: 'fixture', output: [], usage: { input_tokens: 10, output_tokens: 5 } } })}\r\n\r\n`;

test('stream redaction preserves every split position of long and whitespace-bearing credentials', () => {
  const custom = 'SPECIAL_SECRET ' + 'x'.repeat(230) + ' tail';
  const token = 'TOKEN' + 't'.repeat(250);
  const samples = [custom, `Bearer ${token}`, `sk-${'s'.repeat(240)}`, `oc_sk_${'o'.repeat(240)}`, 'person@example.com', '13812345678'];
  const redactor = createRedactor({ secrets: [custom] });
  for (const secret of samples) {
    const source = 'Public leading words '.repeat(15) + secret + ' public trailing words '.repeat(10);
    for (let index = 0; index <= source.length; index++) {
      const stream = redactor.stream();
      const out = stream.push(source.slice(0, index)) + stream.push(source.slice(index)) + stream.flush();
      assert.equal(out.includes(secret), false, `Secret leaked at split ${index}`);
      assert.equal(out.includes(token.slice(-80)), false, `Bearer suffix leaked at split ${index}`);
      assert.match(out, /REDACTED/);
    }
    const stream = redactor.stream();
    const out = [...source].map((char) => stream.push(char)).join('') + stream.flush();
    assert.equal(out.includes(secret), false); assert.equal(out.includes(token.slice(-80)), false);
  }
});

test('deep objects, cycles, nested causes and oversize stream segments fail closed', () => {
  const redactor = createRedactor();
  let value = { password: 'short-sensitive-value' }; for (let index = 0; index < 100; index++) value = { next: value };
  assert.equal(JSON.stringify(redactor.object(value)).includes('short-sensitive-value'), false);
  const cycle = { api_key: 'tiny' }; cycle.next = cycle;
  assert.equal(JSON.stringify(redactor.object(cycle)).includes('tiny'), false); assert.match(JSON.stringify(redactor.object(cycle)), /CIRCULAR/);
  const error = new Error('Bearer sensitive-token'); error.cause = { cause: new Error('password="short-value"'), secret: 'another-small-secret' };
  const serialized = JSON.stringify(redactor.error(error)); assert.equal(serialized.includes('sensitive-token'), false); assert.equal(serialized.includes('short-value'), false); assert.equal(serialized.includes('another-small-secret'), false);
  const stream = redactor.stream(); const out = stream.push('Bearer ' + 'b'.repeat(17000)) + stream.push('b'.repeat(1000)) + stream.push(' safe words') + stream.flush();
  assert.match(out, /OVERSIZE_SEGMENT/); assert.equal(out.includes('b'.repeat(40)), false);
});

test('OTLP export caps records and bytes, reports failures and exports safe payloads', async () => {
  const payloads = [];
  const obs = createObservability({ endpoint: 'http://fixture/v1/traces', maxQueue: 3, maxQueueBytes: 5000, maxSpanBytes: 2000, flushIntervalMs: 0, secrets: ['secret-value'], fetchImpl: async (url, request) => { payloads.push(request.body); return new Response('{}'); } });
  for (let index = 0; index < 5; index++) obs.enqueue({ ...sampleSpan(index), attributes: { note: 'secret-value' } });
  assert.equal(obs.counters.queued, 3); assert.equal(obs.counters.dropped, 2); assert.ok(obs.counters.queuedBytes <= 5000);
  await obs.flush(); assert.equal(obs.counters.sent, 3); assert.equal(payloads[0].includes('secret-value'), false);
  obs.enqueue({ ...sampleSpan(8), attributes: { note: 'x'.repeat(3000) } }); assert.equal(obs.counters.dropped, 3);
  await obs.close();
  const bad = createObservability({ endpoint: 'http://fixture/v1/traces', flushIntervalMs: 0, fetchImpl: async () => new Response('{}', { status: 503 }) });
  bad.enqueue(sampleSpan()); const result = await bad.flush(); assert.equal(result.sent, 0); assert.equal(bad.counters.sent, 0); assert.equal(bad.counters.failed, 1); await bad.close();
});

test('step trace ends before human waiting, snapshots stay bounded and links preserve causality', async () => {
  const obs = createObservability();
  const first = obs.startStep({ ownerId: 'alice', threadId: 'thread', step: 'outline', input: { text: 'hello Bearer fixture-secret-to-redact' } });
  for (let index = 0; index < 50; index++) first.child({ name: 'tool-read-file', spanId: index.toString(16).padStart(16, '0'), startMs: 1, endMs: 2, attributes: { output: '中'.repeat(10000) } });
  const ended = first.end({ output: 'outline' });
  const v4 = ended.snapshot.spans[0].attributes;
  assert.ok(v4['langfuse.observation.input']); assert.ok(v4['langfuse.observation.output']);
  assert.match(v4['langfuse.observation.input'], /REDACTED/); assert.equal(v4['langfuse.observation.input'].includes('fixture-secret-to-redact'), false);
  assert.equal(v4['langfuse.observation.metadata.step'], 'outline'); assert.equal(v4['langfuse.observation.metadata.reviseCount'], 0);
  assert.ok(Buffer.byteLength(JSON.stringify(ended.snapshot)) <= 16384); assert.equal(first.child(sampleSpan()), false);
  await new Promise((resolve) => setTimeout(resolve, 25));
  const next = obs.startStep({ ownerId: 'alice', threadId: 'thread', step: 'final', previousTrace: { traceId: ended.traceId, spanId: ended.spanId } }).end({ output: 'final' });
  assert.notEqual(next.traceId, ended.traceId); assert.deepEqual(JSON.parse(JSON.stringify(next.snapshot.spans[0].links)), [{ traceId: ended.traceId, spanId: ended.spanId }]);
  assert.ok(next.elapsedMs < 25); await obs.close();
});

test('oversize IO keeps causal latency and usage metadata with explicit UTF-8 clipping', async () => {
  let payload;
  const obs = createObservability({ endpoint: 'http://fixture/v1/traces', maxSpanBytes: 4096, flushIntervalMs: 0, fetchImpl: async (url, request) => { payload = JSON.parse(request.body); return new Response('{}'); } });
  obs.enqueue({ ...sampleSpan(), attributes: { 'langfuse.observation.input': '中'.repeat(30000), 'langfuse.observation.output': 'answer', 'latency.ttft_ms': 24, 'gen_ai.usage.input_tokens': 5000 } });
  assert.equal(obs.counters.queued, 1); assert.equal(obs.counters.dropped, 0); await obs.flush();
  const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
  const attributes = Object.fromEntries(span.attributes.map(({ key, value }) => [key, value.stringValue ?? value.doubleValue ?? value.boolValue]));
  assert.equal(attributes['latency.ttft_ms'], 24); assert.equal(attributes['gen_ai.usage.input_tokens'], 5000); assert.equal(attributes['payload.truncated'], true);
  assert.ok(attributes['payload.original_bytes'] > 4096); assert.match(attributes['langfuse.observation.input'], /TRUNCATED PAYLOAD/); assert.equal(attributes['langfuse.observation.input'].includes('\uFFFD'), false);
  const encoded = Buffer.from('handwritten image-byte fixture').toString('base64');
  const clean = obs.redactor.object({ image_url: `data:image/png;base64,${encoded}` });
  assert.match(clean.image_url, /^inline_image_sha256:[a-f0-9]{64}:bytes=/); assert.equal(clean.image_url.includes(encoded), false);
  await obs.close();
});

test('late hydration requires a real 404, never an authorization or service failure', async () => {
  for (const status of [200, 404, 401, 503]) {
    const calls = [];
    const obs = createObservability({ fetchImpl: async (url, request = {}) => { calls.push({ url, method: request.method || 'GET' }); return new Response('{}', { status: request.method === 'POST' ? 200 : status }); } });
    const operation = obs.hydrate({ traceUrl: 'http://fixture/trace', traceApiVerified: true, ingestUrl: 'http://fixture/ingest', authorization: 'Basic fixture-only', snapshot: { spans: [sampleSpan()] } });
    if (status === 401 || status === 503) await assert.rejects(operation, /lookup failed/);
    else assert.equal((await operation).hydrated, status === 404);
    assert.equal(calls.filter((call) => call.method === 'POST').length, status === 404 ? 1 : 0);
    await obs.close();
  }
});

test('events_only legacy 404 cannot hydrate; verified V2 absence can', async () => {
  const calls = [];
  const obs = createObservability({ fetchImpl: async (url, request = {}) => { calls.push(request.method || 'GET'); return new Response('{}', { status: request.method === 'POST' ? 200 : 404 }); } });
  const input = { traceUrl: 'http://fixture/legacy', ingestUrl: 'http://fixture/v2-ingest', authorization: 'Basic fixture-only', snapshot: { spans: [sampleSpan()] } };
  await assert.rejects(obs.hydrate(input), /404 does not prove absence/);
  await assert.rejects(obs.hydrate({ ...input, traceApiVerified: true, eventsOnly: true }), /events_only/);
  await assert.rejects(obs.hydrate({ ...input, lookupTrace: async () => ({ api: 'observations-v2', exists: false }) }), /not verified/);
  assert.deepEqual(calls, []);
  const result = await obs.hydrate({ ...input, lookupTrace: async () => ({ api: 'observations-v2', verified: true, exists: false }) });
  assert.equal(result.hydrated, true); assert.deepEqual(calls, ['POST']); await obs.close();
});

test('capability Tap binds exact active turns, replaces spoofed context and bounds request bodies', async (t) => {
  const forwarded = [], generations = [];
  const tap = createCapabilityTap({ upstreamBaseUrl: 'http://fixture/v1', gatewayApiKey: 'parent-only-key', maxRequestBytes: 256,
    fetchImpl: async (url, request) => { forwarded.push(request); return new Response(completion(), { headers: { 'content-type': 'text/event-stream' } }); }, onGeneration: (record) => generations.push(record) });
  await tap.listen(); t.after(() => tap.close());
  const slot = tap.issue('alice');
  const post = (body = JSON.stringify({ model: 'fixture', stream: true }), extra = {}) => fetch(slot.baseUrl + '/responses', { method: 'POST', headers: { authorization: `Bearer ${slot.apiKey}`, 'content-type': 'application/json', ...extra }, body });
  assert.equal((await post()).status, 403);
  const observation = { headers: () => ({ traceparent: 'trusted-traceparent', baggage: 'trusted-baggage' }), child: () => {} };
  const stale = tap.bind(slot.token, { threadId: 'thread', turnId: 'one', observation }); stale();
  const current = tap.bind(slot.token, { threadId: 'thread', turnId: 'two', observation }); stale();
  const response = await post(undefined, { traceparent: 'spoofed', 'user-agent': 'spoofed', 'x-opencode-session': 'spoofed', authorization: `Bearer ${slot.apiKey}` }); assert.equal(response.status, 200); await response.text();
  assert.equal(forwarded[0].headers.authorization, 'Bearer parent-only-key'); assert.equal(forwarded[0].headers.traceparent, 'trusted-traceparent'); assert.equal(generations[0].turnId, 'two');
  assert.equal(forwarded[0].headers['user-agent'], 'eval-trace/0.2.0'); assert.match(forwarded[0].headers['x-opencode-session'], /^[a-f0-9]{64}$/);
  assert.equal((await post('x'.repeat(300))).status, 413);
  assert.equal((await post(gzipSync(JSON.stringify({ model: 'fixture', stream: true })), { 'content-encoding': 'gzip' })).status, 200);
  current(); assert.equal((await post()).status, 403);
  assert.equal((await post(undefined, { authorization: 'Bearer wrong-token' })).status, 401);
  assert.equal((await fetch(slot.baseUrl + '/models', { headers: { authorization: `Bearer ${slot.apiKey}` } })).status, 404);
});

test('Tap marks missing terminal frames as errors and cancels a stalled upstream', async (t) => {
  const errors = [];
  const tap = createCapabilityTap({ upstreamBaseUrl: 'http://fixture/v1', gatewayApiKey: 'fixture-parent', timeoutMs: 50,
    fetchImpl: async () => new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n', { headers: { 'content-type': 'text/event-stream' } }) });
  await tap.listen(); t.after(() => tap.close());
  const slot = tap.issue('alice'); tap.bind(slot.token, { threadId: 't', turnId: 'one', observation: { headers: () => ({}), child: (record) => errors.push(record) } });
  await assert.rejects(async () => { const response = await fetch(slot.baseUrl + '/responses', { method: 'POST', headers: { authorization: `Bearer ${slot.apiKey}` }, body: '{"model":"fixture","stream":true}' }); await response.text(); });
  assert.ok(errors.some((record) => record.status === 'ERROR'));
  const stalled = createCapabilityTap({ upstreamBaseUrl: 'http://fixture/v1', gatewayApiKey: 'fixture-parent', timeoutMs: 30,
    fetchImpl: async (url, options) => new Promise((resolve, reject) => { options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }); }) });
  await stalled.listen(); t.after(() => stalled.close());
  const next = stalled.issue('bob'); stalled.bind(next.token, { threadId: 't2', turnId: 'two' });
  const timeout = await fetch(next.baseUrl + '/responses', { method: 'POST', headers: { authorization: `Bearer ${next.apiKey}` }, body: '{"model":"fixture","stream":true}' });
  assert.equal(timeout.status, 504);
});

test('Go billing metadata is admitted only from its exact trusted HTTPS endpoint', async (t) => {
  const body = `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', model: 'fixture', usage: { input_tokens: 50, output_tokens: 22, output_tokens_details: { reasoning_tokens: 15 }, cost: 0, opencode: { billing_source: 'go', list_cost: 0.0000207, allowance: 0.00001242 } } } })}\n\n`;
  for (const origin of ['https://opencode.ai/inference/go/openai/v1', 'https://other.example/inference/go/openai/v1', 'http://go-gateway:18080/v1']) {
    let record;
    const tap = createCapabilityTap({ upstreamBaseUrl: origin, gatewayApiKey: 'fixture-only-key', billingProvider: origin.startsWith('http://go-gateway:') ? 'opencode-go' : null, fetchImpl: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }), onGeneration: (result) => { record = result; } });
    await tap.listen(); t.after(() => tap.close()); const slot = tap.issue('alice'); tap.bind(slot.token, { threadId: 'native-thread', turnId: 'turn' });
    await (await fetch(slot.baseUrl + '/responses', { method: 'POST', headers: { authorization: `Bearer ${slot.apiKey}` }, body: '{"model":"fixture","stream":true}' })).text();
    if (origin.startsWith('https://opencode.ai/') || origin.startsWith('http://go-gateway:')) { assert.equal(record.providerBilling.cashCostUsd, 0); assert.equal(record.providerBilling.source, 'opencode-go'); }
    else assert.equal(record.providerBilling, undefined);
  }
  assert.throws(() => createCapabilityTap({ upstreamBaseUrl: 'https://other.example/v1', gatewayApiKey: 'fixture-only', billingProvider: 'opencode-go' }), /requires the exact/);
});

test('application check failure closes its outer observation as ERROR', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-trace-check-'));
  const obs = createObservability();
  const provider = { mode: 'native', evidenceMode: 'protocol-fixture', observability: obs, async generate(input) { assert.ok(input.observationContext); return { text: 'No Markdown heading', tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }], usage: { inputTokens: 1, outputTokens: 1, estimatedCost: 0, currency: 'CNY', source: 'application-unit-fixture' } }; }, close: () => obs.close() };
  const app = createApplication({ dataDir: directory, provider, allowDemoAccounts: true }); await app.listen();
  const request = async (route, method = 'GET', body, token) => { const response = await fetch(app.baseUrl + route, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return response.json(); };
  try {
    const auth = await request('/auth/login', 'POST', { username: 'alice', password: 'local-demo' });
    const session = await request('/sessions', 'POST', {}, auth.token); await request('/messages', 'POST', { threadId: session.id, clientMessageId: 'trace-failure', text: 'unit fixture' }, auth.token);
    let state;
    for (let attempt = 0; attempt < 200; attempt++) { state = await request(`/state?threadId=${session.id}`, 'GET', undefined, auth.token); if (state.queue.jobs[0]?.status === 'failed') break; await new Promise((resolve) => setTimeout(resolve, 5)); }
    assert.equal(state.queue.jobs[0].status, 'failed'); assert.equal(state.queue.jobs[0].observation.snapshot.spans[0].status, 'ERROR');
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('Tap preserves raw CRLF frames, records usage first and enforces the trusted output cap',async(t)=>{
  const delta='event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"hi"}\r\n\r\n';
  const terminal=`event: response.completed\r\ndata: ${JSON.stringify({type:'response.completed',response:{status:'completed',model:'fixture',usage:{input_tokens:1,output_tokens:1}}})}\r\n\r\n`;
  const raw=delta+terminal;let request,record;
  const tap=createCapabilityTap({upstreamBaseUrl:'http://fixture/v1',gatewayApiKey:'fixture-only',fetchImpl:async(url,options)=>{request=JSON.parse(options.body);const bytes=Buffer.from(raw);return new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.subarray(i,i+7));controller.close();}}),{headers:{'content-type':'text/event-stream'}});},onGeneration:r=>record=r});
  await tap.listen();t.after(()=>tap.close());const slot=tap.issue('alice');tap.bind(slot.token,{threadId:'t',turnId:'turn',expectedModel:'fixture',maxOutputTokens:2048});
  const post=body=>fetch(slot.baseUrl+'/responses',{method:'POST',headers:{authorization:`Bearer ${slot.apiKey}`},body:JSON.stringify(body)});
  assert.equal((await post({model:'wrong',stream:true})).status,400);assert.equal(request,undefined);
  const response=await post({model:'fixture',stream:true,max_output_tokens:65536});assert.equal(await response.text(),raw);assert.equal(request.max_output_tokens,2048);assert.equal(record.outputTokens,1);
});

test('Go model mismatch is rejected before any terminal bytes or usage receipt are forwarded',async(t)=>{
  let record,seen='';const errors=[];
  const valid='data: {"type":"response.output_text.delta","delta":"partial"}\n\n';
  const invalid=`data: ${JSON.stringify({type:'response.completed',response:{status:'completed',model:'unexpected',usage:{input_tokens:1,output_tokens:1}}})}\n\n`;
  const tap=createCapabilityTap({upstreamBaseUrl:'http://go-gateway:18080/v1',billingProvider:'opencode-go',gatewayApiKey:'fixture-only',fetchImpl:async()=>new Response(new ReadableStream({start(controller){controller.enqueue(Buffer.from(valid));setTimeout(()=>{controller.enqueue(Buffer.from(invalid));controller.close();},15);}}),{headers:{'content-type':'text/event-stream'}}),onGeneration:r=>record=r});
  await tap.listen();t.after(()=>tap.close());const slot=tap.issue('alice');tap.bind(slot.token,{threadId:'t',turnId:'turn',observation:{headers:()=>({}),child:r=>errors.push(r)}});
  await assert.rejects(async()=>{const response=await fetch(slot.baseUrl+'/responses',{method:'POST',headers:{authorization:`Bearer ${slot.apiKey}`},body:'{"model":"fixture","stream":true}'});for await(const part of response.body)seen+=Buffer.from(part).toString();});
  assert.equal(seen,valid);assert.equal(record,undefined);assert.ok(errors.some(r=>r.statusMessage==='MODEL_IDENTITY_MISMATCH'));
});

test('media Tap accepts bounded binary payloads and retains upstream HTTP rejection statuses',async(t)=>{
  let calls=0;const tap=createCapabilityTap({upstreamBaseUrl:'http://fixture/v1',gatewayApiKey:'fixture-only',maxRequestBytes:32*1024*1024,fetchImpl:async()=>{calls++;return calls===1?new Response(completion(),{headers:{'content-type':'text/event-stream'}}):new Response('do not forward provider details',{status:429});}});
  await tap.listen();t.after(()=>tap.close());const slot=tap.issue('alice');tap.bind(slot.token,{threadId:'t',turnId:'turn'});
  const post=body=>fetch(slot.baseUrl+'/responses',{method:'POST',headers:{authorization:`Bearer ${slot.apiKey}`},body});
  const accepted=await post(JSON.stringify({model:'fixture',stream:true,input:[{image_url:'data:image/png;base64,'+'A'.repeat(2*1024*1024)}]}));assert.equal(accepted.status,200);await accepted.text();
  const rejected=await post('{"model":"fixture","stream":true}');assert.equal(rejected.status,429);assert.equal((await rejected.text()).includes('provider details'),false);
  assert.equal((await post('x'.repeat(32*1024*1024+1))).status,413);assert.equal(calls,2);
});

test('phone redaction preserves SHA256 and trace identifiers at every streaming split',()=>{
  const redactor=createRedactor(),phone='13800138000';
  const hashes=['a'+phone+'b'.repeat(52),'f'+phone+'e'.repeat(20),'1'.repeat(12)+phone+'9'.repeat(41)];
  for(const value of hashes){assert.ok([32,64].includes(value.length));assert.equal(redactor.text(value),value);const clean=redactor.object({sha256:value,traceId:value});assert.equal(clean.sha256,value);assert.equal(clean.traceId,value);for(let i=0;i<=value.length;i++){const stream=redactor.stream();assert.equal(stream.push(value.slice(0,i))+stream.push(value.slice(i))+stream.flush(),value);}}
  for(const value of [phone,`Contact: ${phone}.`,`电话${phone}，谢谢`,`+86 ${phone}`,`(${phone})`]){assert.equal(redactor.text(value).includes(phone),false);for(let i=0;i<=value.length;i++){const stream=redactor.stream();assert.equal((stream.push(value.slice(0,i))+stream.push(value.slice(i))+stream.flush()).includes(phone),false);}}
});

test('trusted shadow Tap allowlist removes built-in and parent tools across namespace shapes',async(t)=>{
  let forwarded;const tap=createCapabilityTap({upstreamBaseUrl:'http://fixture/v1',gatewayApiKey:'fixture-only',fetchImpl:async(url,options)=>{forwarded=JSON.parse(options.body);return new Response(completion(),{headers:{'content-type':'text/event-stream'}});}});
  await tap.listen();t.after(()=>tap.close());const slot=tap.issue('shadow'),allowed=['skill_read','read_file'];tap.bind(slot.token,{threadId:'t',turnId:'one',allowedTools:allowed});allowed.push('write_file');
  const tools=[{type:'namespace',name:'functions',tools:[{type:'function',name:'skill_read'},{type:'function',name:'request_user_input'},{type:'custom',name:'read_file'}]},{type:'function',name:'read_file'},{type:'function',name:'write_file'},{type:'local_shell'},{type:'namespace',name:'other',tools:[{type:'function',name:'exec_command'}]}];
  const response=await fetch(slot.baseUrl+'/responses',{method:'POST',headers:{authorization:`Bearer ${slot.apiKey}`},body:JSON.stringify({model:'fixture',stream:true,tools,allowedTools:['write_file']})});await response.text();
  assert.deepEqual(forwarded.tools,[{type:'namespace',name:'functions',tools:[{type:'function',name:'skill_read'}]},{type:'function',name:'read_file'}]);
});
