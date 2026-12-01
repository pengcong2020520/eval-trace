import test from 'node:test';
import assert from 'node:assert/strict';
import { createBinaryJudge } from '../app/eval/judge.mjs';
import { GO_BASE_URL, GO_CATALOG_URL, revisionContext, judgeSessionId, modelCatalogEntry } from '../app/eval/revision-evidence.mjs';
import { digest } from '../app/eval/validation.mjs';
import { taskUsage } from '../app/eval/runner.mjs';
import { exampleRubric } from '../app/eval/examples.mjs';
import { spawnSync } from 'node:child_process';

const model = 'deepseek-v4.1-flash', modelRevision = 'deepseek/deepseek-v4.1-flash-1017';
const entry = { id: model, canonical_id: modelRevision, release_date: '2026-10-17', last_updated: '2026-10-17' };
const config = { baseUrl: GO_BASE_URL, apiKey: 'protocol-key', model, modelRevision, revisionPolicy: 'catalog-attested' };
const pair = { input: 'Reviewed source facts', candidateOutput: 'valid candidate', baselineOutput: 'bad baseline', rubric: exampleRubric };
function transport({ drift = false, badModel = false } = {}) {
  const calls = []; let catalogCount = 0, modelCount = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts }); let response;
    if (url.endsWith('/models')) {
      catalogCount++;
      response = { data: [{ ...entry, ...(drift && catalogCount === 2 ? { last_updated: '2026-10-18' } : {}), created: catalogCount, account: 'not attestation metadata' }] };
    } else {
      modelCount++; const prompt = JSON.parse(JSON.parse(opts.body).messages[0].content);
      response = { id: `protocol-model-${modelCount}`, model: badModel ? 'different-model' : model,
        choices: [{ message: { content: JSON.stringify({ A: { pass: prompt.A.includes('valid'), evidenceQuotes: [prompt.A] }, B: { pass: prompt.B.includes('valid'), evidenceQuotes: [prompt.B] } }) } }] };
    }
    return new Response(JSON.stringify(response), { headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
}
test('Go catalog policy records fresh four-field proof without fabricating response revision', async () => {
  const mock = transport(); const result = await createBinaryJudge(config, mock).evaluatePair(pair);
  assert.deepEqual(mock.calls.map((c) => c.url), [GO_CATALOG_URL, GO_BASE_URL + '/chat/completions', GO_BASE_URL + '/chat/completions', GO_CATALOG_URL]);
  const evidence = result.revisionEvidence;
  assert.equal(evidence.kind, 'catalog-attested'); assert.deepEqual(evidence.before.entry, entry);
  assert.equal(evidence.before.digest, digest(entry)); assert.equal(evidence.before.digest, evidence.after.digest);
  assert.equal('responses' in evidence, false); assert.equal('created' in evidence.before.entry, false);
  for (const call of mock.calls) {
    assert.equal(call.opts.headers['user-agent'], 'eval-trace/0.2.0');
    assert.equal(call.opts.headers['x-opencode-session'], judgeSessionId(exampleRubric, pair.input));
    assert.equal(call.opts.redirect, 'error');
  }
  assert.equal(mock.calls[0].opts.headers.authorization, undefined);
  assert.notEqual(judgeSessionId(exampleRubric, pair.input), judgeSessionId(exampleRubric, pair.input + ' changed'));
  const python = spawnSync('python3', ['-c', "import importlib.util,json,sys; s=importlib.util.spec_from_file_location('c','app/eval/dspy-opt/compile_skill.py'); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); p=json.load(sys.stdin); m.validate_revision_evidence(p['evidence'],p['model'],p['revision'],'catalog-attested',p['context'],[]); print(m.digest(p['evidence']['before']['entry']))"],
    { input: JSON.stringify({ evidence, model, revision: modelRevision, context: revisionContext(config) }), encoding: 'utf8' });
  assert.equal(python.status, 0, python.stderr); assert.equal(python.stdout.trim(), evidence.before.digest);
});
test('Go catalog drift and model aliases that do not match the response fail closed', async () => {
  await assert.rejects(createBinaryJudge(config, transport({ drift: true })).evaluatePair(pair), { code: 'JUDGE_CATALOG_DRIFT' });
  await assert.rejects(createBinaryJudge(config, transport({ badModel: true })).evaluatePair(pair), { code: 'JUDGE_MODEL_MISMATCH' });
  await assert.rejects(createBinaryJudge({ ...config, revisionPolicy: 'response-revision' }, transport()).evaluatePair(pair), { code: 'JUDGE_REVISION_UNVERIFIED' });
});
test('catalog-attested sidecar requires trusted bootstrap identity and parent authorization', async () => {
  const base = 'http://go-gateway:18080/v1';
  for (const options of [{}, { catalogBaseUrl: base, trustedGatewayBaseUrl: base }, { catalogBaseUrl: base, trustedGatewayBaseUrl: 'http://different:18080/v1', billingProvider: 'opencode-go' }]) {
    assert.throws(() => revisionContext({ baseUrl: base, revisionPolicy: 'catalog-attested', ...options }));
  }
  const mock = transport();
  const result = await createBinaryJudge({ ...config, baseUrl: base, catalogBaseUrl: base, trustedGatewayBaseUrl: base, billingProvider: 'opencode-go' }, mock).evaluatePair(pair);
  assert.equal(result.revisionEvidence.transport, 'trusted-go-gateway');
  assert.equal(mock.calls[0].url, base + '/models');
  assert.equal(mock.calls[0].opts.headers.authorization, 'Bearer protocol-key');
  assert.throws(() => modelCatalogEntry({ ...entry, release_date: '2026-99-99' }, model, modelRevision));
});
test('verified Go cash is accepted as cash evidence while subscription ROI stays unknown', () => {
  const usage = { source: 'live-model', priced: true, pricingSource: 'provider-reported-go', estimatedCost: 0, billedCashCostUsd: 0,
    currency: 'USD', listCostUsd: .001, reportedAllowance: 1, allowanceUnit: 'provider-defined', subscriptionAllocation: null,
    inputTokens: 10, outputTokens: 20, variant: 'candidate' };
  const result = taskUsage([{ taskId: 't', usage }], 't', { requireLive: true, variant: 'candidate' });
  assert.equal(result.estimatedCost, 0); assert.equal(result.listCostUsd, .001);
  assert.equal(result.economicCost, null); assert.equal(result.roiCostAvailable, false);
  for (const change of [{ source: 'native-protocol-fixture' }, { priced: false }, { currency: 'CNY' }, { billedCashCostUsd: .1 }, { listCostUsd: null }]) {
    assert.throws(() => taskUsage([{ taskId: 't', usage: { ...usage, ...change } }], 't', { requireLive: true }));
  }
});
