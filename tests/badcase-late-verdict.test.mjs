import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeCases } from '../app/core/badcases.mjs';
import { make, confirm } from './iteration-support.mjs';
import { withEvidenceCore as run } from './evidence-core-support.mjs';

function ballot(doc, requests, score, scope = 'request') {
  return {
    sessionId: doc.spans[0].sessionId, scope, requests, receiptId: randomUUID(),
    evaluator: 'synthetic-reviewer', rubric: 'location', model: 'offline-test', quote: 'River',
    max: 4, dimensions: [{ id: 'location', score, threshold: 3 }],
  };
}

test('a late conflicting request verdict withdraws a verified retest until a fresh panel passes', () => run(async (db, admin, reviewer, user) => {
  const start = Date.now() - 8000, source = make('1.0.0', 'noon', { start });
  const detail = () => admin('/badcases/' + source.traceId);
  const stateIn = async state => (await admin('/badcases?state=' + state)).items.some(row => row.traceId === source.traceId);
  await admin('/traces', source);
  const original = await confirm(db, admin, reviewer, source);
  const upload = async (version, trial) => {
    const doc = make(version + '.0.0', 'River at noon', { start: start + version * 100 + trial, trial });
    const { requests } = await admin('/traces', doc);
    return { doc, requests, path: '/traces/' + doc.traceId + '/evaluation' };
  };
  const first = await upload(2, 1), second = await upload(2, 2), third = await upload(2, 3);
  assert.equal((await detail()).state, 'verified');
  assert.equal(await stateIn('verified'), true);
  await admin(first.path, ballot(first.doc, first.requests, 4));
  await admin(second.path, ballot(second.doc, second.requests, 0, 'session'));
  const vote = ballot(second.doc, second.requests, 1);
  await user(second.path, vote, 403);
  await admin(second.path, { ...vote, requests: first.requests }, 409);
  await admin(second.path, { ...vote, quote: 'absent' }, 400);
  assert.equal((await detail()).state, 'verified');

  assert.equal((await admin(second.path, vote)).duplicate, false);
  assert.equal((await admin(second.path, vote)).duplicate, true);
  const candidate = await admin('/badcases/' + second.doc.traceId);
  const l2 = candidate.report.evaluation.gates.find(g => g.layer === 'L2');
  assert.deepEqual([l2.status, l2.reported, l2.observed, l2.reason], ['unknown', 'passed', 'failed', 'disagreement']);
  assert.equal(l2.receipt.receiptId, vote.receiptId);
  assert.deepEqual(candidate.report.producerGate, [['L1', 'passed'], ['L2', 'passed']]);
  assert.equal(candidate.report.business, 'passed');
  assert.equal(await stateIn('verified'), false);
  assert.equal(await stateIn('inconclusive'), true);
  const held = await detail();
  assert.equal(held.state, 'inconclusive');
  assert.deepEqual(held.evidence, original.evidence);
  assert.equal(held.regressionId, original.regressionId);
  assert.equal(held.attempts.filter(a => a.status === 'passed').length, 2);
  const disputed = held.attempts.find(a => a.candidateId === second.doc.traceId);
  assert.equal(disputed.status, 'unknown');
  assert.equal(disputed.reason, 'judge_disagreement');

  initializeCases(db, 0);
  assert.equal((await detail()).state, 'inconclusive');
  for (const trial of [1, 2, 3]) await upload(3, trial);
  assert.equal((await detail()).state, 'verified');
  await admin(third.path, ballot(third.doc, third.requests, 0));
  const recovered = await detail();
  assert.equal(recovered.state, 'verified');
  assert.equal(recovered.attempts.filter(a => !a.latest && a.reason === 'judge_disagreement').length, 2);
  assert.equal(recovered.attempts.filter(a => a.latest && a.status === 'passed').length, 3);
}));

test('a verdict received before source review still blocks backfilled verification', () => run(async (db, admin, reviewer) => {
  const start = Date.now() - 8000;
  for (const trial of [1, 2, 3]) {
    const doc = make('2.0.0', 'River at noon', { start: start + 100 + trial, trial });
    const { requests } = await admin('/traces', doc);
    if (trial === 1) await admin('/traces/' + doc.traceId + '/evaluation', ballot(doc, requests, 0));
  }
  const source = make('1.0.0', 'noon', { start });
  await admin('/traces', source);
  const result = await confirm(db, admin, reviewer, source);
  assert.equal(result.state, 'inconclusive');
  assert.equal(result.attempts.find(a => a.trial === 1).reason, 'judge_disagreement');
}));
