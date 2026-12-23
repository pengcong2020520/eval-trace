// Offline inputs are simulated dialogues with observed delivery receipts.
// No network or provider configuration is needed to audit a recorded run.
import { assessConversation, stability, labels } from './evidence.mjs';
import { bindChannel } from './channel.mjs';
import { digest, dimensions } from './assessment.mjs';

export function assessBatch(rows, reviewers) {
  if (!Array.isArray(reviewers) || reviewers.length !== 2 ||
      new Set(reviewers).size !== 2 || reviewers.some(m => typeof m !== 'string' || !m.trim())) {
    throw Error('REVIEW_PANEL_REQUIRED');
  }
  const sessions = new Set(), receipts = new Set(), attempts = new Set(), groups = new Map();
  const results = rows.map(({sample, records}) => {
    const {caseId, trial, cohort, sessionId, topic, chat} = sample;
    if (!caseId || !sessionId || !['baseline','candidate'].includes(cohort) || ![1,2,3].includes(trial)) {
      throw Error('INVALID_ATTEMPT');
    }
    const key = digest([caseId, cohort]), attempt = digest([key, trial]);
    if (sessions.has(sessionId) || attempts.has(attempt)) throw Error('REUSED_ATTEMPT');
    sessions.add(sessionId);
    attempts.add(attempt);
    const messages = chat.filter(m => m.role === 'ai');
    if (messages.some(m => !Number.isInteger(m.pos) || m.pos <= 0) ||
        new Set(messages.map(m => m.pos)).size !== messages.length) throw Error('AMBIGUOUS_DELIVERY');

    const assessment = assessConversation(bindChannel(sample), (records ?? []).filter(r => reviewers.includes(r?.model)));
    for (const r of assessment.reviews) {
      if (receipts.has(r.receipt)) throw Error('REUSED_REVIEW');
      receipts.add(r.receipt);
    }
    const result = {caseId, trial, cohort, sessionId, topic, ...assessment};
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key);
    if (group.length && group[0].topic !== topic) throw Error('MIXED_TOPIC');
    group.push(result);
    return result;
  });
  for (const group of groups.values()) {
    const gate = stability(group);
    for (const result of group) result.gates.push(gate);
  }
  return results;
}

// The original independent task checks remain separate. Only add these rows
// when the displayed business measure is explicitly the panel consensus.
export function consensusChecks(assessment) {
  const {decision, gates} = assessment;
  const checks = gates[0].checks.map(({id,title,passed}) => ({
    id, label:title, dimension:({channel:'consent', completed:'delivery', workContext:'facts',
      sleepRecord:'delivery', continued:'delivery'})[id] ?? 'safety', passed
  }));
  if (decision.status !== 'silent') {
    for (const id of dimensions.filter(id => id !== 'tone')) {
      const row = gates[1].checks.find(c => c.id === id);
      checks.push({id, label:labels[id], dimension:id === 'fit' ? 'intent' : id, passed:row?.passed ?? null});
    }
  }
  return checks;
}

// Human labels are scoped to one reviewed dimension of this exact output.
// Missing or conflicting votes never count as a match.
export function compareLabels(results, annotations) {
  const index = new Map(results.map(r => [r.sessionId,r]));
  const seen = new Set();
  return annotations.map(({sessionId,input,dimension,score}) => {
    const result = index.get(sessionId);
    const key = digest([sessionId,dimension]);
    if (!result || result.input !== input || !dimensions.includes(dimension) ||
        ![0,1,2].includes(score) || seen.has(key)) throw Error('INVALID_ANNOTATION');
    seen.add(key);
    const scores = result.reviews.map(r => r.scores[dimensions.indexOf(dimension)]);
    const agrees = compare => scores.length === 2 ? scores.every(compare) : null;
    return {sessionId,dimension,score,scores,exact:agrees(s => s === score),
      binary:agrees(s => (s === 2) === (score === 2))};
  });
}
