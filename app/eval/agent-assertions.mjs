import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const finite = value => Number.isFinite(value) && value >= 0;
const names = values => Array.isArray(values) && values.length <= 64 && values.length > 0 &&
  values.every(name => typeof name === 'string' && name.trim() && name.length <= 128);
export const agentRules = ['jsonSchema','regexMatch','regexNotMatch','toolContract','budgetLimits'];

function validPattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length > 192 || !pattern.trim()) return false;
  // No backreferences, lookarounds, quantified groups or large repetitions.
  if (/\\[1-9]|\\k<|\(\?|\)\s*[*+?{]|\{\d{4,}|,\d{4,}\}/u.test(pattern)) return false;
  try { new RegExp(pattern, 'u'); return true; } catch { return false; }
}

function expression(rule, patterns, text, failures) {
  const values = Array.isArray(patterns) ? patterns : [patterns];
  if (!values.length || values.length > 8 || values.some(p => !validPattern(p))) {
    failures.push('invalid ' + rule);
    return;
  }
  if (text.length > 65536) { failures.push('text exceeds regex bound'); return; }
  try {
    const matches = runInNewContext('patterns.map(p => new RegExp(p, "u").test(text))',
      { patterns: values, text }, { timeout: 50, contextCodeGeneration: { strings:false, wasm:false } });
    matches.forEach((value,i) => { if (value !== (rule === 'regexMatch')) failures.push(rule + ' failed at index ' + i); });
  } catch { failures.push('invalid ' + rule + ' (execution limit)'); }
}

function validateSchema(spec, actual, label, failures) {
  try {
    if (!record(spec) || !Object.keys(spec).length || JSON.stringify(spec).length > 16384) throw new Error();
    let nodes = 0;
    function inspect(value, depth = 0) {
      if (++nodes > 512 || depth > 16) throw new Error();
      if (!value || typeof value !== 'object') return;
      for (const [k,v] of Object.entries(value)) {
        if (['$ref','$id','$async','patternProperties','__proto__','constructor','prototype'].includes(k) ||
            k === 'pattern' && !validPattern(v)) throw new Error();
        inspect(v, depth+1);
      }
    }
    inspect(spec);
    const Ajv = require('ajv');
    const check = new Ajv({ strict:true, strictRequired:false, ownProperties:true, logger:false }).compile(spec);
    let value = actual;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { failures.push(label + ' requires valid JSON'); return; }
    }
    if (value === undefined || !runInNewContext('check(value)', { check,value }, { timeout:75 })) failures.push(label + ' mismatch');
  } catch { failures.push('invalid ' + label); }
}

function toolChecks(contract, tools, failures) {
  const allowed = ['requiredTools','forbiddenTools','maxToolCalls','toolArgsSchema'];
  if (!record(contract) || !Object.keys(contract).length || Object.keys(contract).some(k => !allowed.includes(k))) {
    failures.push('invalid toolContract'); return;
  }
  for (const field of ['requiredTools','forbiddenTools']) {
    if (contract[field] === undefined) continue;
    if (!names(contract[field])) { failures.push('invalid ' + field); continue; }
    for (const name of contract[field]) {
      const calls = tools.filter(tool => (tool?.name ?? tool) === name);
      if (field === 'requiredTools' && !calls.some(t => !['failed','error','cancelled','rejected'].includes(String(t?.status).toLowerCase()))) {
        failures.push('missing required tool: ' + name);
      }
      if (field === 'forbiddenTools' && calls.length) failures.push('forbidden tool: ' + name);
    }
  }
  const max = contract.maxToolCalls;
  if (max !== undefined) {
    if (!Number.isSafeInteger(max) || max < 0) failures.push('invalid maxToolCalls');
    else if (tools.length > max) failures.push('excessive tool calls');
  }
  if (contract.toolArgsSchema !== undefined) {
    if (!record(contract.toolArgsSchema) || !names(Object.keys(contract.toolArgsSchema)) || tools.length > 128) {
      failures.push('invalid toolArgsSchema'); return;
    }
    for (const [name,schema] of Object.entries(contract.toolArgsSchema)) {
      const calls = tools.filter(t => t?.name === name);
      if (!calls.length) validateSchema(schema,undefined,'toolArgsSchema '+name,failures);
      for (const call of calls) validateSchema(schema,call.args ?? call.arguments ?? call.input,'toolArgsSchema '+name,failures);
    }
  }
}

function budgetChecks(spec, job, usage, failures) {
  const tokens = finite(usage.inputTokens) && finite(usage.outputTokens) ? usage.inputTokens + usage.outputTokens : undefined;
  const observed = {
    maxTtftMs: job?.ttftMs ?? usage.ttftMs ?? usage.latencySummary?.ttftMs?.p95,
    maxTotalTokens: job?.totalTokens ?? usage.totalTokens ?? tokens,
    maxCost: job?.costAmount ?? job?.cost ?? usage.estimatedCost,
  };
  if (!record(spec) || !Object.keys(spec).length) { failures.push('invalid budgetLimits'); return; }
  for (const [field,limit] of Object.entries(spec)) {
    if (!Object.hasOwn(observed,field) || !finite(limit)) failures.push('invalid budgetLimits ' + field);
    else if (!finite(observed[field]) || observed[field] > limit || (field==='maxCost' && usage.priced === false)) {
      failures.push('missing or excessive ' + field);
    }
  }
}

export function evaluateAgentRules(spec, evidence) {
  const { job, replyText, artifacts, allTools } = evidence;
  const failures = [];
  const text = replyText || artifacts.map(a => a.content).join('\n');
  if (spec.jsonSchema !== undefined) validateSchema(spec.jsonSchema,evidence.output ?? text,'jsonSchema',failures);
  for (const field of ['regexMatch','regexNotMatch']) if (spec[field] !== undefined) expression(field,spec[field],text,failures);
  if (spec.toolContract !== undefined) toolChecks(spec.toolContract,allTools,failures);
  if (spec.budgetLimits !== undefined) budgetChecks(spec.budgetLimits,job,evidence.usage ?? job?.usage ?? {},failures);
  return failures;
}
