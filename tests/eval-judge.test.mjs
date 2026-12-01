import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createBinaryJudge } from '../app/eval/judge.mjs';
import { exampleRubric, exampleJudge, calibrationFixtureRecords } from '../app/eval/examples.mjs';
import { calibrateJudge } from '../app/eval/calibration.mjs';

async function mockGateway(t, mutate = (x) => x) {
  let calls = 0; const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw), prompt = JSON.parse(body.messages[0].content); calls++; requests.push({ ...prompt, requestHeaders: req.headers });
    const verdict = { A: { pass: prompt.A.includes('valid'), evidenceQuotes: [prompt.A] }, B: { pass: prompt.B.includes('valid'), evidenceQuotes: [prompt.B] } };
    const reply = mutate({ id: `protocol-test-${calls}`, model: 'test-model', system_fingerprint: 'test-v1', choices: [{ message: { content: JSON.stringify(verdict) } }] }, calls, prompt);
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(reply));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return { config: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'protocol-test-key', model: 'test-model', modelRevision: 'test-v1' }, requests, get calls() { return calls; } };
}
const pair = { input: 'source facts', candidateOutput: 'valid candidate', baselineOutput: 'bad baseline', rubric: exampleRubric };
test('binary judge swaps order, preserves candidate mapping and verifies actual quotes', async (t) => {
  const gateway = await mockGateway(t); const result = await createBinaryJudge(gateway.config).evaluatePair(pair);
  assert.equal(gateway.calls, 2); assert.equal(gateway.requests[0].A, gateway.requests[1].B);
  assert.equal(result.pass, true); assert.equal(result.baselinePass, false); assert.equal(result.agreement, true);
  // The gateway is a local protocol test, not a measured model calibration.
  assert.equal(result.requestIds.length, 2);
  assert.equal(gateway.requests[0].requestHeaders['user-agent'], 'eval-trace/0.2.0');
  assert.match(gateway.requests[0].requestHeaders['x-opencode-session'], /^[a-f0-9]{64}$/);
  assert.equal(gateway.requests[0].requestHeaders['x-opencode-session'], gateway.requests[1].requestHeaders['x-opencode-session']);
});
test('judge order disagreement fails closed', async (t) => {
  const gateway = await mockGateway(t, (reply, call) => { if (call === 2) { const v = JSON.parse(reply.choices[0].message.content); v.B.pass = false; reply.choices[0].message.content = JSON.stringify(v); } return reply; });
  await assert.rejects(createBinaryJudge(gateway.config).evaluatePair(pair), { code: 'JUDGE_ORDER_DISAGREEMENT' });
});
test('model mismatch, invented evidence and reused request IDs are rejected', async (t) => {
  for (const [code, mutate] of [
    ['JUDGE_MODEL_MISMATCH', (r) => ({ ...r, model: 'unknown' })],
    ['JUDGE_REVISION_UNVERIFIED', (r) => ({ ...r, system_fingerprint: 'different-revision' })],
    ['JUDGE_EVIDENCE_INVALID', (r) => { const v = JSON.parse(r.choices[0].message.content); v.A.evidenceQuotes = ['invented quote']; r.choices[0].message.content = JSON.stringify(v); return r; }],
    ['JUDGE_REQUEST_REUSED', (r) => ({ ...r, id: 'same' })],
  ]) {
    const gateway = await mockGateway(t, mutate);
    await assert.rejects(createBinaryJudge(gateway.config).evaluatePair(pair), { code });
  }
});
test('missing config and fixture admission fail before network calls', async (t) => {
  assert.throws(() => createBinaryJudge({}), /Invalid/);
  const gateway = await mockGateway(t);
  await assert.rejects(createBinaryJudge(gateway.config).evaluatePair({ ...pair, input: gateway.config.apiKey }), { code: 'JUDGE_INPUT_CONTAINS_CREDENTIAL' });
  const artifact = calibrateJudge(calibrationFixtureRecords(), { rubric: exampleRubric, ...exampleJudge, mode: 'fixture' });
  await assert.rejects(createBinaryJudge(gateway.config).evaluatePair({ ...pair, admission: 'release', calibration: artifact }));
  assert.equal(gateway.calls, 0);
});
