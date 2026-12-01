import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { canonicalize, computeRequestFingerprint, createReplayTap } from '../app/scripts/replay-tap.mjs';
import { createReplayProvider, consumeResponsesSse } from '../app/runtime/replay-provider.mjs';
import { buildReplayRequest, defaultTapeDir } from '../app/runtime/replay-request.mjs';
import { DEMO_PROMPT, DEMO_REVISION, DEMO_ATTACHMENTS, DEMO_ASSERTIONS } from '../app/eval/scenario.mjs';
import { evaluateL1Assertions, validateSuite } from '../app/scripts/offline-eval.mjs';

test('fingerprints retain full instructions, prompt tail and nested schemas', () => {
  assert.equal(canonicalize({ b: 2, a: { y: 1, x: 2 } }), canonicalize({ a: { x: 2, y: 1 }, b: 2 }));
  const a = { instructions: 'keep inputs readonly', input: ['x'.repeat(600) + 'A'] };
  assert.notEqual(computeRequestFingerprint(a), computeRequestFingerprint({ ...a, instructions: 'overwrite inputs' }));
  assert.notEqual(computeRequestFingerprint(a), computeRequestFingerprint({ ...a, input: ['x'.repeat(600) + 'B'] }));
  assert.throws(() => computeRequestFingerprint({}), /nonempty/);
  assert.throws(() => computeRequestFingerprint({ score: NaN }), /unsupported/);
});

test('provider consumes real loopback SSE for outline, revision, final and reference input', async (t) => {
  const provider = createReplayProvider(); t.after(() => provider.close());
  for (const attachments of [[], DEMO_ATTACHMENTS]) for (const step of ['outline', 'final']) {
    const result = await provider.generate({ prompt: DEMO_PROMPT, step, revision: DEMO_REVISION, attachments, ownerId: 'test-owner' });
    assert.match(result.text, /500/); assert.match(result.text, /SHA-256/); assert.match(result.text, /灰度回滚/);
    assert.equal(result.tools[0].skillName, 'spec-writer');
    assert.equal(result.usage.source, 'handwritten-protocol-fixture'); assert.equal(result.usage.estimatedCost, 0);
  }
  await assert.rejects(provider.generate({ prompt: DEMO_PROMPT + '换一个任务', step: 'outline' }), { code: 'REPLAY_TAPE_MISSING' });
  await assert.rejects(provider.generate({ prompt: DEMO_PROMPT, step: 'outline', attachments: [{ ...DEMO_ATTACHMENTS[0], content: 'tampered' }] }), { code: 'ATTACHMENT_INTEGRITY_FAILED' });
});

test('empty, invalid, missing and corrupt tapes fail closed', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'replay-empty-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const tap = createReplayTap({ tapeDir: dir }); const port = await tap.listen(); t.after(() => tap.close());
  const send = (body) => fetch(`http://127.0.0.1:${port}/v1/responses`, { method: 'POST', body });
  assert.equal((await send('')).status, 400); assert.equal((await send('{}')).status, 400);
  assert.equal((await send('{broken')).status, 400);
  const request = await buildReplayRequest({ prompt: DEMO_PROMPT, step: 'outline' });
  const fp = computeRequestFingerprint(request);
  assert.equal((await send(JSON.stringify(request))).status, 428);
  await writeFile(path.join(dir, `${fp}.json`), '{broken');
  assert.equal((await send(JSON.stringify(request))).status, 502);
  const tape = JSON.parse(await readFile(new URL(`${fp}.json`, defaultTapeDir), 'utf8'));
  tape.responseSha256 = '0'.repeat(64); await writeFile(path.join(dir, `${fp}.json`), JSON.stringify(tape));
  assert.equal((await send(JSON.stringify(request))).status, 502);
});

test('SSE completion requires matching final text, a completion and exact successful skill', async () => {
  const response = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(consumeResponsesSse(response([{ type: 'response.output_text.delta', delta: 'text' }])), { code: 'REPLAY_COMPLETION_INVALID' });
  await assert.rejects(consumeResponsesSse(response([
    { type: 'response.output_text.delta', delta: 'text' },
    { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'different' }] }] } },
  ])), { code: 'REPLAY_COMPLETION_INVALID' });
  await assert.rejects(consumeResponsesSse(response([
    { type: 'response.output_text.delta', delta: 'text' },
    { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'text' }] }], protocolEvidence: { tools: [{ name: 'skill_read', skillName: 'wrong-skill', status: 'completed' }] } } },
  ])), { code: 'REPLAY_REQUIRED_SKILL_MISSING' });
});

test('L1 gate rejects wrong skill, timeout, malformed assertions and mutated contract', async (t) => {
  const provider = createReplayProvider(); t.after(() => provider.close());
  const result = await provider.generate({ prompt: DEMO_PROMPT, step: 'final' });
  const evidence = { job: { status: 'completed' }, artifacts: [{ path: 'outputs/spec.md', content: result.text, sha256: createHash('sha256').update(result.text).digest('hex') }], allTools: result.tools, replyText: result.text };
  assert.equal(evaluateL1Assertions(DEMO_ASSERTIONS, evidence).pass, true);
  assert.equal(evaluateL1Assertions(DEMO_ASSERTIONS, { ...evidence, allTools: [{ name: 'skill_read', label: 'spec-writer', status: 'completed' }] }).pass, false);
  assert.equal(evaluateL1Assertions(DEMO_ASSERTIONS, { ...evidence, job: { status: 'timeout' } }).pass, false);
  assert.equal(evaluateL1Assertions({ mustInclude: '500' }, evidence).pass, false);
  assert.equal(evaluateL1Assertions({}, evidence).pass, false);
  assert.equal(evaluateL1Assertions({ layer: 'L1', mustInclude: [] }, evidence).pass, false);
  assert.equal(evaluateL1Assertions(DEMO_ASSERTIONS, { ...evidence, artifacts: [{ content: result.text.replaceAll('500', '100') }], replyText: result.text.replaceAll('500', '100') }).pass, false);
  assert.throws(() => validateSuite([]), /empty/);
  assert.throws(() => validateSuite([{ id: 'x', prompt: 'x', l1Assertions: { imaginaryRule: true } }]), /invalid assertions/);
});
