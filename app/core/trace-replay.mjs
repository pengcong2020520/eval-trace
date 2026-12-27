// Deliberately finite operators. Evidence is data, never a program or a URL.
import { hash, isObject, json, reject, requireValue } from './contracts.mjs';

const operators = new Set(['tail', 'select', 'containsAny']);
const text = s => typeof s === 'string' && s.length > 0 && s.length <= 2048;
const limit = n => Number.isSafeInteger(n) && n > 0 && n <= 256;
const same = (a,b) => json(a) === json(b);
const fingerprint = span => hash(json([span.traceId,span.spanId,span.attributes.operator,span.input,span.output]));

function execute(operator, input) {
  if (operator === 'containsAny') {
    return { passed: input.terms.some(term => input.text.includes(term)) };
  }
  if (operator === 'tail') {
    const kept = input.items.slice(-input.limit);
    return { ids: kept.map(item => item.id), text: kept.map(item => item.text).join(input.separator ?? '\n') };
  }
  const eligible = item => !input.existing.includes(item.key);
  const items = input.deduplicate === 'first' ? input.items.filter(eligible) : input.items;
  return { ids: items.slice(0,input.limit).filter(eligible).map(item => item.id) };
}

function valid(operator, input) {
  if (!isObject(input)) return false;
  if (operator === 'containsAny') return typeof input.text === 'string' && Array.isArray(input.terms) &&
    input.terms.length > 0 && input.terms.length <= 64 && input.terms.every(text);
  if (!limit(input.limit) || !Array.isArray(input.items) || input.items.length > 256 ||
      !input.items.every(item => isObject(item) && text(item.id)) ||
      new Set(input.items.map(item => item.id)).size !== input.items.length) return false;
  if (operator === 'tail') return input.items.every(item => text(item.text)) &&
    (input.separator == null || typeof input.separator === 'string' && input.separator.length <= 8);
  return ['first','last'].includes(input.deduplicate) && Array.isArray(input.existing) &&
    input.existing.length <= 256 && input.existing.every(text) && input.items.every(item => text(item.key));
}

// Candidate and controls may differ in data, but all other operator
// parameters must stay fixed, including on a tracked build.
export function fixedSetting(node,field){
  if(node.attributes.operator==='tail')return hash(json(node.input?.separator??'\n'));
  return hash(json(node.input?.[field==='limit'?'deduplicate':'limit']??null));
}

export function replayPlan(span) {
  const operator = span.attributes?.operator;
  if (!operators.has(operator)) return null;
  const { spanId, input, output } = span;
  const unavailable = reason => ({ spanId, operator, reason });
  if (span.truncated || span.status === 'ERROR' || !valid(operator,input) || !isObject(output) ||
      /\[REDACTED\]/.test(json([input,output]))) return unavailable('missing_evidence');
  const baseline = execute(operator,input);
  if (!Object.entries(baseline).every(([key,value]) => same(value,output[key])))
    return unavailable('baseline_mismatch');
  const etag = fingerprint(span);
  let field, original, suggested;
  if (operator === 'tail') {
    field = 'limit'; original = input.limit;
    suggested = Math.min(input.items.length, input.limit+1);
    if (suggested <= original) return unavailable('nothing_dropped');
  } else if (operator === 'select') {
    field = 'deduplicate'; original = input.deduplicate;
    suggested = original === 'last' ? 'first' : 'last';
  } else {
    if (baseline.passed) return unavailable('already_matched');
    field = 'prefix'; original = ''; suggested = input.terms[0];
  }
  return { spanId, operator, etag, field, original, suggested };
}

export function replaySpan(span, change) {
  let plan = replayPlan(span);
  if (plan?.operator==='select' && !plan.reason && isObject(change?.set) && Object.hasOwn(change.set,'limit'))
    plan={...plan,field:'limit',original:span.input.limit};
  if (!plan || plan.reason) reject(409,'REPLAY_NOT_VERIFIABLE');
  requireValue(isObject(change) && isObject(change.set) && Object.keys(change.set).length === 1 &&
    Object.hasOwn(change.set,plan.field) && Object.keys(change).every(k => ['spanId','etag','set'].includes(k)) &&
    change.spanId === span.spanId, 'SINGLE_VARIABLE_REQUIRED');
  if (plan.etag !== change.etag) reject(409,'STALE_EVIDENCE');
  const { operator, field, original, etag } = plan;
  const value = change.set[field], input = span.input;
  requireValue(value !== original && (field === 'limit' ? limit(value) && value <= input.items.length
    : field === 'prefix' ? input.terms.includes(value) : ['first','last'].includes(value)), 'INVALID_VARIABLE');
  const modified = field === 'prefix' ? { ...input, text: value+'\n'+input.text } : { ...input, [field]:value };
  const before = execute(operator,input), after = execute(operator,modified);
  return { traceId:span.traceId, spanId:span.spanId, operator, etag, field, original, value, before, after,
    inputDigest:hash(json(input)), changed:!same(before,after), verifiedBaseline:true,
    added:(after.ids ?? []).filter(id => !before.ids.includes(id)),
    removed:(before.ids ?? []).filter(id => !after.ids.includes(id)),
    scope:'local_transform_only', externalCalls:0 };
}
