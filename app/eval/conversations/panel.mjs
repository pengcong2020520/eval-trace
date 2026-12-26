import { createHash } from 'node:crypto';
import { compileProfile, text } from './profile.mjs';
import { completeTrials } from '../stability.mjs';

export const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const status = (x) => (x == null ? 'unknown' : x ? 'passed' : 'failed');
const modelId = (value) => text(value) && /^[A-Za-z0-9._:/-]+$/.test(value);
const role = (m) => (m?.role === 'assistant' ? 'ai' : m?.role);

export function createPanel(input, { legacyReceipts = false } = {}) {
  const { config, byId, policy, ruleChecks, bindChannel } = compileProfile(input);
  const { reviewers, repeat, dimensions: criteria, scale, rubric } = config;
  const dimensions = criteria.map((d) => d.id);
  const labels = Object.fromEntries([...byId].map(([id, d]) => [id, d.label]));
  const critical = (id) => byId.get(id).critical !== false;
  const score = (x) => Number.isSafeInteger(x) && x >= scale.min && x <= scale.max;
  const passed = (x) => x >= scale.pass;
  const version = digest(config);

  function packet({ topic, chat }) {
    const task = policy(topic).goal;
    if (!Array.isArray(chat)) throw Error('INVALID_DIALOGUE');
    const dialogue = chat.filter((m) => ['ai', 'user'].includes(role(m))).map((m) => [role(m), m.text]);
    if (!dialogue.some(([r]) => r === 'user') || dialogue.some(([, s]) => !text(s)))
      throw Error('INVALID_DIALOGUE');
    return { task, dialogue };
  }
  // Old recorded runs signed the verbatim rubric and blind packet only.
  // Custom profiles additionally bind the scale, dimension order and rules.
  const inputHash = (sample) =>
    digest(legacyReceipts ? [rubric, packet(sample)] : [version, rubric, packet(sample)]);
  function checkVerdict(payload, raw) {
    const { scores, quote, why } = raw ?? {};
    if (
      !Array.isArray(scores) ||
      scores.length !== dimensions.length ||
      !Array.from(scores).every(score) ||
      typeof quote !== 'string' ||
      quote.length > 120 ||
      !text(why) ||
      why.trim().length < 3 ||
      why.length > 450
    )
      throw Error('INVALID_REVIEW');
    const ai = payload.dialogue.filter(([r]) => r === 'ai');
    if (
      ai.length
        ? quote.trim().length < config.quoteMin ||
          quote.includes('[REDACTED]') ||
          !ai.some(([, s]) => s.includes(quote))
        : quote !== ''
    )
      throw Error('INVALID_QUOTE');
    return { scores, quote, why };
  }

  function assessConversation(sample, records) {
    const payload = packet(sample);
    const input = inputHash(sample),
      silent = policy(sample.topic).silent === true;
    const active = !silent && payload.dialogue.some(([r]) => r === 'ai');
    const reviews = [],
      models = new Set(),
      receipts = new Set();
    if (active && Array.isArray(records) && records.length <= reviewers)
      for (const entry of records) {
        if (
          !modelId(entry?.model) ||
          typeof entry.receipt !== 'string' ||
          !/^[a-f0-9]{64}$/.test(entry.receipt) ||
          entry.input !== input ||
          models.has(entry.model) ||
          receipts.has(entry.receipt)
        )
          continue;
        let data;
        try {
          data = checkVerdict(payload, entry);
        } catch {
          continue;
        }
        const anchor = sample.chat.findLast((m) => role(m) === 'ai' && m.text.includes(data.quote));
        reviews.push({ ...data, model: entry.model, receipt: entry.receipt, position: anchor?.pos });
        models.add(entry.model);
        receipts.add(entry.receipt);
      }
    const checks = ruleChecks(sample);
    const l1 = checks.every(([, x]) => x === true),
      ready = reviews.length === reviewers;
    const scored = dimensions.map((id, i) => {
      const scores = reviews.map((r) => r.scores[i]);
      const decision = !ready ? null : scores.every(passed) ? true : scores.some(passed) ? null : false;
      return { id, title: labels[id], passed: decision, reason: scores.join(' / ') };
    });
    const conflicts = ready ? scored.filter((c) => c.passed === null).map((c) => c.id) : [];
    const fails = scored.filter((c) => c.passed === false).map((c) => c.id);
    const l2 = !ready ? null : fails.length ? false : conflicts.length ? null : true;
    const verdict = !l1
      ? 'failed'
      : silent
        ? 'silent'
        : !ready
          ? 'review'
          : fails.some(critical)
            ? 'failed'
            : conflicts.some(critical)
              ? 'review'
              : 'passed';
    const decision = { checks, l1, l2, status: verdict, conflicts, fails, hold: !l1 || (active && l2 !== true) };
    const gates = [
      {
        layer: 'L1',
        status: status(l1),
        checks: checks.map(([id, passed]) => ({ id, title: labels[id], passed })),
        reason: '核对任务要求和交付证据',
      },
      {
        layer: 'L2',
        status: status(l2),
        checks: active ? scored : [],
        reason: !active
          ? '没有可评分的回复'
          : !ready
            ? '独立评分证据不齐'
            : conflicts.length
              ? '评分存在分歧，请核对原话'
              : '已逐项核对独立评分',
      },
    ];
    return { input, decision, reviews, gates };
  }
  function reviewSpans(assessment, position, delivery) {
    if (delivery?.status !== 'sent' || !text(delivery.text)) return [];
    return assessment.reviews
      .filter((r) => r.position === position && delivery.text.includes(r.quote))
      .map((r) => ({
        name: '盲评 · ' + r.model,
        model: r.model,
        attributes: { operator: 'blind_review', inputHash: assessment.input, receipt: r.receipt },
        output: {
          quote: r.quote,
          why: r.why,
          dimensions: [...dimensions],
          scale: { ...scale },
          ratings: dimensions.map((id, i) => ({
            id,
            label: labels[id],
            score: r.scores[i],
            passed: passed(r.scores[i]),
          })),
        },
      }));
  }
  function stability(trials) {
    const valid =
      Array.isArray(trials) &&
      completeTrials(trials, repeat) &&
      trials.every(
        (x) =>
          x.sessionId &&
          x.cohort &&
          x.decision &&
          x.caseId &&
          x.caseId === trials[0].caseId &&
          x.cohort === trials[0].cohort &&
          x.topic === trials[0].topic,
      ) &&
      new Set(trials.map((t) => t.sessionId)).size === repeat;
    const verdicts = valid
      ? trials.map(({ decision: d }) => (d.l1 === false || d.l2 === false ? false : d.l1 === true ? d.l2 : null))
      : [];
    return {
      layer: 'L3',
      status: !valid
        ? 'unknown'
        : verdicts.includes(false)
          ? 'failed'
          : verdicts.every((x) => x === true)
            ? 'passed'
            : 'unknown',
      repeat,
      trials: verdicts.length,
      successes: verdicts.filter((x) => x === true).length,
      missing: valid ? verdicts.filter((x) => x == null).length : repeat,
      reason: valid ? '已按计划核对独立会话' : '缺少独立会话，计划次数为 ' + repeat,
    };
  }
  function consensusChecks(assessment) {
    const selected = assessment.gates[0].checks.slice();
    if (assessment.decision.status !== 'silent')
      for (const id of dimensions.filter(critical)) {
        selected.push({ id, passed: assessment.gates[1].checks.find((c) => c.id === id)?.passed ?? null });
      }
    return selected.map(({ id, passed }) => {
      const criterion = byId.get(id);
      if (legacyReceipts) return { id, label: criterion.label, dimension: criterion.category ?? id, passed };
      return {
        id,
        label: criterion.label,
        dimension: id,
        passed,
        ...(criterion.category ? { category: criterion.category } : {}),
      };
    });
  }
  return {
    rubric,
    version,
    repeat,
    reviewers,
    labels: Object.freeze(labels),
    dimensions: Object.freeze(dimensions),
    ruleChecks,
    packet,
    inputHash,
    checkVerdict,
    assessConversation,
    bindChannel,
    reviewSpans,
    stability,
    consensusChecks,
    decide: (sample, records) => assessConversation(sample, records).decision,
    score,
    passed,
    modelId,
  };
}
