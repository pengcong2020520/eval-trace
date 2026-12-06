import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, lstat, chown, readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { createNativeProvider, priceUsage } from '../app/runtime/native-provider.mjs';
import { nativeGateway } from './fixtures/native-gateway.mjs';
import { createApplication } from '../app/server/application.mjs';
import { requestComposition } from '../app/runtime/capability-tap.mjs';
import { taskUsage, summarizeRuntimeEvidence } from '../app/eval/runner.mjs';
import { createObservability } from '../app/observability/bridge.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';

const pricing = { inputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 12, currency: 'CNY' };
const fixtureObservability = (...secrets) => createObservability({ secrets: ['fixture-parent-key-no-real-credential', ...secrets] });
async function setup(t, options = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-native-'));
  const gateway = await nativeGateway(options.gateway);
  const provider = createNativeProvider({ dataDir, upstreamBaseUrl: gateway.url, gatewayApiKey: 'fixture-parent-key-no-real-credential', model: 'native-fixture-model', requireIsolation: process.platform === 'linux' && process.getuid() === 0, usageSource: 'native-protocol-fixture', pricing, timeoutMs: 15000, ...options.provider });
  t.after(async () => {
    await provider.close(); await gateway.close();
    if (process.platform === 'linux' && process.getuid() === 0) {
      for (const name of await readdir(path.join(dataDir, 'native'))) {
        const home = path.join(dataDir, 'native', name, 'codex');
        const stat = await lstat(home).catch(() => null); if (!stat?.isDirectory()) continue;
        await promisify(execFile)(process.execPath, ['-e', 'const fs=require("node:fs"),p=require("node:path");for(const name of fs.readdirSync(process.argv[1]))fs.rmSync(p.join(process.argv[1],name),{recursive:true,force:true})', home], { uid: stat.uid, gid: stat.uid, env: {} });
        await chown(home, 0, 0);
      }
    }
    await rm(dataDir, { recursive: true, force: true });
  });
  return { provider, gateway, dataDir };
}
const input = (ownerId, threadId = 'thread-1', extra = {}) => ({ ownerId, threadId, taskId: 'task-1', prompt: `OWNER_MARKER_${ownerId}`, step: 'outline', revision: '', attachments: [], ...extra });

test('actual locked Codex executes dynamic skill RPC and resumes its native history', { timeout: 60000 }, async (t) => {
  const { provider, gateway } = await setup(t);
  const first = await provider.generate(input('alice'));
  const rootAttributes = first.observation.snapshot.spans[0].attributes;
  assert.ok(rootAttributes['langfuse.observation.input']); assert.ok(rootAttributes['langfuse.observation.output']);
  const generations = first.observation.snapshot.spans.filter((span) => span.attributes['langfuse.observation.type'] === 'generation');
  assert.equal(generations.length, 2); assert.ok(generations.every((span) => span.attributes['langfuse.observation.input'] && span.attributes['langfuse.observation.output']));
  assert.match(first.text, /OWNER_MARKER_alice/);
  assert.equal(first.tools[0].skillName, 'spec-writer'); assert.equal(first.tools[0].status, 'completed'); assert.match(first.tools[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(first.usage.source, 'native-protocol-fixture'); assert.equal(first.usage.inputTokens, 2000); assert.equal(first.usage.outputTokens, 600); assert.ok(first.usage.estimatedCost > 0);
  assert.equal(gateway.requests.length, 2);
  for (const request of gateway.requests) { assert.equal(request.authorization, 'Bearer fixture-parent-key-no-real-credential'); assert.match(request.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/); }
  const record = provider.runtimeInfo()[0], pid = record.pid;
  const final = await provider.generate(input('alice', 'thread-1', { step: 'final', revision: 'Include rollback' }));
  assert.equal(new Set(gateway.requests.map((request) => request.session)).size, 1); assert.ok(gateway.requests.every((request) => request.userAgent === 'eval-trace/0.2.0'));
  assert.equal(final.nativeThreadId, first.nativeThreadId); assert.equal(provider.runtimeInfo()[0].pid, pid);
  assert.notEqual(first.observation.traceId, final.observation.traceId);
  assert.deepEqual(gateway.errors, []);
  await provider.resetOwner('alice');
  const reset = await provider.generate(input('alice', 'thread-after-reset'));
  assert.notEqual(reset.nativeThreadId, first.nativeThreadId); assert.equal(provider.runtimeInfo().length, 1);
});

test('a custom agent reads its declared skill through native execution and application validation', { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-custom-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const versions = ['1.0.0', '1.1.0'];
  const template = JSON.parse(await readFile(new URL('../app/agents/doc-architect@1.0.0/agent.json', import.meta.url), 'utf8'));
  for (const version of versions) {
    const directory = path.join(root, `custom-agent@${version}`);
    await mkdir(path.join(directory, 'skills', 'custom-analyst'), { recursive: true });
    await writeFile(path.join(directory, 'agent.json'), JSON.stringify({ ...template, agent: { id: 'custom-agent', name: 'Custom analyst', version },
      skills: [{ id: 'custom-analyst', path: 'skills/custom-analyst/SKILL.md' }], tools: ['skill_read', 'read_file'] }));
    await writeFile(path.join(directory, 'role.md'), `Read custom-analyst before each answer. Return a Markdown heading. Version ${version}.`);
    await writeFile(path.join(directory, 'skills', 'custom-analyst', 'SKILL.md'), '# Custom analyst\nGround every conclusion in the supplied text.\n');
  }
  await writeFile(path.join(root, 'catalogue.json'), JSON.stringify({ schemaVersion: '1.0', agentId: 'custom-agent',
    stable: 'custom-agent@1.0.0', candidate: 'custom-agent@1.1.0', variants: Object.fromEntries(versions.map((version) => [`custom-agent@${version}`, `custom-agent@${version}/agent.json`])) }));
  const catalogue = loadVersionedCatalogue({ root });
  assert.equal(catalogue.agentId, 'custom-agent');
  assert.deepEqual(catalogue.variants[catalogue.stable].skills.map(({ id }) => id), ['custom-analyst']);
  const { provider, gateway, dataDir } = await setup(t, { gateway: { skillName: 'custom-analyst' }, provider: { catalogue } });
  const app = createApplication({ dataDir, provider, allowDemoAccounts: true });
  try {
    await app.listen();
    const request = async (route, token, method = 'GET', body) => {
      const response = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, data: await response.json() };
    };
    const { data: login } = await request('/auth/login', null, 'POST', { username: 'alice', password: 'local-demo' });
    const { data: session } = await request('/sessions', login.token, 'POST', {});
    const taskId = 'custom-agent-case';
    assert.equal((await request('/messages', login.token, 'POST', { threadId: session.id, clientMessageId: taskId, text: 'Analyze this text.' })).status, 202);
    let task;
    for (let attempt = 0; attempt < 400; attempt++) {
      task = (await request(`/state?threadId=${session.id}`, login.token)).data.queue.jobs.find((item) => item.id === taskId);
      if (task?.status === 'waiting') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(task?.status, 'waiting', JSON.stringify(task));
    assert.equal(task.tools.find((tool) => tool.name === 'skill_read')?.skillName, 'custom-analyst');
    assert.ok(gateway.requests.some((request) => JSON.stringify(request.body.tools).includes('custom-analyst')));
    assert.equal((await request('/workbench', login.token)).data.agent.id, 'custom-agent');
    assert.equal((await request('/tasks/confirm', login.token, 'POST', { threadId: session.id, taskId })).status, 202);
    for (let attempt = 0; attempt < 400; attempt++) {
      task = (await request(`/state?threadId=${session.id}`, login.token)).data.queue.jobs.find((item) => item.id === taskId);
      if (task?.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(task?.status, 'completed', JSON.stringify(task));
    assert.equal(task.tools.find((tool) => tool.name === 'skill_read')?.skillName, 'custom-analyst');
  } finally { await app.close(); }
});

test('Tap request receipts measure prompt composition without retaining request or tool text', { timeout: 60000 }, async (t) => {
  const hidden = ['INSTRUCTIONS_SECRET_316', 'TOOL_OUTPUT_SECRET_527', 'REQUEST_BODY_SECRET_849'];
  const skillDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-telemetry-skill-'));
  t.after(() => rm(skillDir, { recursive: true, force: true }));
  const skillPath = path.join(skillDir, 'skill.md');
  await writeFile(skillPath, `# Trusted skill\n${hidden[1]}\n`);
  const { provider, gateway } = await setup(t, { provider: { variants: { measured: { instructions: `Read the skill. ${hidden[0]}`, skillPath } }, observability: fixtureObservability(...hidden) } });
  const result = await provider.generate(input('alice', 'telemetry-thread', { variant: 'measured', prompt: hidden[2] }));
  assert.equal(gateway.requests.length, 2);
  assert.equal(result.usage.generationCount, 2);
  assert.equal(result.usage.cachedInputTokens, 200);
  assert.equal(result.usage.reasoningTokens, 120);
  assert.deepEqual(result.usage.telemetry.requests.map((request) => request.requestIndex), [1, 2]);
  assert.ok(result.usage.telemetry.requests.every((request) => request.status === 'completed' && request.elapsedMs >= 0));
  const first = result.usage.telemetry.requests[0].composition;
  assert.ok(first.instructions.characters >= hidden[0].length);
  assert.ok(first.tools.characters > 0 && first.tools.items > 0);
  assert.ok(first.input['message:user']?.characters > hidden[2].length);
  assert.ok(result.usage.telemetry.requests[1].composition.input.function_call_output?.items >= 1);
  const task = taskUsage([{ taskId: 'task-1', usage: result.usage }], 'task-1');
  const report = summarizeRuntimeEvidence([{ usage: task, stepElapsedMs: [12] }]);
  assert.equal(report.nativeModelApiCalls, 2);
  assert.equal(report.tokenEfficiency.cacheHitRate, .1);
  assert.equal(report.tokenEfficiency.reasoningShare, .2);
  assert.deepEqual(report.tokenEfficiency.firstRequestComposition, first);
  assert.ok(report.latencySummary.ttftMs.p50 !== null);
  for (const text of hidden) {
    assert.equal(JSON.stringify({ usage: result.usage, report }).includes(text), false);
    assert.equal(JSON.stringify(result.observation.snapshot).includes(text), false);
  }
  const spans = result.observation.snapshot.spans, root = spans[0].attributes;
  const generation = spans.find((span) => span.attributes['langfuse.observation.type'] === 'generation')?.attributes;
  const tool = spans.find((span) => span.attributes['langfuse.observation.type'] === 'tool')?.attributes;
  assert.match(root['langfuse.observation.input'], /REDACTED/);
  assert.match(root['langfuse.observation.output'], /REDACTED/);
  assert.match(generation['langfuse.observation.input'], /REDACTED/);
  assert.ok(generation['langfuse.observation.output']?.length > 2);
  assert.ok(tool['langfuse.observation.input']?.length > 2);
  assert.match(tool['langfuse.observation.output'], /REDACTED/);
  assert.ok(tool['tool.raw_arguments']?.length > 2);
  const malicious = requestComposition({ instructions: hidden[0], tools: [{ description: hidden[1] }], input: [{ type: hidden[2], text: hidden[2] }] });
  assert.deepEqual(Object.keys(malicious.input), ['other']);
  assert.equal(JSON.stringify(malicious).includes(hidden[2]), false);
});

test('a broken protocol stream retains observed request count and partial tokens without a complete bill', { timeout: 60000 }, async (t) => {
  const hidden = ['BROKEN_INSTRUCTIONS_SECRET_109', 'BROKEN_TOOL_OUTPUT_SECRET_134', 'BROKEN_BODY_SECRET_211'];
  const skillDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-broken-skill-'));
  t.after(() => rm(skillDir, { recursive: true, force: true }));
  const skillPath = path.join(skillDir, 'skill.md');
  await writeFile(skillPath, `# Trusted skill\n${hidden[1]}\n`);
  const { provider, gateway } = await setup(t, { gateway: { brokenAfter: 1 }, provider: {
    variants: { broken: { instructions: `Read the skill. ${hidden[0]}`, skillPath } }, observability: fixtureObservability(...hidden) } });
  let failure;
  try { await provider.generate(input('alice', 'broken-telemetry-thread', { variant: 'broken', prompt: hidden[2] })); }
  catch (error) { failure = error; }
  assert.ok(failure, 'a missing completion frame must fail the native turn');
  assert.ok(gateway.requests.length >= 2);
  assert.equal(failure.observedUsage.generationCount, gateway.requests.length);
  assert.equal(failure.observedUsage.observedGenerationCount, 1);
  assert.equal(failure.observedUsage.accountingComplete, false);
  assert.equal(failure.observedUsage.estimatedCost, null);
  assert.equal(failure.observedUsage.cachedInputTokens, 100);
  assert.equal(failure.observedUsage.reasoningTokens, 60);
  assert.deepEqual(failure.observedUsage.telemetry.requests.map((request) => request.requestIndex),
    Array.from({ length: gateway.requests.length }, (_, index) => index + 1));
  assert.ok(failure.observedUsage.telemetry.requests.some((request) => request.status === 'failed'));
  for (const text of hidden) {
    assert.equal(JSON.stringify(failure.observedUsage).includes(text), false);
    assert.equal(JSON.stringify(failure.observation.snapshot).includes(text), false);
  }
  assert.match(failure.observation.snapshot.spans[0].attributes['langfuse.observation.input'], /REDACTED/);
  assert.match(failure.observation.snapshot.spans.find((span) => span.attributes['langfuse.observation.type'] === 'tool')?.attributes['langfuse.observation.output'], /REDACTED/);
});

test('a recovered upstream request does not turn an incomplete bill into a priced one', { timeout: 60000 }, async (t) => {
  const { provider, gateway } = await setup(t, { gateway: { brokenRequests: [1] } });
  const result = await provider.generate(input('alice', 'recovered-telemetry-thread'));
  assert.ok(gateway.requests.length > result.usage.observedGenerationCount);
  assert.equal(result.usage.generationCount, gateway.requests.length);
  assert.equal(result.usage.accountingComplete, false);
  assert.equal(result.usage.estimatedCost, null);
  assert.equal(result.usage.priced, false);
  assert.ok(result.usage.observedCost > 0);
});

test('four real native owner processes keep causal headers and markers isolated', { timeout: 60000 }, async (t) => {
  const { provider, gateway } = await setup(t, { gateway: { delayMs: 20 } });
  const results = await Promise.all(['alice', 'bob', 'carol', 'dave'].map((owner) => provider.generate(input(owner, `${owner}-thread`))));
  assert.equal(provider.runtimeInfo().length, 4);
  assert.equal(new Set(provider.runtimeInfo().map((runtime) => runtime.pid)).size, 4);
  results.forEach((result, index) => { const own = ['alice', 'bob', 'carol', 'dave'][index]; assert.match(result.text, new RegExp(`OWNER_MARKER_${own}`)); for (const other of ['alice', 'bob', 'carol', 'dave'].filter((value) => value !== own)) assert.equal(result.text.includes(`OWNER_MARKER_${other}`), false); });
  assert.equal(new Set(results.map((result) => result.observation.traceId)).size, 4); assert.equal(gateway.requests.length, 8);
  for (const result of results) assert.ok(gateway.requests.filter((request) => request.traceparent.includes(result.observation.traceId)).length === 2);
});

test('native version recycling preserves history and never doubles an owner process', { timeout: 60000 }, async (t) => {
  const { provider } = await setup(t, { provider: { variants: { v1: { instructions: 'Read spec-writer first. Return markdown.' }, v2: { instructions: 'Read spec-writer first. Return markdown with rollback.' } } } });
  const first = await provider.generate(input('alice', 'thread-1', { variant: 'v1' })), oldPid = provider.runtimeInfo()[0].pid;
  const second = await provider.generate(input('alice', 'thread-1', { variant: 'v2', step: 'final' }));
  assert.equal(second.nativeThreadId, first.nativeThreadId); assert.notEqual(provider.runtimeInfo()[0].pid, oldPid); assert.equal(provider.runtimeInfo().length, 1); assert.equal(second.usage.variant, 'v2');
});

test('native production startup and unpriced usage fail without inventing zero costs', () => {
  if (process.platform !== 'linux' || process.getuid() !== 0) assert.throws(() => createNativeProvider({ dataDir: '/tmp/unused-native-test', upstreamBaseUrl: 'http://127.0.0.1/v1', gatewayApiKey: 'fixture-key', model: 'fixture' }), /requires a Linux parent/);
  const usage = priceUsage([{ inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, reasoningTokens: 0 }], null);
  assert.equal(usage.estimatedCost, null); assert.equal(usage.currency, null); assert.equal(usage.priced, false);
  assert.throws(() => priceUsage([{ inputTokens: NaN, outputTokens: 5, cachedInputTokens: 2, reasoningTokens: 0 }], pricing));
  assert.throws(() => priceUsage([], pricing));
  const go = priceUsage([{ inputTokens: 50, outputTokens: 22, cachedInputTokens: 0, reasoningTokens: 15, providerBilling: { source: 'opencode-go', cashCostUsd: 0, listCostUsd: 0.0000207, reportedAllowance: 0.00001242 } }], null);
  assert.equal(go.estimatedCost, 0); assert.equal(go.currency, 'USD'); assert.equal(go.pricingSource, 'provider-reported-go'); assert.equal(go.listCostUsd, 0.0000207); assert.equal(go.subscriptionAllocation, null);
  assert.equal(go.reportedAllowance, 0.00001242); assert.equal(go.allowanceUnit, 'provider-defined'); assert.equal(go.allowanceUsd, undefined);
});

test('fast scene changes the model per turn while keeping the same owner process', { timeout: 60000 }, async (t) => {
  const { provider, gateway } = await setup(t, { provider: { fastModel: 'native-fast-fixture', fastPricing: pricing } });
  await provider.generate(input('alice')); const pid = provider.runtimeInfo()[0].pid;
  const fast = await provider.generate(input('alice', 'thread-1', { step: 'final', scene: 'fast' }));
  assert.equal(provider.runtimeInfo()[0].pid, pid); assert.equal(fast.selectedModel, 'native-fast-fixture'); assert.equal(fast.usage.modelSource, 'fast-scene');
  assert.ok(gateway.requests.slice(-2).every((request) => request.body.model === 'native-fast-fixture'));
});

test('native HTTP fixed slots require durable exclusive leases, safe reset and trusted variants', { timeout: 60000 }, async (t) => {
  // Two model protocol responses deliberately take at least three seconds.
  // A valid native turn may exceed the old two-second polling assumption.
  const { provider, dataDir } = await setup(t, { gateway: { delayMs: 1500 }, provider: { observability: fixtureObservability('NATIVE_HTTP_BODY_SECRET_208') } });
  const secret = 'fixture-reset-capability-not-a-real-secret';
  const app = createApplication({ dataDir, provider, evalResetSecret: secret, allowDemoAccounts: true });
  await app.listen();
  const request = async (route, { method = 'GET', body, token, leaseId, reset = true, headers = {} } = {}) => {
    const response = await fetch(app.baseUrl + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(reset ? { 'x-eval-reset-secret': secret } : {}), ...(leaseId ? { 'x-eval-lease-id': leaseId } : {}), 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  try {
    assert.equal((await request('/health')).data.mode, 'native');
    const auth = await request('/auth/login', { method: 'POST', body: { username: 'eval_slot_01', password: 'local-demo' } });
    const token = auth.data.token;
    assert.equal((await request('/sessions', { token, method: 'POST', body: {} })).status, 409);
    const claims = await Promise.all(['lease-one', 'lease-two'].map((leaseId) => request('/eval/lease', { token, method: 'POST', body: { leaseId, ttlMs: 300000 } })));
    assert.equal(claims.filter((claim) => claim.status === 200).length, 1); assert.equal(claims.filter((claim) => claim.status === 409).length, 1);
    const leaseId = claims.find((claim) => claim.status === 200).data.leaseId;
    assert.equal((await request('/eval/reset-workspace', { token, leaseId, method: 'POST', body: {} })).status, 200);
    const session = await request('/sessions', { token, leaseId, method: 'POST', body: {} });
    const threadId = session.data.id;
    assert.equal((await request('/messages', { token, leaseId, method: 'POST', headers: { 'x-eval-agent-variant': 'unknown' }, body: { threadId, clientMessageId: 'native-http', text: 'Native test' } })).status, 400);
    const waitStarted = performance.now();
    assert.equal((await request('/messages', { token, leaseId, method: 'POST', headers: { 'x-eval-agent-variant': 'doc-architect@1.0.0' }, body: { threadId, clientMessageId: 'native-http', text: 'NATIVE_HTTP_BODY_SECRET_208' } })).status, 202);
    let state, task;
    const waitDeadline = waitStarted + 20000;
    while (performance.now() < waitDeadline) {
      const response = await request(`/state?threadId=${threadId}`, { token });
      assert.equal(response.status, 200);
      state = response.data;
      task = state.queue.jobs.find(job => job.id === 'native-http');
      if (task?.status === 'waiting') break;
      if (['failed', 'unconfirmed', 'cancelled'].includes(task?.status)) assert.fail(`Native HTTP task stopped before review: ${task.status} (${task.error?.code || 'unknown'})`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(performance.now() - waitStarted >= 2500, 'delayed protocol responses exercise a turn longer than the old polling window');
    assert.equal(task?.status, 'waiting', 'native turn must reach review within its bounded observation deadline'); assert.equal(state.session.turns[0].usage.variant, 'doc-architect@1.0.0'); assert.ok(state.session.turns[0].usage.estimatedCost > 0);
    assert.equal(state.session.turns[0].usage.generationCount, 2);
    assert.equal(JSON.stringify(state.session.turns[0].observation.snapshot).includes('NATIVE_HTTP_BODY_SECRET_208'), false);
    assert.match(state.session.turns[0].observation.snapshot.spans[0].attributes['langfuse.observation.input'], /REDACTED/);
    assert.equal((await request('/usage', { token })).data.total.currency, 'CNY');
    assert.equal((await request('/eval/reset-workspace', { token, leaseId, reset: false, method: 'POST', body: {} })).status, 403);
    assert.equal((await request('/eval/lease', { token, leaseId, method: 'DELETE' })).status, 200);
    assert.equal((await request('/eval/reset-workspace', { token, leaseId, method: 'POST', body: {} })).status, 409);
  } finally { await app.close(); }
});

test('production authentication refuses demo seeds and existing weak accounts without deleting data', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'native-auth-policy-'));
  const native = { mode: 'native', evidenceMode: 'live-model', generate: async () => { throw new Error('not used in authentication unit test'); }, close: async () => {} };
  const password = 'a-long-admin-password-for-auth-test';
  try {
    assert.throws(() => createApplication({ dataDir: directory, provider: native }), /preprovisioned administrator/);
    assert.throws(() => createApplication({ dataDir: directory, provider: native, allowDemoAccounts: true }), /only allowed.*protocol fixtures/);
    assert.throws(() => createApplication({ dataDir: directory, provider: native, accounts: [{ username: 'admin', role: 'admin', password: 'local-demo' }] }), /16..512/);
    const app = createApplication({ dataDir: directory, provider: native, accounts: [{ username: 'admin', role: 'admin', password }] });
    await app.listen();
    const login = (value) => fetch(app.baseUrl + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: value }) });
    assert.equal((await login('local-demo')).status, 401); assert.equal((await login(password)).status, 200);
    await app.close();
    const demoDirectory = path.join(directory, 'old-demo');
    const demo = createApplication({ dataDir: demoDirectory, provider: { generate: async () => {}, close: async () => {} } });
    await demo.close();
    assert.throws(() => createApplication({ dataDir: demoDirectory, provider: native, accounts: [{ username: 'admin', role: 'admin', password }] }), /existing demo-password/);
    // Replay remains able to read the same database; rejected native startup did not remove users.
    const reopened = createApplication({ dataDir: demoDirectory, provider: { generate: async () => {}, close: async () => {} } }); await reopened.listen();
    const response = await fetch(reopened.baseUrl + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alice', password: 'local-demo' }) });
    assert.equal(response.status, 200); await reopened.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('killing one actual native process leaves the other owner running and records uncertainty', { timeout: 60000 }, async (t) => {
  const { provider } = await setup(t, { gateway: { delayMs: 150 } });
  const alice = provider.generate(input('alice', 'a')), bob = provider.generate(input('bob', 'b'));
  const observed = Promise.allSettled([alice, bob]);
  let target;
  // Wait for the actual active turn; native startup can exceed one second on a busy CI host.
  const activeDeadline = performance.now() + 10000;
  while (performance.now() < activeDeadline) { target = provider.runtimeInfo().find((runtime) => runtime.ownerId === 'bob' && runtime.active); if (target) break; await new Promise((resolve) => setTimeout(resolve, 5)); }
  assert.ok(target?.pid);
  if (process.platform === 'linux' && process.getuid() === 0) await new Promise((resolve, reject) => { const child = spawn(process.execPath, ['-e', 'process.kill(Number(process.argv[1]),"SIGKILL")', String(target.pid)], { uid: target.uid, gid: target.uid, env: {}, stdio: 'ignore' }); child.on('error', reject); child.on('close', resolve); });
  else process.kill(target.pid, 'SIGKILL');
  const results = await observed;
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected'); assert.equal(results[1].reason.uncertain, true);
  assert.equal(provider.runtimeInfo().some((runtime) => runtime.ownerId === 'bob'), false);
});

test('Linux native snapshots deny another uid at the exact known path', { timeout: 60000, skip: process.platform !== 'linux' || process.getuid() !== 0 }, async (t) => {
  const { provider, dataDir } = await setup(t);
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  const attachment = { path: 'inputs/uploads/private.md', content: 'alice-private-source', sha256: sha('alice-private-source') };
  await provider.generate(input('alice', 'alice-thread', { attachments: [attachment] }));
  await provider.generate(input('bob', 'bob-thread'));
  const alice = provider.runtimeInfo().find((runtime) => runtime.ownerId === 'alice'), bob = provider.runtimeInfo().find((runtime) => runtime.ownerId === 'bob');
  const snapshot = path.join(dataDir, 'native', sha('alice').slice(0, 32), 'workspace', 'inputs', 'uploads', 'private.md');
  const stat = await lstat(snapshot); assert.equal(stat.uid, 0); assert.equal(stat.gid, alice.uid); assert.equal(stat.mode & 0o777, 0o440);
  assert.match(await readFile(`/proc/${alice.pid}/status`, 'utf8'), new RegExp(`^Uid:\\s+${alice.uid}\\s`, 'm'));
  const execute = async (uid, code) => promisify(execFile)(process.execPath, ['-e', code, snapshot, String(alice.pid)], { uid, gid: uid, env: {} });
  await execute(alice.uid, `const fs=require('node:fs'),a=require('node:assert/strict');a.ok(process.getgroups().every(g=>g===process.getgid()));a.equal(fs.readFileSync(process.argv[1],'utf8'),'alice-private-source');a.throws(()=>fs.writeFileSync(process.argv[1],'tamper'),{code:'EACCES'});const e=fs.readFileSync('/proc/'+process.argv[2]+'/environ','utf8');a.equal(e.includes('fixture-parent-key-no-real-credential'),false);a.equal(e.includes('AGENT_GATEWAY_KEY='),false);`);
  await execute(bob.uid, `const fs=require('node:fs'),a=require('node:assert/strict');a.throws(()=>fs.readFileSync(process.argv[1]),{code:'EACCES'});`);
});

test('stdin provisioning rotates credentials, revokes tokens and preserves user/session IDs', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'native-provision-'));
  const app = createApplication({ dataDir: directory, provider: { generate: async () => {}, close: async () => {} } });
  await app.listen();
  try {
    const post = async (route, body, token) => { const response = await fetch(app.baseUrl + route, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() }; };
    const before = await post('/auth/login', { username: 'alice', password: 'local-demo' });
    const session = await post('/sessions', {}, before.data.token);
    const password = 'rotated-long-test-password-from-stdin'; let output = '';
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/runtime-user.mjs', '--username', 'alice', '--role', 'user', '--data-dir', directory, '--replace'], { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; }); child.stdin.end(password); child.on('error', reject); child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(output)));
    });
    assert.equal(output.includes(password), false); assert.match(output, /Provisioned alice/);
    assert.equal((await fetch(app.baseUrl + '/auth/me', { headers: { authorization: `Bearer ${before.data.token}` } })).status, 401);
    const after = await post('/auth/login', { username: 'alice', password }); assert.equal(after.status, 200); assert.equal(after.data.user.id, before.data.user.id);
    const state = await fetch(app.baseUrl + `/state?threadId=${session.data.id}`, { headers: { authorization: `Bearer ${after.data.token}` } }); assert.equal(state.status, 200);
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('closing a native provider settles an active generation and stops its process', { timeout: 60000 }, async (t) => {
  const { provider } = await setup(t, { gateway: { delayMs: 200 } });
  const generation = provider.generate(input('alice'));
  const observed = generation.then(() => ({ completed: true }), (error) => ({ error }));
  for (let attempt = 0; attempt < 200 && !provider.runtimeInfo().some((runtime) => runtime.active); attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  const firstClose = provider.close(), secondClose = provider.close(); assert.equal(firstClose, secondClose); await firstClose;
  const outcome = await observed;
  assert.equal(outcome.completed, undefined); assert.equal(outcome.error.uncertain, true); assert.deepEqual(provider.runtimeInfo(), []);
});

test('fast caps preserve explicit model selection and stale descriptor hashes cannot dispatch', {timeout:60000},async(t)=>{
  const {provider,gateway}=await setup(t,{provider:{fastModel:'native-fast-fixture'}});
  await assert.rejects(provider.generate(input('alice','wrong',{expectedDescriptorHash:'0'.repeat(64)})),{code:'INVALID_VARIANT'});assert.equal(gateway.requests.length,0);
  const result=await provider.generate(input('alice','fast',{scene:'fast',selectedModel:'native-fixture-model'}));
  assert.equal(result.selectedModel,'native-fixture-model');assert.equal(result.usage.maxOutputTokens,2048);assert.equal(result.usage.modelSource,'selected-model/fast-cap');assert.ok(gateway.requests.every(r=>r.body.model==='native-fixture-model'&&r.body.max_output_tokens===2048));
});

test('native streaming redacts split credentials before every durable delta callback', {timeout:60000},async(t)=>{
  const token='fixture-parent-key-no-real-credential',answer=`# Safe\nBearer ${token}\nEnd`;
  const {provider}=await setup(t,{gateway:{answerText:answer,deltaFragments:[...answer]}});const deltas=[];
  await provider.generate(input('alice','redaction',{onDelta:delta=>deltas.push(delta)}));const text=deltas.map(d=>d.text).join('');assert.equal(text.includes(token),false);assert.match(text,/REDACTED/);
});

test('a stalled delta sink is bounded, cancelled and releases the owner runtime', {timeout:60000},async(t)=>{
  const {provider}=await setup(t,{provider:{deltaTimeoutMs:30}});let sinkSignal;
  await assert.rejects(provider.generate(input('alice','stalled',{onDelta:(delta,{signal})=>{sinkSignal=signal;return new Promise(()=>{});}})),{code:'DELTA_SINK_FAILED'});
  assert.equal(sinkSignal.aborted,true);assert.equal(provider.runtimeInfo().length,0);
  const recovered=await provider.generate(input('alice','recovered'));assert.match(recovered.text,/# Native/);
});

test('cancel during streaming prevents queued callbacks from crossing into another task', {timeout:60000},async(t)=>{
  const {provider}=await setup(t);const controller=new AbortController();const deltas=[];
  await assert.rejects(provider.generate(input('alice','cancelled',{signal:controller.signal,onDelta:delta=>{deltas.push(delta);controller.abort();}})),error=>error.uncertain===true);
  const count=deltas.length;await provider.generate(input('alice','next'));assert.equal(deltas.length,count);assert.ok(deltas.every(d=>d.threadId==='cancelled'));
});

test('stream queue overflow fails closed before oversized durable delivery', {timeout:60000},async(t)=>{
  const {provider}=await setup(t,{provider:{maxPendingDeltaBytes:1}});let called=false;
  await assert.rejects(provider.generate(input('alice','overflow',{onDelta:()=>{called=true;}})),{code:'DELTA_BACKPRESSURE_LIMIT'});
  assert.equal(called,false);assert.equal(provider.runtimeInfo().length,0);
});
