import test from 'node:test';
import assert from 'node:assert/strict';
import { passHatK, roganGladen, percentile, paretoFrontier, checkRegression } from '../app/eval/metrics.mjs';

const candidate = (id, values = {}) => ({ id, source: 'fixture', sampleCount: 20, accuracy: .95, coverage: .95, p95LatencyMs: 200, costPerValid: .2, currency: 'CNY', ...values });
test('pass^k has legal bounded counts and stable fraction products', () => {
  assert.equal(passHatK(4, 5, 3), .4); assert.equal(passHatK(3, 3, 3), 1); assert.equal(passHatK(2, 3, 3), 0);
  for (const args of [[4, 3, 3], [2, 3, 0], [2, 0, 1], [-1, 3, 1], [2, 3, NaN], [1.5, 3, 1], [2, Infinity, 1]]) assert.throws(() => passHatK(...args), { code: 'EVAL_INVALID_NUMBER' });
  const p = passHatK(9999, 10000, 1000); assert.ok(p >= 0 && p <= 1);
});
test('Rogan-Gladen and latency reject empty and nonfinite evidence', () => {
  assert.ok(roganGladen(.85, .93, .92) > .85);
  assert.throws(() => roganGladen(.85, .5, .5), { code: 'JUDGE_NOT_IDENTIFIABLE' });
  assert.throws(() => roganGladen(NaN, .9, .9)); assert.throws(() => percentile([]));
  assert.equal(percentile([100, 200, 300], .95), 300);
});
test('Pareto and regression block NaN, unknown costs, missing baseline and mixed currencies', () => {
  const solved = paretoFrontier([candidate('good'), candidate('bad', { accuracy: .8, coverage: .8, p95LatencyMs: 500, costPerValid: .5 })]);
  assert.equal(solved[1].dominatedBy, 'good'); assert.equal(checkRegression(solved[1], solved[0]).passed, false);
  for (const value of [NaN, Infinity, null, undefined, -.1]) assert.throws(() => paretoFrontier([candidate('bad', { costPerValid: value })]));
  assert.throws(() => paretoFrontier([candidate('A'), candidate('B', { currency: 'USD' })]));
  assert.throws(() => paretoFrontier([candidate('A'), candidate('A')]));
  assert.throws(() => checkRegression(candidate('A'), null), { code: 'EVAL_BASELINE_REQUIRED' });
  assert.equal(checkRegression(candidate('A', { costPerValid: .01 }), candidate('B', { costPerValid: 0 })).passed, false);
  assert.throws(() => paretoFrontier([candidate('A')], { requireLive: true }));
  assert.throws(() => paretoFrontier([candidate('live', { source: 'live-model', calibrationFingerprint: '0'.repeat(64) })], { requireLive: true }), { code: 'EVAL_CALIBRATION_REQUIRED' });
});
