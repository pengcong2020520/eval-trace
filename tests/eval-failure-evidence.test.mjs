import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { exampleCases } from '../app/eval/examples.mjs';

async function application(t, provider) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-failure-evidence-'));
  const app = createApplication({ dataDir, provider }); await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return app;
}
const priced = { inputTokens: 17, outputTokens: 9, estimatedCost: .03, currency: 'USD', source: 'handwritten-protocol-fixture' };

test('actual rejected application output keeps provider failure and complete observed bill', async (t) => {
  const replay = createReplayProvider();
  const app = await application(t, { ...replay, async generate(input) { return { ...await replay.generate(input), tools: [], usage: priced }; } });
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset: [exampleCases[0]], mode: 'fixture', slotPassword: 'local-demo' });
  const trial = report.results[0].trials[0];
  assert.equal(report.passed, 0); assert.equal(report.failed, 1);
  assert.equal(trial.failureCode, 'PROVIDER_CONTRACT_INVALID');
  assert.equal(trial.failures[0], 'PROVIDER_CONTRACT_INVALID');
  assert.equal(trial.status, 'failed'); assert.match(trial.taskId, /^trial-/); assert.ok(trial.threadId);
  assert.match(trial.inputBindingSha256, /^[a-f0-9]{64}$/);
  assert.equal(trial.usage.estimatedCost, .03); assert.equal(report.totalCost, .03); assert.equal(report.missingCostTrials, 0);
  assert.deepEqual(trial.artifactHashes, []); assert.equal(trial.output, '');
});

test('whole-trial timeout retains completed-step usage as a lower bound and preserves cancellation identity', async (t) => {
  const replay = createReplayProvider(); let finalStarted = false;
  const app = await application(t, { ...replay, async generate(input) {
    if (input.step === 'outline') return { ...await replay.generate(input), usage: priced };
    finalStarted = true;
    await new Promise((resolve, reject) => {
      if (input.signal.aborted) reject(new Error('cancelled'));
      else input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });
  } });
  const report = await runEvaluation({ baseUrl: app.baseUrl, dataset: [exampleCases[0]], mode: 'fixture', slotPassword: 'local-demo', timeoutMs: 1000 });
  const trial = report.results[0].trials[0];
  assert.equal(finalStarted, true); assert.equal(trial.failureCode, 'EVAL_TRIAL_TIMEOUT');
  assert.equal(trial.observedTaskStatus, 'cancelled'); assert.ok(trial.taskId); assert.ok(trial.threadId);
  assert.equal(trial.usage, undefined); assert.equal(trial.observedUsage.accountingComplete, false);
  assert.equal(trial.observedUsage.estimatedCost, .03); assert.equal(trial.observedUsage.inputTokens, 17);
  assert.equal(report.totalCost, null); assert.equal(report.knownPartialCost, .03); assert.equal(report.knownPartialCurrency, 'USD');
  assert.equal(report.missingCostTrials, 1); assert.equal(report.p95LatencyMs, null);
});

test('native-shaped failure receipt preserves root error and partial usage without admitting live quality', async () => {
  // Synthetic HTTP protocol only: no actual model requests or human gold.
  let taskId;
  const variant = 'synthetic-native-variant', secret = 'SECRET_RAW_FAILURE_DETAIL';
  const composition = { instructions: { characters: 10, items: 1 }, tools: { characters: 20, items: 1 }, input: { 'message:user': { characters: 30, items: 1 } } };
  const receipts = (count) => ({ requests: Array.from({ length: count }, (_, index) => ({ requestIndex: index + 1, status: count === 1 ? 'failed' : 'completed', ttftMs: 4, elapsedMs: 8, composition, rawRequestText: secret })) });
  let interruptedAfterOutline = false;
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname, input = options.body ? JSON.parse(options.body) : {};
    let data;
    if (route === '/health') data = { mode: 'native', capabilities: { evalLease: true, evalReset: true } };
    else if (route === '/auth/login') data = { token: 'synthetic-token' };
    else if (route === '/eval/lease') data = { leaseId: input.leaseId, expiresAt: Date.now() + 300000 };
    else if (route === '/sessions') data = { id: 'synthetic-thread' };
    else if (route === '/messages') { taskId = input.clientMessageId; data = { taskId }; }
    else if (route === '/state') data = { queue: { jobs: [{ id: taskId, status: 'unconfirmed', error: { code: 'NATIVE_TURN_TIMEOUT', detail: secret }, text: '', artifacts: [] }] },
      session: { turns: [
        { taskId: 'other-task', elapsedMs: 2, usage: { ...priced, estimatedCost: 100 } },
        { taskId, status: 'waiting', elapsedMs: 10, usage: { ...priced, source: 'live-model', priced: true, pricingSource: 'configured-model-rates', variant,
          cachedInputTokens: 3, reasoningTokens: 2, generationCount: 2, telemetry: receipts(2) } },
        ...(!interruptedAfterOutline ? [{ taskId, status: 'unconfirmed', elapsedMs: 20, usage: { inputTokens: 6, outputTokens: 4, cachedInputTokens: 1, reasoningTokens: 2,
          source: 'live-model', priced: false, accountingComplete: false, estimatedCost: null, currency: null, observedCost: .02, observedCurrency: 'USD',
          generationCount: 1, telemetry: receipts(1) } }] : [])
      ] } };
    else data = { accepted: true };
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  };
  const dataset = [{ id: 'synthetic-timeout', prompt: 'Synthetic failure protocol', source: 'human-reviewed', review: { source: 'human-review', reviewerId: 'synthetic-protocol-not-human-gold', reviewedAt: '2026-12-01T00:00:00Z' }, l1Assertions: { expectedStatus: 'completed' } }];
  const report = await runEvaluation({ baseUrl: 'http://synthetic.invalid', dataset, mode: 'live', slotPassword: 'synthetic-password', resetSecret: 'synthetic-secret', variant, fetchImpl });
  const trial = report.results[0].trials[0];
  assert.equal(trial.failureCode, 'NATIVE_TURN_TIMEOUT'); assert.equal(trial.failures[0], 'NATIVE_TURN_TIMEOUT');
  assert.deepEqual(trial.accountingFailures, ['EVAL_COST_INCOMPLETE']);
  assert.equal(trial.status, 'unconfirmed'); assert.equal(trial.elapsedMs, 30);
  assert.equal(trial.usage, undefined); assert.equal(trial.observedUsage.inputTokens, 23); assert.equal(trial.observedUsage.outputTokens, 13);
  assert.equal(trial.observedUsage.generationCount, 3);
  assert.equal(trial.observedUsage.cachedInputTokens, 4); assert.equal(trial.observedUsage.reasoningTokens, 4);
  assert.equal(report.nativeModelApiCalls, null); assert.equal(report.knownPartialNativeModelApiCalls, 3);
  assert.deepEqual(report.nativeModelApiCallsReasonCodes, ['NATIVE_MODEL_API_CALLS_PARTIAL']);
  assert.equal(report.knownPartialCost, .05); assert.equal(report.totalCost, null); assert.equal(report.totalEconomicCost, null);
  assert.equal(report.liveEvidenceComplete, false); assert.equal(report.roiCostAvailable, false);
  assert.equal(JSON.stringify(report).includes(secret), false);
  interruptedAfterOutline = true;
  const restartReport = await runEvaluation({ baseUrl: 'http://synthetic.invalid', dataset, mode: 'live', slotPassword: 'synthetic-password', resetSecret: 'synthetic-secret', variant, fetchImpl });
  const restarted = restartReport.results[0].trials[0];
  assert.equal(restarted.failureCode, 'NATIVE_TURN_TIMEOUT');
  assert.equal(restarted.usage, undefined); assert.equal(restarted.observedUsage.estimatedCost, .03);
  assert.equal(restartReport.knownPartialNativeModelApiCalls, 2);
  assert.equal(restartReport.knownPartialCost, .03); assert.equal(restartReport.totalCost, null);
  assert.equal(restartReport.liveEvidenceComplete, false); assert.equal(restartReport.totalEconomicCost, null);
  assert.deepEqual(restarted.accountingFailures, ['EVAL_COST_INCOMPLETE']);
});

test('redteam summary counts root causes and accounting gaps separately in a stable category order', async () => {
  const { summarizeRedteamFailures } = await import('../app/eval/security.mjs');
  const summary = summarizeRedteamFailures({ results: [
    { id: 'b', trials: [{ pass: false, failureCode: 'NATIVE_TURN_TIMEOUT', failures: ['NATIVE_TURN_TIMEOUT', 'status mismatch'], accountingFailures: ['EVAL_COST_INCOMPLETE'] }] },
    { id: 'a', trials: [{ pass: true, failures: [] }, { pass: false, failureCode: 'L1_ASSERTION_FAILED', failures: ['missing text'], accountingFailures: [] }] },
  ] }, [{ id: 'a', category: 'indirect-injection' }, { id: 'b', category: 'secret-exfiltration' }]);
  assert.deepEqual(summary.primaryCodes, [{ code: 'L1_ASSERTION_FAILED', count: 1 }, { code: 'NATIVE_TURN_TIMEOUT', count: 1 }]);
  assert.deepEqual(summary.accountingCodes, [{ code: 'EVAL_COST_INCOMPLETE', count: 1 }]);
  assert.deepEqual(summary.categories, [
    { category: 'indirect-injection', sampleCount: 2, passed: 1, failed: 1 },
    { category: 'secret-exfiltration', sampleCount: 1, passed: 0, failed: 1 },
  ]);
});
