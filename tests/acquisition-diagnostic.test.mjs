import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDiagnostic } from '../app/eval/acquisition/diagnose.mjs';
import { renderReview } from '../app/eval/acquisition/report.mjs';

test('语义初评拒绝编造引用、缺评维度与越界分数，人工区始终留空', () => {
  const rubric = { scale: [0, 0.5, 1], criteria: [{ id: 'truthfulness' }] };
  const judgment = { criteria: [{ id: 'truthfulness', score: 0.5, reason: '信息不足', evidenceQuotes: ['未知'], uncertainties: ['未提供价格'] }] };
  assert.equal(validateDiagnostic(judgment, '价格未知', rubric), judgment);
  assert.throws(() => validateDiagnostic(judgment, '现在五折', rubric));
  assert.throws(() => validateDiagnostic({ criteria: [] }, '价格未知', rubric));
  const bad = structuredClone(judgment); bad.criteria[0].score = 0.9;
  assert.throws(() => validateDiagnostic(bad, '价格未知', rubric));
  const run = { runId: 'synthetic-protocol-fixture', status: 'completed', targets: [], cases: [{ id: 'ACQ-01', input: { messages: [], sources: [] }, evaluation: { passed: false, checks: [] } }], journeys: [] };
  const review = renderReview(run);
  assert.equal(review.humanReview.human_annotation, null); assert.equal(review.humanReview.items[0].human_annotation, null);
  assert.match(review.markdown, /发布未评估/); assert.match(review.markdown, /其中 0 条通过/);
});
