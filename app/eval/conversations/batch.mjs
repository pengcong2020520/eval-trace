import { createPanel, digest } from './panel.mjs';
import { isReply, text } from './profile.mjs';

// Profiles belong to the trusted caller. Recorded rows are data only.
export function createConversationEvaluator(profile, options) {
  const panel = createPanel(profile, options);
  const { reviewers: count, repeat, dimensions, modelId, passed } = panel;
  function assessBatch(rows, reviewers) {
    if (
      !Array.isArray(reviewers) ||
      reviewers.length !== count ||
      new Set(reviewers).size !== count ||
      !reviewers.every(modelId)
    )
      throw Error('REVIEW_PANEL_REQUIRED');
    if (!Array.isArray(rows) || !rows.length) throw Error('EMPTY_BATCH');
    const sessions = new Set(),
      receipts = new Set(),
      attempts = new Set(),
      groups = new Map();
    const results = rows.map(({ sample, records }) => {
      const { caseId, trial, cohort, sessionId, topic, chat } = sample;
      if (
        !text(caseId) ||
        !text(sessionId) ||
        !text(cohort) ||
        !Number.isSafeInteger(trial) ||
        trial < 1 ||
        trial > repeat ||
        (sample.repeat !== undefined && sample.repeat !== repeat)
      )
        throw Error('INVALID_ATTEMPT');
      const key = digest([caseId, cohort]),
        attempt = digest([key, trial]);
      if (sessions.has(sessionId) || attempts.has(attempt)) throw Error('REUSED_ATTEMPT');
      sessions.add(sessionId);
      attempts.add(attempt);
      if (!Array.isArray(chat)) throw Error('INVALID_DIALOGUE');
      const messages = chat.filter(isReply);
      if (
        messages.some((m) => !Number.isInteger(m.pos) || m.pos <= 0) ||
        new Set(messages.map((m) => m.pos)).size !== messages.length
      )
        throw Error('AMBIGUOUS_DELIVERY');
      const assessment = panel.assessConversation(
        sample,
        (records ?? []).filter((r) => reviewers.includes(r?.model)),
      );
      for (const { receipt } of assessment.reviews) {
        if (receipts.has(receipt)) throw Error('REUSED_REVIEW');
        receipts.add(receipt);
      }
      const result = { caseId, trial, cohort, sessionId, topic, repeat, ...assessment };
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      if (group.length && group[0].topic !== topic) throw Error('MIXED_TOPIC');
      group.push(result);
      return result;
    });
    for (const group of groups.values()) {
      const gate = panel.stability(group);
      for (const result of group) result.gates.push(gate);
    }
    return results;
  }
  function compareLabels(results, annotations) {
    const index = new Map(results.map((r) => [r.sessionId, r])),
      seen = new Set();
    return annotations.map(({ sessionId, input, dimension, score }) => {
      const result = index.get(sessionId),
        key = digest([sessionId, dimension]);
      if (
        !result ||
        result.input !== input ||
        !dimensions.includes(dimension) ||
        !panel.score(score) ||
        seen.has(key)
      )
        throw Error('INVALID_ANNOTATION');
      seen.add(key);
      const scores = result.reviews.map((r) => r.scores[dimensions.indexOf(dimension)]);
      const agrees = (compare) => (scores.length === count ? scores.every(compare) : null);
      return {
        sessionId,
        dimension,
        score,
        scores,
        exact: agrees((s) => s === score),
        binary: agrees((s) => passed(s) === passed(score)),
      };
    });
  }
  function audit({ reviewers, rows, annotations = [] }) {
    if (!Array.isArray(rows) || !rows.length) throw Error('EMPTY_BATCH');
    const results = assessBatch(rows, reviewers);
    const alignment = compareLabels(results, annotations);
    const sessions = results.map((r, i) => {
      const { chat } = rows[i].sample;
      const evidence = chat
        .filter(isReply)
        .flatMap(({ pos, text }) =>
          panel
            .reviewSpans(r, pos, { status: 'sent', text })
            .map((span) => ({ position: pos, stage: 'judge', span })),
        );
      const { reviews, ...summary } = r;
      if (evidence.length !== reviews.length) throw Error('EVIDENCE_UNBOUND');
      return { ...summary, checks: panel.consensusChecks(r), evidence };
    });
    return { scope: 'diagnostic_only', profileHash: panel.version, sessions, alignment };
  }
  return Object.freeze({ ...panel, assessBatch, compareLabels, audit });
}
