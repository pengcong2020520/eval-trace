import defaults from './defaults.json' with { type: 'json' };
import { digest, nonempty, finite, sha256, timestamp, fail } from './validation.mjs';
import { revisionContext, validateRevisionEvidence } from './revision-evidence.mjs';

// Use the same input bytes for review exports, overlap detection and live judging.
export const judgeInput = (sc) => JSON.stringify({ prompt: sc.prompt, revision: sc.revision,
  ...(sc.revisions?.length ? { revisions: sc.revisions } : {}),
  ...(sc.mustRetainAcrossRevisions?.length ? { mustRetainAcrossRevisions: sc.mustRetainAcrossRevisions } : {}),
  attachments: sc.attachments.map((a) => ({ path: a.path, sha256: a.sha256, content: a.content })) });

export function validateRubric(rubric) {
  nonempty(rubric?.id, 'rubric.id', 100); nonempty(rubric.version, 'rubric.version', 100); nonempty(rubric.instruction, 'rubric.instruction', 16000);
  return { id: rubric.id, version: rubric.version, instruction: rubric.instruction };
}
export function judgeFingerprint({ rubric, model, modelRevision, revisionPolicy = 'response-revision' }) {
  if (!['response-revision', 'declared-model'].includes(revisionPolicy)) fail('JUDGE_REVISION_POLICY_INVALID');
  return digest({ rubric: validateRubric(rubric), model: nonempty(model, 'model', 200), modelRevision: nonempty(modelRevision, 'modelRevision', 200), promptVersion: 'binary-pair-v1', revisionPolicy });
}

export function agreementStats({tp,tn,fp,fn}) {
  const total=tp+tn+fp+fn;
  const tpr=tp+fn?tp/(tp+fn):null,tnr=tn+fp?tn/(tn+fp):null;
  const expected=(tp+fn)*(tp+fp)+(tn+fp)*(tn+fn);
  const cohenKappa=total*total===expected?null:((tp+tn)*total-expected)/(total*total-expected);
  return {total,tp,tn,fp,fn,tpr,tnr,cohenKappa};
}

export function calibrateJudge(records, options = {}) {
  const { rubric, model, modelRevision, mode = 'live', revisionPolicy = 'response-revision' } = options;
  if (!['fixture', 'live'].includes(mode)) fail('EVAL_MODE_INVALID');
  const context = options.revisionContext || revisionContext(options);
  const fingerprint = judgeFingerprint({ rubric, model, modelRevision, revisionPolicy });
  if (!Array.isArray(records) || records.length < defaults.calibration.samples) fail('CALIBRATION_SAMPLE_TOO_SMALL');
  const ids = new Set(), examples = new Set(), requestReceipts = new Set(), reviewManifest = [];
  let tp = 0, fn = 0, tn = 0, fp = 0;
  for (const r of records) {
    nonempty(r?.id, 'sample.id', 100); nonempty(r.input, 'sample.input'); nonempty(r.candidateOutput, 'candidateOutput');
    if (ids.has(r.id) || examples.has(digest({ input: r.input, output: r.candidateOutput }))) fail('CALIBRATION_DUPLICATE_SAMPLE');
    ids.add(r.id); examples.add(digest({ input: r.input, output: r.candidateOutput }));
    if (typeof r.humanPass !== 'boolean' || typeof r.judgment?.pass !== 'boolean' || r.judgment.agreement !== true) fail('CALIBRATION_BINARY_EVIDENCE_REQUIRED');
    if (r.judgment.judgeFingerprint !== fingerprint || r.judgment.rubricId !== rubric.id || r.judgment.inputSha256 !== digest(r.input) || r.judgment.candidateSha256 !== digest(r.candidateOutput)) fail('CALIBRATION_PROVENANCE_MISMATCH');
    if (mode === 'live') {
      if (r.judgment.source !== 'live-model' || r.review?.source !== 'human-review') fail('CALIBRATION_LIVE_EVIDENCE_REQUIRED');
      nonempty(r.review.reviewerId, 'reviewerId', 100); timestamp(r.review.reviewedAt, 'reviewedAt');
      if (!Array.isArray(r.judgment.requestIds) || r.judgment.requestIds.length !== 2 || new Set(r.judgment.requestIds).size !== 2) fail('CALIBRATION_REQUEST_EVIDENCE_REQUIRED');
      r.judgment.requestIds.forEach((id) => nonempty(id, 'requestId', 200));
      validateRevisionEvidence(r.judgment.revisionEvidence, { model, modelRevision, revisionPolicy, context, requestIds: r.judgment.requestIds });
      for (const id of r.judgment.requestIds) { if (requestReceipts.has(id)) fail('CALIBRATION_REQUEST_REUSED'); requestReceipts.add(id); }
      const orders = r.judgment.judgments;
      if (!Array.isArray(orders) || orders.length !== 2 || orders[0].order !== 'candidate-first' || orders[1].order !== 'baseline-first') fail('CALIBRATION_ORDER_EVIDENCE_REQUIRED');
      for (const order of orders) {
        if (order.candidate?.pass !== r.judgment.pass || !Array.isArray(order.candidate.evidenceQuotes) || !order.candidate.evidenceQuotes.length
            || order.candidate.evidenceQuotes.some((q) => typeof q !== 'string' || !q.trim() || !r.candidateOutput.includes(q))) fail('CALIBRATION_QUOTED_EVIDENCE_REQUIRED');
      }
    } else if (r.judgment.source !== 'fixture') fail('CALIBRATION_FIXTURE_SOURCE_REQUIRED');
    if (r.humanPass) r.judgment.pass ? tp++ : fn++; else r.judgment.pass ? fp++ : tn++;
    reviewManifest.push({ id: r.id, inputSha256: digest(r.input), outputSha256: digest(r.candidateOutput), humanPass: r.humanPass, judgePass: r.judgment.pass,
      reviewerId: r.review?.reviewerId || 'fixture', reviewedAt: r.review?.reviewedAt || 'fixture', requestIds: r.judgment.requestIds || [],
      orderEvidenceSha256: digest(r.judgment.judgments || []) });
    if (mode === 'live') reviewManifest.at(-1).revisionEvidence = r.judgment.revisionEvidence;
  }
  if (tp + fn < defaults.calibration.perClass || tn + fp < defaults.calibration.perClass) fail('CALIBRATION_CLASS_TOO_SMALL');
  const tpr = tp / (tp + fn), tnr = tn / (tn + fp);
  if (tpr < defaults.calibration.minimumRate || tnr < defaults.calibration.minimumRate) fail('CALIBRATION_THRESHOLD_NOT_MET');
  const artifact = {
    schemaVersion: 1, kind: 'judge-calibration', source: mode === 'live' ? 'live-model' : 'fixture',
    eligibleForLive: mode === 'live', rubric: validateRubric(rubric), model, modelRevision, revisionPolicy, revisionContext: context, judgeFingerprint: fingerprint,
    ...agreementStats({tp,fn,tn,fp}), recordsSha256: digest(records), reviewManifest,
  };
  return { ...artifact, artifactSha256: digest(artifact) };
}

export function validateCalibrationArtifact(artifact, options = {}) {
  const { rubric, model, modelRevision, requireLive = true, revisionPolicy = 'response-revision' } = options;
  if (!artifact || artifact.schemaVersion !== 1 || artifact.kind !== 'judge-calibration') fail('CALIBRATION_ARTIFACT_INVALID');
  const { artifactSha256, ...content } = artifact;
  if (sha256(artifactSha256, 'artifactSha256') !== digest(content) || artifact.judgeFingerprint !== judgeFingerprint({ rubric, model, modelRevision, revisionPolicy })) fail('CALIBRATION_PROVENANCE_MISMATCH');
  const context = options.revisionContext || revisionContext(options);
  if (artifact.revisionPolicy !== revisionPolicy || digest(artifact.revisionContext) !== digest(context)) fail('CALIBRATION_PROVENANCE_MISMATCH');
  if (!['fixture', 'live-model'].includes(artifact.source) || artifact.eligibleForLive !== (artifact.source === 'live-model') || (requireLive && artifact.source !== 'live-model')) fail('CALIBRATION_LIVE_EVIDENCE_REQUIRED');
  for (const key of ['tp', 'tn', 'fp', 'fn']) finite(artifact[key], key, { integer: true });
  finite(artifact.total, 'total', { min: defaults.calibration.samples, integer: true });
  if (artifact.tp + artifact.fn + artifact.tn + artifact.fp !== artifact.total || artifact.tp + artifact.fn < defaults.calibration.perClass || artifact.tn + artifact.fp < defaults.calibration.perClass) fail('CALIBRATION_COUNTS_INVALID');
  finite(artifact.tpr, 'tpr', { min: defaults.calibration.minimumRate, max: 1 }); finite(artifact.tnr, 'tnr', { min: defaults.calibration.minimumRate, max: 1 });
  if (artifact.tpr !== artifact.tp / (artifact.tp + artifact.fn) || artifact.tnr !== artifact.tn / (artifact.tn + artifact.fp)) fail('CALIBRATION_COUNTS_INVALID');
  if ('cohenKappa' in artifact && artifact.cohenKappa!==agreementStats(artifact).cohenKappa) fail('CALIBRATION_COUNTS_INVALID');
  sha256(artifact.recordsSha256, 'recordsSha256');
  if (!Array.isArray(artifact.reviewManifest) || artifact.reviewManifest.length !== artifact.total || new Set(artifact.reviewManifest.map((r) => r.id)).size !== artifact.total) fail('CALIBRATION_MANIFEST_INVALID');
  for (const r of artifact.reviewManifest) {
    nonempty(r.id, 'id', 100); sha256(r.inputSha256, 'inputSha256'); sha256(r.outputSha256, 'outputSha256');
    if (typeof r.humanPass !== 'boolean' || typeof r.judgePass !== 'boolean') fail('CALIBRATION_MANIFEST_INVALID');
    sha256(r.orderEvidenceSha256, 'orderEvidenceSha256');
    if (requireLive) { nonempty(r.reviewerId, 'reviewerId', 100); timestamp(r.reviewedAt, 'reviewedAt'); if (!Array.isArray(r.requestIds) || r.requestIds.length !== 2 || new Set(r.requestIds).size !== 2) fail('CALIBRATION_MANIFEST_INVALID');
      validateRevisionEvidence(r.revisionEvidence, { model, modelRevision, revisionPolicy, context, requestIds: r.requestIds });
    }
  }
  const computed = { tp: 0, fn: 0, tn: 0, fp: 0 };
  for (const r of artifact.reviewManifest) computed[r.humanPass ? r.judgePass ? 'tp' : 'fn' : r.judgePass ? 'fp' : 'tn']++;
  if (Object.keys(computed).some((key) => computed[key] !== artifact[key])) fail('CALIBRATION_COUNTS_INVALID');
  if (requireLive && new Set(artifact.reviewManifest.flatMap((r) => r.requestIds)).size !== artifact.total * 2) fail('CALIBRATION_REQUEST_REUSED');
  if (artifact.repeatStability !== undefined) {
    const {repeats,groups,requestCount} = artifact.repeatStability || {};
    finite(repeats,'repeats',{min:2,max:10,integer:true});
    if (artifact.source!=='live-model' || !Array.isArray(groups) || groups.length!==artifact.total ||
        requestCount!==artifact.total*repeats*2) fail('CALIBRATION_REPEAT_INVALID');
    const seen=new Set();
    for (const [i,group] of groups.entries()) {
      const row=artifact.reviewManifest[i];
      if (group?.id!==row.id || !Array.isArray(group.attempts) || group.attempts.length!==repeats ||
          digest(group.attempts[0]?.requestIds || [])!==digest(row.requestIds) ||
          group.attempts[0]?.orderEvidenceSha256!==row.orderEvidenceSha256) fail('CALIBRATION_REPEAT_INVALID');
      for (const attempt of group.attempts) {
        if (attempt?.candidate!==row.judgePass || typeof attempt.baseline!=='boolean' ||
            attempt.baseline!==group.attempts[0].baseline || !Array.isArray(attempt.requestIds) ||
            attempt.requestIds.length!==2) fail('CALIBRATION_REPEAT_INVALID');
        sha256(attempt.orderEvidenceSha256,'orderEvidenceSha256');
        validateRevisionEvidence(attempt.revisionEvidence,{model,modelRevision,revisionPolicy,context,requestIds:attempt.requestIds});
        for (const id of attempt.requestIds) {
          nonempty(id,'requestId',200);
          if (seen.has(id)) fail('CALIBRATION_REQUEST_REUSED');
          seen.add(id);
        }
      }
    }
  }
  return artifact;
}
