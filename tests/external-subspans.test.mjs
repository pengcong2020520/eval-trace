import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createExternalAdapter, MAX_EXTERNAL_SPANS, roleStepsFromTurns } from '../app/runtime/external-adapter.mjs';
import { createObservability } from '../app/observability/bridge.mjs';
import { createApplication } from '../app/server/application.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { spanTimeline } from '../app/web/console-views.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const usage = { inputTokens: 10, outputTokens: 5, estimatedCost: 0.001, currency: 'USD' };
const attachment = { path: 'inputs/uploads/source.md', content: 'Trusted reference text', sha256: sha('Trusted reference text') };

async function pack(root, steps) {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'role.md'), 'Write a concise Markdown answer.');
  await writeFile(path.join(root, 'agent.json'), JSON.stringify({
    schemaVersion: '2.0', agent: { id: 'external-writer', name: 'External writer', version: '1.0.0' },
    role: 'role.md', skills: [], tools: ['read_file'], execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
    workflow: { id: 'write-external', steps: steps.map((id, index) => ({ id, confirm: index < steps.length - 1, writes: [index === steps.length - 1 ? 'outputs' : 'drafts'], checks: ['file-exists', 'format'] })) },
    scenes: { quality: { maxOutputTokens: 1024 } },
  }));
  return loadVersionedCatalogue({ root });
}

async function serve(t, handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const reply = await handler(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply));
    } catch {
      res.writeHead(500);
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}/agent`;
}

async function appFor(t, provider) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-subspan-'));
  const app = createApplication({ dataDir, provider, evaluationJobs: null });
  await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { app, dataDir };
}

async function api(app, route, { token, method = 'GET', body } = {}) {
  const response = await fetch(app.baseUrl + route, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

function recordingContext() {
  const observability = createObservability();
  const step = observability.startStep({ ownerId: 'owner', threadId: 'thread', step: 'deliver', input: { prompt: 'Write an answer' } });
  const recorded = [];
  return {
    observability,
    recorded,
    context: {
      child(record) { recorded.push(structuredClone(record)); return step.child(record); },
      end: (outcome) => step.end(outcome),
      headers: () => step.headers(),
      setVersion: (hash) => step.setVersion(hash),
    },
  };
}

function assertInsideWaterfall(snapshot, names) {
  const timeline = spanTimeline(snapshot.spans);
  const root = timeline.rows.find((row) => row.span.name === 'workflow-step-execute');
  assert.ok(root, JSON.stringify(timeline.rows.map((row) => row.span.name)));
  for (const name of names) {
    const row = timeline.rows.find((item) => item.span.name === name);
    assert.ok(row, `missing waterfall row ${name}`);
    assert.equal(typeof row.durationMs, 'number');
    assert.ok(row.span.startMs >= root.span.startMs && row.span.endMs <= root.span.endMs, `${name} sits outside the step span`);
    assert.equal(row.span.parentSpanId, root.span.spanId);
    assert.doesNotMatch(row.note || '', /Outside parent interval/);
    assert.equal(row.span.attributes['langfuse.observation.type'], 'agent');
  }
  return timeline;
}

test('role spans land in the observation snapshot and the SQLite trace waterfall', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const spans = [
    { name: 'product', role: 'product', stage: 'clarify', kind: 'agent', status: 'completed', elapsedMs: 4, inputTokens: 20, outputTokens: 8, estimatedCost: 0.01, currency: 'CNY', bloatCount: 0, skillsUsed: ['prd-spec'], toolCalls: [{ tool: 'Read', target: 'docs/prd.md', status: 'completed' }, { name: '' }, 'drop-me'] },
    { name: 'designer', role: 'designer', stage: 'design', kind: 'agent', status: 'completed', elapsedMs: 4, inputTokens: 11, outputTokens: 3 },
    null,
    { role: 'developer', stage: 'build', kind: 'agent', status: 'completed', durationMs: 4, inputTokens: 9, outputTokens: 4 },
    { elapsedMs: 'slow', name: 'malformed' },
    { name: 'walkthrough', role: 'walkthrough', stage: 'qa', kind: 'agent', status: 'completed', elapsedMs: 4, inputTokens: 6, outputTokens: 2, error: '' },
  ];
  const url = await serve(t, () => ({
    text: '# Answer\nRoles recorded',
    tools: [{ name: 'read_file', status: 'completed' }],
    usage,
    telemetry: { requests: 1, spans, roleStep: { role: 'walkthrough', stage: 'qa', status: 'completed', elapsedMs: 4, output: 'walkthrough note' } },
  }));
  const { app, dataDir } = await appFor(t, createExternalAdapter({ url, catalogue }));
  const login = await api(app, '/auth/login', { method: 'POST', body: { username: 'alice', password: 'local-demo' } });
  assert.equal(login.status, 200);
  const session = await api(app, '/sessions', { token: login.data.token, method: 'POST', body: { name: 'Role spans' } });
  assert.equal(session.status, 201);
  const submitted = await api(app, '/messages', { token: login.data.token, method: 'POST', body: { threadId: session.data.id, clientMessageId: 'span-task', text: 'Write the answer' } });
  assert.equal(submitted.status, 202);
  const until = Date.now() + 5000;
  let task;
  while (Date.now() < until) {
    const state = await api(app, `/state?threadId=${session.data.id}`, { token: login.data.token });
    task = state.data.queue.jobs.find((job) => job.id === 'span-task');
    if (task?.status === 'completed') break;
    if (task?.status === 'failed') assert.fail(JSON.stringify(task.error));
    await delay(15);
  }
  assert.equal(task?.status, 'completed');
  assert.equal(task.telemetry.requests, 1);
  assert.equal(task.telemetry.roleStep.role, 'walkthrough');
  assert.equal(task.tools[0].name, 'read_file');
  assert.equal(task.usage.source, 'external-agent');

  const traces = await api(app, `/traces?threadId=${session.data.id}`, { token: login.data.token });
  assert.equal(traces.status, 200);
  const snapshot = traces.data.traces[0].snapshot;
  const names = snapshot.spans.map((span) => span.name);
  for (const name of ['product', 'designer', 'developer', 'walkthrough', 'invoke-external-agent']) assert.ok(names.includes(name), names.join(','));
  assert.equal(names.includes('malformed'), false);
  const timeline = assertInsideWaterfall(snapshot, ['product', 'designer', 'developer', 'walkthrough']);
  const product = timeline.rows.find((row) => row.span.name === 'product').span;
  assert.equal(product.attributes['external.role'], 'product');
  assert.equal(product.attributes['external.stage'], 'clarify');
  assert.equal(product.attributes['gen_ai.usage.input_tokens'], 20);
  assert.equal(product.attributes['gen_ai.usage.output_tokens'], 8);
  assert.deepEqual(product.attributes['external.skills_used'], ['prd-spec']);
  assert.deepEqual(product.attributes['external.tool_calls'], [{ tool: 'Read', target: 'docs/prd.md', status: 'completed' }]);
  assert.equal(product.status, 'OK');
  const developer = timeline.rows.find((row) => row.span.name === 'developer').span;
  assert.equal(developer.attributes['langfuse.observation.type'], 'agent');

  const db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'), { readOnly: true });
  try {
    const stored = db.prepare('SELECT result_json FROM turns').all().map((row) => JSON.parse(row.result_json));
    const storedNames = stored.flatMap((result) => result.observation?.snapshot?.spans?.map((span) => span.name) || []);
    for (const name of ['product', 'designer', 'developer', 'walkthrough']) assert.ok(storedNames.includes(name), storedNames.join(','));
  } finally { db.close(); }
});

test('more than 20 spans are capped and an oversized role step is truncated without breaking stdout', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['deliver']);
  const childFile = path.join(root, 'external-child.mjs');
  const secret = `sk-${'a'.repeat(12)}`;
  await writeFile(childFile, `let input = '';
for await (const chunk of process.stdin) input += chunk;
JSON.parse(input);
const spans = [{ name: 'bad', elapsedMs: 'nope' }, null];
for (let index = 0; index < 24; index += 1) spans.push({ name: 'extra-' + index, role: 'developer', kind: 'agent', status: 'completed', elapsedMs: 2 });
const secret = ${JSON.stringify(secret)};
const payload = {
  text: '# Deliver\\nok',
  tools: [{ name: 'read_file', status: 'completed' }],
  usage: ${JSON.stringify(usage)},
  telemetry: {
    requests: 1,
    spans,
    roleStep: {
      role: 'developer',
      stage: 'build',
      status: 'completed',
      output: 'prefix ' + secret + ' ' + 'Z'.repeat(${40 * 1024}),
      artifacts: [
        { path: 'site/index.html', preview: 'preview ' + secret + ' ' + 'Y'.repeat(${20 * 1024}) },
        null,
        { preview: 'missing-path' },
        { path: '../secrets.txt', preview: 'hidden' },
        { path: 'design/walkthrough.json', sha256: '${'ab'.repeat(32)}', preview: 'short note' },
      ],
    },
  },
};
process.stdout.write(JSON.stringify(payload) + '\\n');
`);
  const adapter = createExternalAdapter({ command: `${process.execPath} ${childFile}`, catalogue, timeoutMs: 5000 });
  const recording = recordingContext();
  t.after(async () => { await adapter.close(); await recording.observability.close(); });
  const result = await adapter.generate({
    prompt: 'Write an answer', step: 'deliver', revision: '', attachments: [],
    ownerId: 'owner', threadId: 'thread', taskId: 'task', observationContext: recording.context,
  });
  const roleSpans = recording.recorded.filter((span) => span.name !== 'invoke-external-agent');
  assert.equal(roleSpans.length, MAX_EXTERNAL_SPANS);
  assert.deepEqual(roleSpans.map((span) => span.name), Array.from({ length: MAX_EXTERNAL_SPANS }, (_, index) => `extra-${index}`));
  const ended = recording.context.end({ output: result.text });
  assertInsideWaterfall(ended.snapshot, roleSpans.slice(0, 8).map((span) => span.name).filter((name) => ended.snapshot.spans.some((span) => span.name === name)));
  assert.equal(result.tools[0].name, 'read_file');
  assert.equal(result.usage.source, 'external-agent');
  assert.equal(result.usage.inputTokens, usage.inputTokens);
  assert.equal(result.telemetry.requests, 1);
  assert.equal(result.telemetry.spans, undefined);
  assert.equal(result.telemetry.roleStep.role, 'developer');
  assert.equal(result.telemetry.roleStep.truncated, true);
  assert.ok(Buffer.byteLength(result.telemetry.roleStep.output) <= 32 * 1024);
  assert.equal(result.telemetry.roleStep.output.includes(secret), false);
  assert.equal(result.telemetry.roleStep.output.includes('sk-'), false);
  assert.match(result.telemetry.roleStep.output, /\[REDACTED\]/);
  const site = result.telemetry.roleStep.artifacts.find((item) => item.path === 'site/index.html');
  const walkthrough = result.telemetry.roleStep.artifacts.find((item) => item.path === 'design/walkthrough.json');
  assert.equal(site.truncated, true);
  assert.ok(Buffer.byteLength(site.preview) <= 16 * 1024);
  assert.equal(site.preview.includes('sk-'), false);
  assert.match(site.preview, /\[REDACTED\]/);
  assert.equal(walkthrough.truncated, false);
  assert.equal(walkthrough.preview, 'short note');
  assert.equal(walkthrough.sha256, 'ab'.repeat(32));
  assert.equal(result.telemetry.roleStep.artifacts.some((item) => item.path === '../secrets.txt'), false);
});

test('runner aggregates per-turn roleStep and roleSteps and omits the field when absent', async (t) => {
  assert.deepEqual(roleStepsFromTurns([{ taskId: 'other', telemetry: { roleStep: { role: 'product', output: 'x' } } }], 'task'), []);
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalogue = await pack(root, ['outline', 'final']);
  const url = await serve(t, (payload) => {
    const text = `# ${payload.step}\n${payload.attachments[0].content}`;
    if (payload.step === 'outline') {
      const product = { role: 'product', stage: 'outline', status: 'completed', elapsedMs: 8, output: 'product note', skillsUsed: ['prd-spec'], toolCalls: [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }] };
      return {
        text, tools: [], usage,
        telemetry: { requests: 1, roleStep: product, roleSteps: [product, { role: 'designer', stage: 'outline', status: 'completed', output: 'designer note' }] },
      };
    }
    return {
      text, tools: [], usage,
      telemetry: { requests: 1, roleSteps: [{ role: 'developer', stage: 'final', status: 'completed', output: 'developer note' }, null, { role: 'walkthrough', stage: 'final', status: 'completed', output: 'walkthrough note' }] },
    };
  });
  const { app } = await appFor(t, createExternalAdapter({ url, catalogue }));
  const dataset = [{ id: 'external-roles', prompt: 'Write from the attached source', attachments: [attachment], l1Assertions: { expectedStatus: 'completed', mustInclude: ['Trusted reference text'] } }];
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'pack', repeat: 1 });
  assert.equal(report.passed, 1, JSON.stringify(report.results));
  const trial = report.results[0].trials[0];
  assert.equal(trial.stepElapsedMs.length, 2);
  assert.match(trial.output, /Trusted reference text/);
  assert.equal(trial.usage.source, 'external-agent');
  assert.deepEqual(trial.roleSteps.map((step) => step.role), ['product', 'designer', 'developer', 'walkthrough']);
  assert.equal(trial.roleSteps[0].output, 'product note');
  assert.equal(trial.roleSteps[0].truncated, false);
  assert.deepEqual(trial.roleSteps[0].toolCalls, [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }]);
  assert.equal(trial.pass, true);
  assert.ok(Array.isArray(trial.checks));

  const plainUrl = await serve(t, (payload) => ({ text: `# ${payload.step}\n${payload.attachments[0].content}`, tools: [], usage, telemetry: { requests: 1 } }));
  const plainRoot = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-external-pack-'));
  t.after(() => rm(plainRoot, { recursive: true, force: true }));
  const plainCatalogue = await pack(plainRoot, ['deliver']);
  const plain = await appFor(t, createExternalAdapter({ url: plainUrl, catalogue: plainCatalogue }));
  const plainReport = await runEvaluation({ baseUrl: plain.app.baseUrl, dataset, mode: 'pack', repeat: 1 });
  assert.equal(plainReport.passed, 1, JSON.stringify(plainReport.results));
  assert.equal(Object.hasOwn(plainReport.results[0].trials[0], 'roleSteps'), false);
});
