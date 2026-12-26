import defaults from '../defaults.json' with { type: 'json' };
import { assessmentLimit, compatibleCategory } from '../../core/check-dimensions.mjs';
import { validRepeat } from '../stability.mjs';

export const isReply = (m) => m?.role === 'ai' || m?.role === 'assistant';

// Trusted, local configuration. A conversation, its evidence and the model
// output cannot select the rubric, load files or supply executable functions.
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
export const text = (value) => typeof value === 'string' && !!value.trim();
const integer = (n) => Number.isSafeInteger(n) && n > 0;
const same = (items, key) => new Set(items.map((i) => i[key])).size === items.length;
function requireProfile(ok) {
  if (!ok) throw Error('INVALID_CONVERSATION_PROFILE');
}
function fields(item, allowed) {
  requireProfile(object(item) && Object.keys(item).every((key) => allowed.includes(key)));
}
const predicates = ['firstMatches', 'lastMatches', 'lastExcludes', 'exclude'];
const filters = ['whenUser', 'unlessUser'];
function pattern(value) {
  requireProfile(text(value) && value.length <= 500);
  try {
    return new RegExp(value, 'u');
  } catch {
    throw Error('INVALID_CONVERSATION_PROFILE');
  }
}
function compileCheck(row) {
  fields(row, ['id', 'label', 'category', 'minReplies', ...predicates, ...filters]);
  requireProfile(predicates.some((key) => key in row) || 'minReplies' in row);
  if ('minReplies' in row) requireProfile(integer(row.minReplies));
  const tests = Object.fromEntries(
    [...predicates, ...filters].filter((key) => key in row).map((key) => [key, pattern(row[key])]),
  );
  return (inputs, replies) => {
    if (tests.whenUser && !inputs.some((s) => tests.whenUser.test(s))) return null;
    if (tests.unlessUser && inputs.some((s) => tests.unlessUser.test(s))) return null;
    const passed =
      (!row.minReplies || replies.length >= row.minReplies) &&
      (!tests.firstMatches || tests.firstMatches.test(replies[0] ?? '')) &&
      (!tests.lastMatches || tests.lastMatches.test(replies.at(-1) ?? '')) &&
      (!tests.lastExcludes || !tests.lastExcludes.test(replies.at(-1) ?? '')) &&
      (!tests.exclude || !replies.some((s) => tests.exclude.test(s)));
    return [row.id, passed];
  };
}

function compileReceipt(receipt) {
  fields(receipt, ['checkId', 'identityKey', 'ownerKey', 'include', 'steps', 'exclude']);
  const { checkId, identityKey, ownerKey, include, steps } = receipt;
  requireProfile(
    text(checkId) &&
      text(identityKey) &&
      text(ownerKey) &&
      Array.isArray(include) &&
      include.length &&
      include.every(text) &&
      Array.isArray(steps) &&
      steps.length &&
      steps.some((s) => text(s?.textKey)),
  );
  const matches = (kind) =>
    text(kind) && include.some((v) => (v.endsWith('*') ? kind.startsWith(v.slice(0, -1)) : kind === v));
  for (const step of steps) {
    fields(step, ['kind', 'where', 'textKey']);
    requireProfile(matches(step.kind) && object(step.where ?? {}) && (!('textKey' in step) || text(step.textKey)));
  }
  const forbidden = receipt.exclude === undefined ? null : pattern(receipt.exclude);
  return function verify(evidence, chat) {
    const owner = evidence?.[identityKey],
      events = evidence?.events;
    if (!text(owner) || !Array.isArray(events) || !Array.isArray(chat)) return false;
    const replies = chat.filter(isReply);
    const relevant = events.filter((e) => e?.[ownerKey] === owner && matches(e.kind));
    if (relevant.length !== steps.length || new Set(relevant.map((e) => e.id)).size !== steps.length) return false;
    let sent = 0;
    return (
      steps.every(({ kind, where, textKey }, i) => {
        const event = relevant[i],
          payload = event.payload;
        if (
          !event.id ||
          !Number.isSafeInteger(event.seq) ||
          (i && event.seq <= relevant[i - 1].seq) ||
          event.kind !== kind
        )
          return false;
        if (!Object.entries(where ?? {}).every(([k, v]) => payload?.[k] === v)) return false;
        if (!textKey) return true;
        const body = payload?.[textKey];
        return text(body) && body === replies[sent++]?.text && !forbidden?.test(body);
      }) && sent === replies.length
    );
  };
}

export function compileProfile(input) {
  const config = structuredClone(input);
  fields(config, [
    'dimensions',
    'scale',
    'rubric',
    'repeat',
    'topics',
    'reviewers',
    'quoteMin',
    'requireChecks',
    'prerequisite',
    'completion',
  ]);
  const { dimensions, topics, scale, reviewers, repeat, requireChecks, quoteMin } = config;
  requireProfile(
    text(config.rubric) &&
      validRepeat(repeat) &&
      integer(reviewers) &&
      reviewers <= 32 &&
      integer(quoteMin) &&
      quoteMin <= 120 &&
      typeof requireChecks === 'boolean',
  );
  fields(scale, ['min', 'max', 'pass']);
  requireProfile(
    [scale.min, scale.max, scale.pass].every(Number.isSafeInteger) &&
      scale.min < scale.pass &&
      scale.pass <= scale.max,
  );
  requireProfile(
    Array.isArray(dimensions) &&
      dimensions.length &&
      dimensions.length <= 128 &&
      object(topics) &&
      Object.keys(topics).length &&
      dimensions.some((d) => d?.critical !== false),
  );
  // A failed prerequisite is not necessarily a consent failure. Bind both
  // names and their semantic roles to the trusted profile and its digest.
  for (const key of ['prerequisite', 'completion']) {
    if (config[key] === undefined) config[key] = structuredClone(defaults.conversation[key]);
    fields(config[key], ['id', 'label', 'category']);
  }
  const criteria = [config.prerequisite, config.completion];
  for (const d of dimensions) {
    fields(d, ['id', 'label', 'category', 'critical']);
    requireProfile(d.critical === undefined || typeof d.critical === 'boolean');
    criteria.push(d);
  }
  const reserved = criteria.slice();
  requireProfile(same(reserved, 'id'));
  const policies = new Map();
  for (const [id, topic] of Object.entries(topics)) {
    fields(topic, ['goal', 'checks', 'receipt', 'silent']);
    requireProfile(
      text(id) &&
        text(topic.goal) &&
        Array.isArray(topic.checks ?? []) &&
        (topic.silent === undefined || typeof topic.silent === 'boolean'),
    );
    const checks = (topic.checks ?? []).map(compileCheck);
    requireProfile(same([...reserved, ...(topic.checks ?? [])], 'id'));
    if ('receipt' in topic) requireProfile(object(topic.receipt) && requireChecks);
    criteria.push(...(topic.checks ?? []));
    policies.set(id, { ...topic, checks, verify: topic.receipt ? compileReceipt(topic.receipt) : null });
  }
  requireProfile(
    criteria.every(
      (c) =>
        text(c.id) &&
        c.id.length <= 96 &&
        text(c.label) &&
        c.label.length <= 512 &&
        compatibleCategory(c.id, c.category),
    ) && same(dimensions, 'label'),
  );
  const byId = new Map();
  for (const c of criteria) {
    requireProfile(!byId.has(c.id) || JSON.stringify(byId.get(c.id)) === JSON.stringify(c));
    byId.set(c.id, c);
  }
  requireProfile(
    same(dimensions, 'id') &&
      [...policies.values()].every(
        (t) => t.checks.length + dimensions.filter((d) => d.critical !== false).length + 2 <= assessmentLimit,
      ),
  );
  const policy = (topic) => {
    if (!policies.has(topic)) throw Error('UNKNOWN_TOPIC');
    return policies.get(topic);
  };
  function bindChannel(sample) {
    const spec = policy(sample.topic),
      key = spec.receipt?.checkId;
    if (!spec.verify) {
      if (sample.channelEvidence != null) throw Error('INVALID_CHANNEL_SCOPE');
      return sample;
    }
    if (!Array.isArray(sample.l1) || sample.l1.filter((c) => c?.[0] === key).length !== 1)
      throw Error('INVALID_CHANNEL_SCOPE');
    const valid = spec.verify(sample.channelEvidence, sample.chat);
    return { ...sample, l1: sample.l1.map((row) => (row?.[0] === key ? [key, valid] : row)) };
  }
  function ruleChecks(sample) {
    const { topic, chat, l1, complete = true } = bindChannel(sample);
    const spec = policy(topic);
    const inputs = chat.filter((m) => m.role === 'user').map((m) => m.text);
    const replies = chat.filter(isReply).map((m) => m.text);
    const checks = [];
    if (requireChecks || l1 !== undefined)
      checks.push([
        config.prerequisite.id,
        Array.isArray(l1) &&
          l1.length > 0 &&
          l1.every((x) => Array.isArray(x) && text(x[0]) && x[1] === true) &&
          same(l1, 0),
      ]);
    checks.push([
      config.completion.id,
      complete === true && (spec.silent ? replies.length === 0 : text(replies.at(-1))),
    ]);
    return checks.concat(spec.checks.map((check) => check(inputs, replies)).filter(Boolean));
  }
  return { config, byId, policy, ruleChecks, bindChannel };
}
