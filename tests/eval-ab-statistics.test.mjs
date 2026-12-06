import test from 'node:test';
import assert from 'node:assert/strict';
import { requiredUsersPerArm, wilson, clusterPermutation, computeABEvidence } from '../app/eval/ab-statistics.mjs';
import { summarizeGuardrails } from '../app/eval/guardrails.mjs';

test('sample size and Wilson interval validate bounded inputs', () => {
  assert.equal(requiredUsersPerArm({ baselineRate: 0.2, mde: 0.5 }), 15);
  assert.ok(requiredUsersPerArm({ baselineRate: 0.2, mde: 0.1 }) > 15);
  assert.throws(() => requiredUsersPerArm({ baselineRate: 0.8, mde: 0.5 }), /INVALID_MDE/);
  assert.deepEqual(wilson(5, 10), { rate: 0.5, low: 0.23658959361548731, high: 0.7634104063845126 });
  assert.throws(() => wilson(11, 10), /INVALID_NUMBER/);
});

test('independent-user permutation is deterministic and rejects overlapping owners', () => {
  const a = Array.from({ length: 8 }, (_, i) => ({ ownerId: `a-${i}`, totalCount: 2, adoptedCount: i % 2 }));
  const b = Array.from({ length: 8 }, (_, i) => ({ ownerId: `b-${i}`, totalCount: 2, adoptedCount: 2 }));
  const first = clusterPermutation(a, b, { iterations: 999, seed: 7 });
  assert.deepEqual(clusterPermutation(a, b, { iterations: 999, seed: 7 }), first);
  assert.ok(first.difference > 0 && first.pValue < 0.05);
  assert.equal(first.unit, 'independent-user-average');
  assert.throws(() => clusterPermutation(a, [{ ...b[0], ownerId: a[0].ownerId }, ...b.slice(1)]), /OVERLAPPING_USER_CLUSTERS/);
});

test('frozen A/B evidence separates live and fixture provenance', () => {
  const policy = {
    experimentId: 'example', stableVersion: 'stable', canaryVersion: 'candidate', stableHash: 'a', canaryHash: 'b',
    windowStart: '2026-01-01T00:00:00.000Z', windowEnd: '2026-01-02T00:00:00.000Z',
    currency: 'CNY', minUsersPerArm: 20, minTasksPerArm: 20, baselineRate: 0.2, mde: 0.5,
    unitValueKnown: true, unitValue: 1, rollbackEpoch: 0, revision: 1,
  };
  const tasks = Array.from({ length: 40 }, (_, i) => {
    const candidate = i >= 20, adopted = candidate ? i < 36 : i < 4;
    return {
      ownerId: `user-${i}`, taskId: `task-${i}`, experimentId: 'example',
      variant: candidate ? 'candidate' : 'stable', agentHash: candidate ? 'b' : 'a',
      createdAt: '2026-01-01T10:00:00.000Z', finishedAt: '2026-01-01T11:00:00.000Z',
      status: 'completed', currency: 'CNY', costSource: 'live', priceKnown: true, cost: 0.1,
      adopted, adoptedAt: adopted ? '2026-01-01T12:00:00.000Z' : null, ratingUp: adopted,
    };
  });
  const live = computeABEvidence(policy, tasks, { now: Date.parse('2026-01-03T00:00:00Z') });
  assert.equal(live.arms[0].users, 20);
  assert.equal(live.arms[1].adopted, 16);
  assert.equal(live.canPromote, true);
  assert.equal(live.provenance, 'live-ledger');
  assert.match(live.digest, /^[a-f0-9]{64}$/);
  const fixture = computeABEvidence(policy, tasks.map(row => ({ ...row, costSource: 'fixture' })), { now: Date.parse('2026-01-03T00:00:00Z'), allowFixtures: true });
  assert.equal(fixture.canPromote, false);
  assert.equal(fixture.provenance, 'fixture-analysis-only');
  assert.throws(() => computeABEvidence(policy, tasks.map(row => ({ ...row, costSource: 'fixture' })), { now: Date.parse('2026-01-03T00:00:00Z') }), /AB_COST_PROVENANCE_UNKNOWN/);
  assert.throws(() => computeABEvidence(policy, tasks, { now: Date.parse('2026-01-01T20:00:00Z') }), /EXPERIMENT_WINDOW_NOT_FROZEN/);
});

test('guardrails require live provenance and report sample breaches', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ status: i === 0 ? 'failed' : 'completed', elapsedMs: 100 + i, cost: 0.1, currency: 'CNY', costSource: 'live', priceKnown: true }));
  assert.deepEqual(summarizeGuardrails(rows.slice(0, 5)), { sufficient: false, samples: 5, breached: false });
  const report = summarizeGuardrails(rows);
  assert.equal(report.samples, 20);
  assert.equal(report.errorRate, 0.05);
  assert.equal(report.breached, true);
  assert.throws(() => summarizeGuardrails(rows.map(row => ({ ...row, costSource: 'fixture' }))), /GUARDRAIL_PROVENANCE_UNKNOWN/);
  assert.throws(() => summarizeGuardrails(null), /INVALID_GUARDRAIL_TASKS/);
});
