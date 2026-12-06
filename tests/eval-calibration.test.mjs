import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrateJudge, validateCalibrationArtifact, judgeFingerprint } from '../app/eval/calibration.mjs';
import { exampleRubric, exampleJudge, calibrationFixtureRecords } from '../app/eval/examples.mjs';
import { digest } from '../app/eval/validation.mjs';

const config = { rubric: exampleRubric, ...exampleJudge };
test('fixture calibration has honest arithmetic and cannot admit a live judge', () => {
  const artifact = calibrateJudge(calibrationFixtureRecords(), { ...config, mode: 'fixture' });
  assert.equal(artifact.tpr, 1); assert.equal(artifact.tnr, 1); assert.equal(artifact.eligibleForLive, false);
  assert.equal(validateCalibrationArtifact(artifact, { ...config, requireLive: false }), artifact);
  assert.throws(() => validateCalibrationArtifact(artifact, config), { code: 'CALIBRATION_LIVE_EVIDENCE_REQUIRED' });
  assert.throws(() => calibrateJudge(calibrationFixtureRecords(), { ...config, mode: 'live' }), { code: 'CALIBRATION_LIVE_EVIDENCE_REQUIRED' });
});

test('live-shaped metadata fixtures require both quoted orders and unique receipts', () => {
  // These are parser fixtures, not actual human reviews or measured judge quality.
  const records = () => calibrationFixtureRecords().map((r, i) => ({ ...r,
    review: { source: 'human-review', reviewerId: 'metadata-fixture-reviewer', reviewedAt: '2026-12-01T00:00:00Z' },
    judgment: { ...r.judgment, source: 'live-model', requestIds: [`metadata-${i}-A`, `metadata-${i}-B`],
      revisionEvidence: { kind: 'response-revision', model: exampleJudge.model, modelRevision: exampleJudge.modelRevision,
        responses: ['A', 'B'].map((order) => ({ requestId: `metadata-${i}-${order}`, model: exampleJudge.model, modelRevision: exampleJudge.modelRevision })) },
      judgments: ['candidate-first', 'baseline-first'].map((order) => ({ order, candidate: { pass: r.judgment.pass, evidenceQuotes: [r.candidateOutput] } })) },
  }));
  const artifact = calibrateJudge(records(), { ...config, mode: 'live' });
  assert.equal(validateCalibrationArtifact(artifact, config), artifact);
  const missing = records(); delete missing[0].judgment.judgments;
  assert.throws(() => calibrateJudge(missing, { ...config, mode: 'live' }), { code: 'CALIBRATION_ORDER_EVIDENCE_REQUIRED' });
  const invented = records(); invented[0].judgment.judgments[0].candidate.evidenceQuotes = ['not in actual output'];
  assert.throws(() => calibrateJudge(invented, { ...config, mode: 'live' }), { code: 'CALIBRATION_QUOTED_EVIDENCE_REQUIRED' });
  const reused = records(); reused[1].judgment.requestIds[0] = reused[0].judgment.requestIds[0];
  reused[1].judgment.revisionEvidence.responses[0].requestId = reused[0].judgment.requestIds[0];
  assert.throws(() => calibrateJudge(reused, { ...config, mode: 'live' }), { code: 'CALIBRATION_REQUEST_REUSED' });
  const changed = structuredClone(artifact); changed.reviewManifest[0].humanPass = false;
  delete changed.artifactSha256; changed.artifactSha256 = digest(changed);
  assert.throws(() => validateCalibrationArtifact(changed, config), { code: 'CALIBRATION_COUNTS_INVALID' });
});
test('calibration binds unique examples, rubric, output, source and class balance', () => {
  assert.throws(() => calibrateJudge([], config), { code: 'CALIBRATION_SAMPLE_TOO_SMALL' });
  const duplicate = calibrationFixtureRecords(); duplicate[1] = duplicate[0];
  assert.throws(() => calibrateJudge(duplicate, { ...config, mode: 'fixture' }), { code: 'CALIBRATION_DUPLICATE_SAMPLE' });
  const changedOutput = calibrationFixtureRecords(); changedOutput[2].candidateOutput += 'changed';
  assert.throws(() => calibrateJudge(changedOutput, { ...config, mode: 'fixture' }), { code: 'CALIBRATION_PROVENANCE_MISMATCH' });
  const unbalanced = calibrationFixtureRecords(); unbalanced.forEach((r) => { r.humanPass = true; });
  assert.throws(() => calibrateJudge(unbalanced, { ...config, mode: 'fixture' }), { code: 'CALIBRATION_CLASS_TOO_SMALL' });
  const poor = calibrationFixtureRecords(); poor.slice(0, 4).forEach((r) => { r.judgment.pass = false; });
  assert.throws(() => calibrateJudge(poor, { ...config, mode: 'fixture' }), { code: 'CALIBRATION_THRESHOLD_NOT_MET' });
  const artifact = calibrateJudge(calibrationFixtureRecords(), { ...config, mode: 'fixture' });
  assert.throws(() => validateCalibrationArtifact({ ...artifact, tpr: .91 }, { ...config, requireLive: false }), { code: 'CALIBRATION_PROVENANCE_MISMATCH' });
  assert.notEqual(judgeFingerprint(config), judgeFingerprint({ ...config, rubric: { ...exampleRubric, instruction: 'different' } }));
});
