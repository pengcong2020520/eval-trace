import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { runEvaluation, taskUsage } from '../app/eval/runner.mjs';
import { validateDataset } from '../app/eval/dataset.mjs';
import { exampleCases } from '../app/eval/examples.mjs';
import { digest } from '../app/eval/validation.mjs';

test('runner drives actual application with exclusive slots and task-scoped evidence', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-runner-test-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() }); await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const dataset = Array.from({ length: 5 }, (_, i) => ({ ...exampleCases[0], id: `case-${i}` }));
  const result = await runEvaluation({ baseUrl: app.baseUrl, dataset, mode: 'fixture', slotPassword: 'local-demo', repeat: 2, k: 2 });
  assert.equal(result.sampleCount, 10); assert.equal(result.passed, 10); assert.equal(result.failed, 0);
  assert.equal(result.totalCost, 0); assert.ok(result.p95LatencyMs >= 0);
  assert.equal(new Set(result.results.flatMap((r) => r.trials.map((t) => t.trialId))).size, 10);
  assert.ok(result.results.every((r) => r.passHatK === null));
});

test('fixture HTTP receipts populate native request and efficiency summaries from explicit telemetry', async () => {
  // Protocol arithmetic only; this does not claim a live model sample.
  let taskId, confirmed = false;
  const output = '# Fixture\n500 SHA-256 二期 待确认';
  const hidden = { prompt: 'PROMPT_TEXT_NOT_FOR_REPORT_485', instructions: 'INSTRUCTIONS_TEXT_NOT_FOR_REPORT_486', tool: 'TOOL_TEXT_NOT_FOR_REPORT_487' };
  const composition = { instructions: { characters: 33, items: 1 }, tools: { characters: 90, items: 2 }, input: { 'message:user': { characters: 120, items: 1 } } };
  const requests = [5, 10].map((ttftMs, index) => ({ requestIndex: index + 1, status: 'completed', ttftMs, elapsedMs: ttftMs + 20,
    composition: { ...composition, instructions: { ...composition.instructions, body: hidden.instructions }, tools: { ...composition.tools, body: hidden.tool } }, rawRequestText: hidden.prompt }));
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname, body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (route === '/health') data = { mode: 'replay' };
    else if (route === '/auth/login') data = { token: 'fixture-token' };
    else if (route === '/sessions') data = { id: 'fixture-thread' };
    else if (route === '/messages') { taskId = body.clientMessageId; data = { taskId }; }
    else if (route === '/tasks/confirm') { confirmed = true; data = { accepted: true }; }
    else if (route === '/state') data = { session: { turns: [{ taskId, elapsedMs: 12, tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, reasoningTokens: 3, estimatedCost: .01, currency: 'CNY',
        source: 'native-protocol-fixture', generationCount: 2, telemetry: { requests } } }] },
      queue: { jobs: [{ id: taskId, status: confirmed ? 'completed' : 'waiting', text: output, artifacts: confirmed ? [{ path: 'outputs/fixture.md', sha256: digest(output) }] : [] }] } };
    else if (route === '/workspace/read') data = { content: output, sha256: digest(output) };
    else data = { accepted: true };
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  };
  const report = await runEvaluation({ baseUrl: 'http://protocol-fixture.invalid', dataset: [{ ...exampleCases[0], prompt: hidden.prompt }], mode: 'fixture', slotPassword: 'local-demo', fetchImpl });
  assert.equal(report.nativeModelApiCalls, 2);
  assert.equal(report.modelApiCalls, 2);
  assert.deepEqual(report.nativeModelApiCallsReasonCodes, []);
  assert.equal(report.latencySummary.ttftMs.p50, 5);
  assert.equal(report.latencySummary.ttftMs.p95, 10);
  assert.equal(report.latencySummary.stepExecutionMs.p99, 12);
  assert.equal(report.tokenEfficiency.cacheHitRate, .2);
  assert.equal(report.tokenEfficiency.reasoningShare, .6);
  assert.deepEqual(report.tokenEfficiency.firstRequestComposition, composition);
  for (const text of Object.values(hidden)) assert.equal(JSON.stringify(report).includes(text), false);
});

test('live handshake claims/reset/releases a server lease and rejects protocol usage', async () => {
  const calls = [], output = '# Fixture\n500 SHA-256 二期 待确认';
  let taskId, confirmed = false;
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname, body = options.body ? JSON.parse(options.body) : {};
    calls.push({ route, method: options.method || 'GET', headers: options.headers, body });
    let data;
    if (route === '/health') data = { mode: 'native', capabilities: { evalLease: true, evalReset: true } };
    else if (route === '/auth/login') data = { token: 'protocol-auth-token' };
    else {
      assert.equal(options.headers['x-eval-lease-id']?.length, 36);
      assert.equal(options.headers['x-eval-reset-secret'], 'protocol-reset-secret');
      assert.equal(options.headers['x-eval-agent-variant'], 'fixture-variant');
      if (route === '/eval/lease') data = { leaseId: body.leaseId, expiresAt: Date.now() + 60000 };
      else if (route === '/eval/reset-workspace') data = { reset: true };
      else if (route === '/sessions') data = { id: 'protocol-thread' };
      else if (route === '/messages') { taskId = body.clientMessageId; data = { taskId }; }
      else if (route === '/tasks/confirm') { confirmed = true; data = { accepted: true }; }
      else if (route === '/state') data = { session: { turns: [{ taskId, elapsedMs: 1, tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY', source: 'native-protocol-fixture', variant: 'fixture-variant' } }] },
        queue: { jobs: [{ id: taskId, status: confirmed ? 'completed' : 'waiting', text: output, artifacts: confirmed ? [{ path: 'outputs/fixture.md', sha256: digest(output) }] : [] }] } };
      else if (route === '/workspace/read') data = { content: output, sha256: digest(output) };
      else data = { accepted: true };
    }
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  };
  const dataset = exampleCases.map((r) => ({ ...r, source: 'human-reviewed', review: { source: 'human-review', reviewerId: 'protocol-review-fixture', reviewedAt: '2026-12-01T00:00:00Z' } }));
  const result = await runEvaluation({ baseUrl: 'http://protocol-fixture.invalid', dataset, mode: 'live', slotPassword: 'test-password', resetSecret: 'protocol-reset-secret', variant: 'fixture-variant', fetchImpl });
  assert.equal(result.passed, 0); assert.equal(result.liveEvidenceComplete, false);
  assert.deepEqual(result.results[0].trials[0].failures, ['EVAL_LIVE_USAGE_REQUIRED']);
  assert.ok(calls.find((c) => c.route === '/eval/lease' && c.method === 'POST'));
  assert.ok(calls.find((c) => c.route === '/eval/lease' && c.method === 'DELETE'));
});
test('usage ignores other tasks and refuses unpriced or mixed-currency trials', () => {
  const usage = (taskId, value, currency = 'CNY') => ({ taskId, usage: { estimatedCost: value, currency, inputTokens: 10, outputTokens: 20, source: 'handwritten-protocol-fixture' } });
  assert.equal(taskUsage([usage('other', 200), usage('this', .2), usage('this', .3)], 'this').estimatedCost, .5);
  assert.throws(() => taskUsage([usage('this', null)], 'this')); assert.throws(() => taskUsage([usage('this', .2), usage('this', .3, 'USD')], 'this'));
  assert.throws(() => taskUsage([usage('this', .2)], 'this', { requireLive: true }));
  assert.throws(() => taskUsage([{ taskId: 'this', usage: { ...usage('this', .2).usage, accountingComplete: false } }], 'this'), { code: 'EVAL_COST_INCOMPLETE' });
});
test('empty, duplicate and malformed datasets never enter the evaluator', () => {
  assert.throws(() => validateDataset([])); assert.throws(() => validateDataset([exampleCases[0], exampleCases[0]]));
  assert.throws(() => validateDataset([{ ...exampleCases[0], l1Assertions: { unknown: true } }]));
  assert.throws(() => validateDataset(exampleCases, { mode: 'live' }));
});
