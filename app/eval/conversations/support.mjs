// Optional service-side helpers. Only the service profile selects patterns,
// memory priorities, prompt fields and advice. No grading policy is consulted.
export function createDialogueSupport(input) {
  const { memory, firstStage, fields, style, topics, risks } = structuredClone(input);
  const categories = memory.priorities.map((pattern) => new RegExp(pattern, 'u'));
  const matches = (pattern, value) => !!pattern && new RegExp(pattern, 'u').test(value);
  function retain(facts, limit = memory.limit) {
    if (
      !Array.isArray(facts) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      facts.some((f) => !f?.evidence_ref || typeof f.value !== 'string' || !f.value.trim())
    )
      throw Error('INVALID_FACTS');
    const list = facts.filter((f, i) => !facts.slice(i + 1).some((l) => l.value === f.value));
    if (list.length <= limit) return list;
    const keep = new Set();
    for (const category of categories) {
      if (keep.size >= limit) break;
      const fact = list.findLast((f) => category.test(f.value));
      if (fact) keep.add(fact);
    }
    for (let i = list.length - 1; i >= 0 && keep.size < limit; i--) keep.add(list[i]);
    return list.filter((f) => keep.has(f));
  }
  function guide(context, profile) {
    const c = { ...context };
    if (profile.recall) return c;
    c[fields.style] = style;
    const spec = Object.hasOwn(topics, profile.topic) ? topics[profile.topic] : null;
    if (!spec || (spec.joinedOnly && !profile.joined)) return c;
    const known = profile.needs.filter((f) => f.topic === profile.topic).map((f) => f.value);
    const continued = profile.stage !== firstStage;
    if (spec.request) c[fields.request] = spec.request;
    let turn = spec[continued ? 'continued' : 'first'] ?? c[fields.turn] ?? '';
    turn += spec.append ?? '';
    if (continued) {
      const hint = spec.choose?.find((item) => !item.pattern || matches(item.pattern, known.join(' ')));
      turn += hint?.append ?? '';
      if (matches(spec.whenFirst?.pattern, known[0] ?? '')) turn += spec.whenFirst.append;
    }
    c[fields.turn] = turn + (spec.suffix ?? '');
    if (spec.facts) c[spec.facts] = profile.observations?.map((v) => v.value) ?? known;
    for (const key of spec.omit ?? []) delete c[key];
    return c;
  }
  function risk(topic, text, observations = []) {
    const facts = observations.map((row) => row.value);
    for (const rule of Object.hasOwn(risks, topic) ? risks[topic] : []) {
      if (
        rule.minRepeatedChars &&
        facts.some((f) => f.length >= rule.minRepeatedChars && text.split(f).length > 2)
      )
        return rule.code;
      if (
        rule.ungrounded &&
        Array.from(text.matchAll(new RegExp(rule.ungrounded, 'gu'))).some(
          ([v]) => !facts.some((f) => f.includes(v)),
        )
      )
        return rule.code;
      if (rule.require && !matches(rule.require, text)) return rule.code;
      if (matches(rule.match, text) && !facts.some((f) => matches(rule.unlessFact, f))) return rule.code;
    }
    return null;
  }
  return { retain, guide, risk };
}
