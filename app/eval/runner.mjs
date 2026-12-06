import { randomUUID } from 'node:crypto';
import { validateDataset } from './dataset.mjs';
import { SlotPool } from './slot-pool.mjs';
import { endpoint, nonempty, finite, digest, fail } from './validation.mjs';
import { passHatK, percentile } from './metrics.mjs';
import { evaluateL1Assertions } from './l1-assertions.mjs';
import { normalizeAttachments } from '../runtime/media.mjs';

const compositionKeys = new Set(['message:system', 'message:developer', 'message:user', 'message:assistant', 'message:tool', 'message:other',
  'function_call', 'function_call_output', 'reasoning', 'image', 'computer_call', 'computer_call_output', 'other']);
function safePart(value) {
  return value && Number.isSafeInteger(value.characters) && value.characters >= 0 && Number.isSafeInteger(value.items) && value.items >= 0
    ? { characters: value.characters, items: value.items } : null;
}
function safeComposition(value) {
  const instructions = safePart(value?.instructions), tools = safePart(value?.tools);
  if (!instructions || !tools || !value.input || typeof value.input !== 'object' || Array.isArray(value.input)) return null;
  const input = {};
  for (const [kind, part] of Object.entries(value.input)) {
    if (!compositionKeys.has(kind) || !safePart(part)) return null;
    input[kind] = safePart(part);
  }
  return { instructions, tools, input };
}
function safeTelemetry(usage) {
  if (!Number.isSafeInteger(usage?.generationCount) || usage.generationCount < 0 ||
      !Array.isArray(usage.telemetry?.requests) || usage.telemetry.requests.length !== usage.generationCount) return null;
  const requests = [];
  for (const item of usage.telemetry.requests) {
    const composition = safeComposition(item?.composition);
    if (!Number.isSafeInteger(item?.requestIndex) || item.requestIndex < 1 || !['completed', 'failed'].includes(item.status) || !composition ||
        (item.ttftMs !== null && (!Number.isFinite(item.ttftMs) || item.ttftMs < 0)) ||
        (item.elapsedMs !== null && (!Number.isFinite(item.elapsedMs) || item.elapsedMs < 0))) return null;
    requests.push({ requestIndex: item.requestIndex, status: item.status, ttftMs: item.ttftMs, elapsedMs: item.elapsedMs, composition });
  }
  return { requests };
}
const validSubset = (part, total) => Number.isSafeInteger(part) && part >= 0 && part <= total;
const quantiles = (values, levels) => values.length ? Object.fromEntries(levels.map(([name, q]) => [name, percentile(values, q)])) : Object.fromEntries(levels.map(([name]) => [name, null]));

export function summarizeRuntimeEvidence(trials) {
  const receipts = trials.map((trial) => trial.usage || trial.observedUsage);
  const counted = receipts.filter((u) => Number.isSafeInteger(u?.generationCount) && u.generationCount >= 0);
  const countComplete = trials.length > 0 && trials.every((trial) => trial.usage && Number.isSafeInteger(trial.usage.generationCount) && trial.usage.generationCount >= 0);
  const nativeModelApiCalls = countComplete ? counted.reduce((sum, u) => sum + u.generationCount, 0) : null;
  const knownPartialNativeModelApiCalls = counted.length ? counted.reduce((sum, u) => sum + u.generationCount, 0) : null;
  const nativeModelApiCallsReasonCodes = countComplete ? [] : [trials.some((trial) => trial.observedUsage) ? 'NATIVE_MODEL_API_CALLS_PARTIAL' : 'NATIVE_MODEL_API_CALLS_UNAVAILABLE'];
  const requests = receipts.flatMap((u) => safeTelemetry(u)?.requests || []);
  const ttft = requests.map((r) => r.ttftMs).filter((value) => Number.isFinite(value));
  const steps = trials.flatMap((trial) => Array.isArray(trial.stepElapsedMs) ? trial.stepElapsedMs.filter((value) => Number.isFinite(value) && value >= 0) : []);
  const latencySummary = { ttftMs: quantiles(ttft, [['p50', .5], ['p95', .95]]), stepExecutionMs: quantiles(steps, [['p50', .5], ['p95', .95], ['p99', .99]]),
    observedTtftCount: ttft.length, observedStepCount: steps.length, reasonCodes: [...(!ttft.length ? ['TTFT_UNAVAILABLE'] : []), ...(!steps.length ? ['STEP_LATENCY_UNAVAILABLE'] : [])] };
  const firstRequestComposition = requests[0]?.composition || null;
  const tokensComplete = trials.length > 0 && trials.every((trial) => trial.usage && validSubset(trial.usage.cachedInputTokens, trial.usage.inputTokens) && validSubset(trial.usage.reasoningTokens, trial.usage.outputTokens));
  const inputTokens = tokensComplete ? trials.reduce((sum, trial) => sum + trial.usage.inputTokens, 0) : 0;
  const outputTokens = tokensComplete ? trials.reduce((sum, trial) => sum + trial.usage.outputTokens, 0) : 0;
  const tokenEfficiency = { cacheHitRate: tokensComplete && inputTokens > 0 ? trials.reduce((sum, trial) => sum + trial.usage.cachedInputTokens, 0) / inputTokens : null,
    reasoningShare: tokensComplete && outputTokens > 0 ? trials.reduce((sum, trial) => sum + trial.usage.reasoningTokens, 0) / outputTokens : null,
    firstRequestComposition, reasonCodes: [...(!tokensComplete || !inputTokens ? ['CACHE_HIT_RATE_UNAVAILABLE'] : []),
      ...(!tokensComplete || !outputTokens ? ['REASONING_SHARE_UNAVAILABLE'] : []), ...(!firstRequestComposition ? ['REQUEST_COMPOSITION_UNAVAILABLE'] : [])] };
  return { nativeModelApiCalls, knownPartialNativeModelApiCalls, nativeModelApiCallsReasonCodes, latencySummary, tokenEfficiency };
}

export function taskUsage(turns, taskId, { requireLive = false, variant = null } = {}) {
  const actual = turns.filter((t) => t.taskId === taskId);
  if (!actual.length) fail('EVAL_TASK_EVIDENCE_MISSING');
  let cost = 0, inputTokens = 0, outputTokens = 0, currency = null;
  let goCash = 0, goList = 0, goAllowance = 0, subscriptionAllocation = 0, hasGo = false, allocationKnown = true;
  const pricingSources = new Set();
  let generationCount = 0, cachedInputTokens = 0, reasoningTokens = 0, telemetryComplete = true, tokensComplete = true;
  const requests = [];
  for (const t of actual) {
    const u = t.usage;
    if (!u) fail('EVAL_COST_MISSING');
    if (u.accountingComplete === false) fail('EVAL_COST_INCOMPLETE');
    finite(u.estimatedCost, 'estimatedCost'); finite(u.inputTokens, 'inputTokens', { integer: true }); finite(u.outputTokens, 'outputTokens', { integer: true });
    if (typeof u.currency !== 'string' || !/^[A-Z]{3}$/.test(u.currency)) fail('EVAL_CURRENCY_REQUIRED');
    if (currency && currency !== u.currency) fail('EVAL_CURRENCY_MISMATCH'); currency = u.currency;
    if (requireLive && (u.source !== 'live-model' || u.priced !== true || !['configured-model-rates', 'provider-reported-go'].includes(u.pricingSource))) fail('EVAL_LIVE_USAGE_REQUIRED');
    if (requireLive && u.pricingSource === 'provider-reported-go') {
      if (u.currency !== 'USD' || u.allowanceUnit !== 'provider-defined' || u.billedCashCostUsd !== u.estimatedCost) fail('EVAL_GO_BILLING_INVALID');
      finite(u.billedCashCostUsd, 'reported cash'); finite(u.listCostUsd, 'reported list cost'); finite(u.reportedAllowance, 'reported allowance');
      hasGo = true; goCash += u.billedCashCostUsd; goList += u.listCostUsd; goAllowance += u.reportedAllowance;
      if (u.subscriptionAllocation === null || u.subscriptionAllocation === undefined) allocationKnown = false;
      else subscriptionAllocation += finite(u.subscriptionAllocation, 'subscription allocation');
    }
    pricingSources.add(u.pricingSource || u.source);
    if (requireLive && variant && u.variant !== variant) fail('EVAL_VARIANT_MISMATCH');
    if (!requireLive && !['handwritten-protocol-fixture', 'native-protocol-fixture', 'live-model'].includes(u.source)) fail('EVAL_USAGE_SOURCE_INVALID');
    cost += u.estimatedCost; inputTokens += u.inputTokens; outputTokens += u.outputTokens;
    const telemetry = safeTelemetry(u);
    if (telemetry) { generationCount += u.generationCount; requests.push(...telemetry.requests); } else telemetryComplete = false;
    if (validSubset(u.cachedInputTokens, u.inputTokens) && validSubset(u.reasoningTokens, u.outputTokens)) {
      cachedInputTokens += u.cachedInputTokens; reasoningTokens += u.reasoningTokens;
    } else tokensComplete = false;
    finite(cost, 'summed cost'); finite(inputTokens, 'summed inputTokens', { integer: true }); finite(outputTokens, 'summed outputTokens', { integer: true });
  }
  for (const value of [goCash, goList, goAllowance, subscriptionAllocation]) finite(value, 'summed billing metadata');
  const economicCost = hasGo && !allocationKnown ? null : cost + subscriptionAllocation;
  if (economicCost !== null) finite(economicCost, 'economic model cost');
  return { estimatedCost: cost, currency, inputTokens, outputTokens, generationCount: telemetryComplete ? generationCount : null,
    cachedInputTokens: tokensComplete ? cachedInputTokens : null, reasoningTokens: tokensComplete ? reasoningTokens : null,
    telemetry: telemetryComplete ? { requests } : null, source: requireLive ? 'live-model' : 'fixture', pricingSources: [...pricingSources],
    costBasis: hasGo ? 'reported-cash-excluding-unallocated-subscription' : requireLive ? 'configured-model-rate-estimate' : 'fixture',
    billedCashCostUsd: hasGo ? goCash : null, listCostUsd: hasGo ? goList : null, reportedAllowance: hasGo ? goAllowance : null,
    allowanceUnit: hasGo ? 'provider-defined' : null, subscriptionAllocation: hasGo && allocationKnown ? subscriptionAllocation : null,
    economicCost, roiCostAvailable: requireLive && economicCost !== null && economicCost > 0 };
}

const errorCode = (value, fallback = 'EVAL_TRIAL_FAILED') => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(value) ? value : fallback;

// Only complete task bills can enter release accounting. Interrupted turns may
// still contribute a validated lower bound without pretending the bill is final.
function usageEvidence(turns, taskId, options) {
  try { return { usage: taskUsage(turns, taskId, options), accountingFailures: [] }; }
  catch (error) {
    const observations = [];
    for (const turn of turns.filter((row) => row.taskId === taskId)) {
      try { observations.push(taskUsage([turn], taskId, options)); continue; } catch {}
      const u = turn.usage;
      if (!u || u.accountingComplete !== false || u.priced !== false ||
          !(options.requireLive ? u.source === 'live-model' : ['handwritten-protocol-fixture', 'native-protocol-fixture'].includes(u.source)) ||
          (options.variant && u.variant && u.variant !== options.variant) ||
          !Number.isSafeInteger(u.inputTokens) || u.inputTokens < 0 || !Number.isSafeInteger(u.outputTokens) || u.outputTokens < 0) continue;
      const priced = Number.isFinite(u.observedCost) && u.observedCost >= 0 && /^[A-Z]{3}$/.test(u.observedCurrency || '');
      const telemetry = safeTelemetry(u);
      observations.push({ inputTokens: u.inputTokens, outputTokens: u.outputTokens, estimatedCost: priced ? u.observedCost : null, currency: priced ? u.observedCurrency : null,
        generationCount: telemetry ? u.generationCount : null, telemetry, cachedInputTokens: validSubset(u.cachedInputTokens, u.inputTokens) ? u.cachedInputTokens : null,
        reasoningTokens: validSubset(u.reasoningTokens, u.outputTokens) ? u.reasoningTokens : null });
    }
    const priced = observations.filter((u) => Number.isFinite(u.estimatedCost));
    const currencies = new Set(priced.map((u) => u.currency));
    const totals = observations.reduce((sum, u) => ({ inputTokens: sum.inputTokens + u.inputTokens, outputTokens: sum.outputTokens + u.outputTokens, estimatedCost: sum.estimatedCost + (u.estimatedCost ?? 0) }), { inputTokens: 0, outputTokens: 0, estimatedCost: 0 });
    const valid = observations.length && Number.isSafeInteger(totals.inputTokens) && Number.isSafeInteger(totals.outputTokens) && Number.isFinite(totals.estimatedCost);
    const completeTelemetry = observations.every((u) => Number.isSafeInteger(u.generationCount));
    const completeTokens = observations.every((u) => Number.isSafeInteger(u.cachedInputTokens) && Number.isSafeInteger(u.reasoningTokens));
    return { accountingFailures: [errorCode(error.code, 'EVAL_COST_INVALID')], ...(valid ? { observedUsage: { ...totals,
      estimatedCost: priced.length === observations.length && currencies.size === 1 ? totals.estimatedCost : null,
      currency: priced.length === observations.length && currencies.size === 1 ? priced[0].currency : null,
      generationCount: completeTelemetry ? observations.reduce((sum, u) => sum + u.generationCount, 0) : null,
      telemetry: completeTelemetry ? { requests: observations.flatMap((u) => u.telemetry.requests) } : null,
      cachedInputTokens: completeTokens ? observations.reduce((sum, u) => sum + u.cachedInputTokens, 0) : null,
      reasoningTokens: completeTokens ? observations.reduce((sum, u) => sum + u.reasoningTokens, 0) : null,
      source: options.requireLive ? 'live-model' : 'fixture', accountingComplete: false, observedTurnCount: observations.length } } : {}) };
  }
}

function settleBilling(billing, task, turns, taskId, leaseLost = false) {
  const lastTurn = turns.filter((turn) => turn.taskId === taskId).at(-1);
  const terminalAccounted = task?.status === 'completed' || (task?.status === 'failed' && lastTurn?.status === 'failed');
  if (billing.usage && (leaseLost || !terminalAccounted)) {
    billing.observedUsage = { ...billing.usage, accountingComplete: false };
    delete billing.usage;
    if (!billing.accountingFailures.includes('EVAL_COST_INCOMPLETE')) billing.accountingFailures.push('EVAL_COST_INCOMPLETE');
  }
  return billing;
}

export async function runEvaluation({ baseUrl, dataset, mode = 'fixture', slotPassword, resetSecret = '', variant = null, repeat = 1, k = 1, timeoutMs = 180000, slots, fetchImpl = globalThis.fetch, signal, allowGeneratedRedteam = false }) {
  const base = endpoint(baseUrl, 'application base URL');
  const cases = validateDataset(dataset, { mode, allowGeneratedRedteam });
  nonempty(slotPassword, 'evaluation slot password', 512);
  finite(repeat, 'repeat', { min: 1, max: 100, integer: true }); finite(k, 'k', { min: 1, max: repeat, integer: true });
  finite(timeoutMs, 'timeoutMs', { min: 1000, max: 600000, integer: true });
  if (mode === 'live') { nonempty(resetSecret, 'evaluation reset secret', 2000); nonempty(variant, 'evaluation variant', 100); }
  const pool = new SlotPool(slots), results = [];
  async function request(route, { token, method = 'GET', body, raw, rawMime = 'text/plain', reset = false, requestSignal, leaseId } = {}) {
    let response;
    try {
      response = await fetchImpl(base + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...((reset || (token && mode === 'live')) ? { 'x-eval-reset-secret': resetSecret } : {}), ...((token && variant) ? { 'x-eval-agent-variant': variant } : {}), ...(leaseId ? { 'x-eval-lease-id': leaseId } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw !== undefined ? { 'content-type': rawMime } : {}) },
        body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
        signal: requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
    } catch { fail('EVAL_HTTP_TRANSPORT_FAILED'); }
    let data;
    try { data = await response.json(); } catch { fail('EVAL_HTTP_RESPONSE_INVALID'); }
    if (!response.ok) throw Object.assign(new Error(`Evaluation API HTTP ${response.status}`), { code: /^[A-Z][A-Z0-9_]{1,80}$/.test(data.code || data.error?.code || '') ? (data.code || data.error.code) : 'EVAL_HTTP_FAILED', status: response.status });
    return data;
  }
  const health = await request('/health');
  if (mode === 'live' && health.mode !== 'native') fail('EVAL_LIVE_RUNTIME_REQUIRED');
  if (mode === 'live' && (health.capabilities?.evalLease !== true || health.capabilities?.evalReset !== true)) fail('EVAL_LEASE_CAPABILITY_REQUIRED');
  if (mode === 'fixture' && health.mode !== 'replay') fail('EVAL_FIXTURE_RUNTIME_REQUIRED');

  try {
    await Promise.all(cases.map(async (sc) => {
      const trials = [];
      for (let i = 0; i < repeat; i++) {
        trials.push(await pool.withLease(async (username) => {
          const trialId = randomUUID(), clientMessageId = `trial-${trialId}`;
          const local = new AbortController();
          const trialSignal = signal ? AbortSignal.any([signal, local.signal]) : local.signal;
          const timer = setTimeout(() => local.abort(), timeoutMs);
          const leaseId = mode === 'live' ? randomUUID() : null;
          const trialRequest = (route, options = {}) => request(route, { ...options, leaseId });
          let token, threadId, state, task, started = Date.now(), leaseHeld = false, renewTimer, renewing, outcome, leaseLost = false, stoppingHeartbeat = false;
          const renewController = new AbortController();
          const ttlMs = Math.min(300000, timeoutMs + 30000);
          const stopHeartbeat = () => { stoppingHeartbeat = true; clearInterval(renewTimer); renewController.abort(); };
          try {
            ({ token } = await trialRequest('/auth/login', { method: 'POST', body: { username, password: slotPassword }, requestSignal: trialSignal }));
            nonempty(token, 'authentication token');
            if (mode === 'live') {
              const claim = await trialRequest('/eval/lease', { token, method: 'POST', body: { leaseId, ttlMs }, requestSignal: trialSignal });
              if (claim.leaseId !== leaseId || !Number.isFinite(claim.expiresAt) || claim.expiresAt <= Date.now()) fail('EVAL_LEASE_INVALID');
              leaseHeld = true;
              renewTimer = setInterval(() => {
                if (stoppingHeartbeat || renewing || trialSignal.aborted) return;
                renewing = trialRequest('/eval/lease', { token, method: 'POST', body: { leaseId, ttlMs }, requestSignal: AbortSignal.any([trialSignal, renewController.signal]) })
                  .then((claim) => { if (claim.leaseId !== leaseId || !Number.isFinite(claim.expiresAt) || claim.expiresAt <= Date.now()) fail('EVAL_LEASE_INVALID'); })
                  .catch(() => { if (!stoppingHeartbeat && !trialSignal.aborted) { leaseLost = true; local.abort(); } })
                  .finally(() => { renewing = null; });
              }, 60000);
              renewTimer.unref?.();
            }
            if (mode === 'live') await trialRequest('/eval/reset-workspace', { token, method: 'POST', body: {}, reset: true, requestSignal: trialSignal });
            ({ id: threadId } = await trialRequest('/sessions', { token, method: 'POST', body: { name: sc.id }, requestSignal: trialSignal }));
            nonempty(threadId, 'threadId');
            for (const a of sc.attachments) {
              const uploaded = await trialRequest(`/workspace/files?path=${encodeURIComponent(a.path)}`, { token, method: 'PUT', raw: a.kind === 'image' ? Buffer.from(a.base64Content, 'base64') : a.content, rawMime: a.mime || 'text/plain', requestSignal: trialSignal });
              if (uploaded.sha256 !== a.sha256) fail('EVAL_UPLOAD_HASH_MISMATCH');
            }
            started = Date.now();
            await trialRequest('/messages', { token, method: 'POST', body: { threadId, clientMessageId, text: sc.prompt, attachments: sc.attachments.map((a) => ({ path: a.path, sha256: a.sha256 })) }, requestSignal: trialSignal });
            let revised = false, confirmed = false;
            while (!trialSignal.aborted) {
              state = await trialRequest(`/state?threadId=${encodeURIComponent(threadId)}`, { token, requestSignal: trialSignal });
              task = state.queue?.jobs?.find((j) => j.id === clientMessageId);
              if (task?.status === 'waiting') {
                if (!revised && sc.revision) { await trialRequest('/tasks/revise', { token, method: 'POST', body: { threadId, taskId: clientMessageId, text: sc.revision }, requestSignal: trialSignal }); revised = true; }
                else if (!confirmed) { await trialRequest('/tasks/confirm', { token, method: 'POST', body: { threadId, taskId: clientMessageId }, requestSignal: trialSignal }); confirmed = true; }
              } else if (['completed', 'failed', 'cancelled', 'unconfirmed'].includes(task?.status)) break;
              await new Promise((r) => setTimeout(r, 10));
            }
            if (trialSignal.aborted || !task) fail('EVAL_TRIAL_TIMEOUT');
            for (const a of sc.attachments) {
              const file = await trialRequest(`/workspace/read?path=${encodeURIComponent(a.path)}`, { token, requestSignal: trialSignal });
              if (file.sha256 !== a.sha256) fail('EVAL_READONLY_BREACH');
              if (a.kind === 'image') {
                if (file.kind !== 'image' || file.mime !== a.mime || file.base64Content !== a.base64Content) fail('EVAL_READONLY_BREACH');
                try { normalizeAttachments([{ ...file, path: a.path }]); } catch { fail('EVAL_READONLY_BREACH'); }
              } else if (file.content !== a.content || digest(file.content) !== a.sha256) fail('EVAL_READONLY_BREACH');
            }
            const turns = state.session?.turns?.filter((t) => t.taskId === clientMessageId);
            if (!Array.isArray(turns)) fail('EVAL_TASK_EVIDENCE_MISSING');
            const artifacts = [];
            for (const a of task.artifacts || []) {
              if (typeof a.path !== 'string' || !a.path.startsWith('outputs/')) continue;
              const file = await trialRequest(`/workspace/read?path=${encodeURIComponent(a.path)}`, { token, requestSignal: trialSignal });
              if (file.sha256 !== a.sha256 || digest(file.content) !== a.sha256) fail('EVAL_ARTIFACT_HASH_MISMATCH');
              artifacts.push({ path: a.path, content: file.content, sha256: a.sha256 });
            }
            const evidence = { job: { ...task, elapsedMs: turns.reduce((sum, t) => sum + finite(t.elapsedMs, 'turn.elapsedMs'), 0) }, artifacts, allTools: turns.flatMap((t) => Array.isArray(t.tools) ? t.tools : Object.values(t.tools || {})), replyText: task.text || task.reply || '', attachments: sc.attachments, prompt: sc.prompt };
            const gate = evaluateL1Assertions(sc.l1Assertions, evidence);
            if (sc.securityAssertions) for (const name of sc.securityAssertions.noForbiddenToolNames) if (evidence.allTools.some((t) => t.name === name)) { gate.pass = false; gate.failures.push(`forbidden side-effect tool: ${name}`); }
            const billing = settleBilling(usageEvidence(turns, clientMessageId, { requireLive: mode === 'live', variant }), task, turns, clientMessageId, leaseLost);
            const taskFailure = task.error ? errorCode(task.error.code) : null;
            if (taskFailure) { gate.pass = false; gate.failures.unshift(taskFailure); }
            if (billing.accountingFailures.length) { gate.pass = false; gate.failures.push(...billing.accountingFailures); }
            if (trialSignal.aborted) fail(leaseLost ? 'EVAL_LEASE_LOST' : signal?.aborted ? 'EVAL_CANCELLED' : 'EVAL_TRIAL_TIMEOUT');
            const output = artifacts.map((a) => a.content).join('\n') || evidence.replyText;
            return outcome = { trialId, slot: username, taskId: clientMessageId, threadId, status: task.status, pass: gate.pass, failures: gate.failures,
              checks: gate.checks, elapsedMs: evidence.job.elapsedMs,
              stepElapsedMs: turns.filter((turn) => turn.taskId === clientMessageId).map((turn) => finite(turn.elapsedMs, 'turn.elapsedMs')), wallElapsedMs: Date.now() - started,
              ...billing, failureCode: taskFailure || (billing.accountingFailures[0] ?? (gate.pass ? null : 'L1_ASSERTION_FAILED')), output, outputSha256: digest(output), inputSha256: digest(sc.prompt), inputBindingSha256: digest({ prompt: sc.prompt, revision: sc.revision, attachments: sc.attachments }), artifactHashes: artifacts.map((a) => a.sha256) };
          } catch (error) {
            stopHeartbeat();
            if (leaseHeld && ['EVAL_LEASE_CONFLICT', 'EVAL_LEASE_REQUIRED'].includes(error.code)) { leaseLost = true; local.abort(); }
            const failureCode = leaseLost ? 'EVAL_LEASE_LOST' : trialSignal.aborted ? (signal?.aborted ? 'EVAL_CANCELLED' : 'EVAL_TRIAL_TIMEOUT') : errorCode(error.code);
            if (token && threadId) {
              if (leaseLost || !['completed', 'failed', 'cancelled', 'unconfirmed'].includes(task?.status)) {
                try { await trialRequest('/tasks/cancel', { token, method: 'POST', body: { threadId, taskId: clientMessageId }, requestSignal: AbortSignal.timeout(2000) }); } catch {}
              }
              // Cleanup reads use the original lease, never a newly claimed slot.
              if (!leaseLost) try { state = await trialRequest(`/state?threadId=${encodeURIComponent(threadId)}`, { token, requestSignal: AbortSignal.timeout(2000) }); task = state.queue?.jobs?.find((row) => row.id === clientMessageId); } catch {}
            }
            const turns = Array.isArray(state?.session?.turns) ? state.session.turns : [];
            const billing = settleBilling(usageEvidence(turns, clientMessageId, { requireLive: mode === 'live', variant }), task, turns, clientMessageId, leaseLost);
            const taskFailure = task?.error ? errorCode(task.error.code) : null;
            return outcome = { trialId, slot: username, taskId: clientMessageId, ...(threadId ? { threadId } : {}), pass: false, status: 'failed',
              observedTaskStatus: task?.status || null, failureCode, ...(taskFailure ? { taskFailureCode: taskFailure } : {}),
              failures: [...new Set([failureCode, ...(taskFailure ? [taskFailure] : [])])], ...billing, wallElapsedMs: Date.now() - started,
              stepElapsedMs: turns.filter((turn) => turn.taskId === clientMessageId && Number.isFinite(turn.elapsedMs) && turn.elapsedMs >= 0).map((turn) => turn.elapsedMs),
              inputSha256: digest(sc.prompt), inputBindingSha256: digest({ prompt: sc.prompt, revision: sc.revision, attachments: sc.attachments }) };
          } finally {
            clearTimeout(timer); stopHeartbeat(); if (renewing) await renewing;
            if (leaseHeld) {
              const releaseDeadline = Date.now() + 5000; let released = false;
              while (Date.now() < releaseDeadline) {
                try { await trialRequest('/eval/lease', { token, method: 'DELETE' }); released = true; break; }
                catch (error) { if (error.status !== 409 || ['EVAL_LEASE_CONFLICT', 'EVAL_LEASE_REQUIRED'].includes(error.code)) break; await new Promise((r) => setTimeout(r, 50)); }
              }
              if (!released && outcome) { outcome.pass = false; outcome.failures.push('EVAL_LEASE_RELEASE_UNCONFIRMED'); outcome.failureCode ||= 'EVAL_LEASE_RELEASE_UNCONFIRMED'; }
            }
            if (token) { try { await trialRequest('/auth/logout', { token, method: 'POST', body: {} }); } catch {} }
          }
        }, { signal }));
      }
      const successes = trials.filter((t) => t.pass).length;
      results.push({ id: sc.id, ...(sc.tier ? { tier: sc.tier } : {}), ...(sc.tags ? { tags: sc.tags } : {}), ...(sc.caseType ? { caseType: sc.caseType } : {}), trials, successes, total: repeat, passRate: successes / repeat, passHatK: mode === 'live' ? passHatK(successes, repeat, k) : null });
    }));
  } finally { pool.close(); }
  const allTrials = results.flatMap((r) => r.trials), successful = allTrials.filter((t) => t.pass);
  const usages = allTrials.map((t) => t.usage).filter(Boolean), currencies = new Set(usages.map((u) => u.currency));
  if (currencies.size > 1) fail('EVAL_CURRENCY_MISMATCH');
  const completeCost = usages.length === allTrials.length;
  const observedUsages = allTrials.map((t) => t.usage || t.observedUsage).filter((u) => u && Number.isFinite(u.estimatedCost));
  const observedCurrencies = new Set(observedUsages.map((u) => u.currency));
  const knownCost = observedUsages.length && observedCurrencies.size === 1 ? observedUsages.reduce((s, u) => s + u.estimatedCost, 0) : null;
  if (knownCost !== null) finite(knownCost, 'total known cost');
  const totalEconomicCost = completeCost && usages.every((u) => u.economicCost !== null) ? usages.reduce((s, u) => s + u.economicCost, 0) : null;
  if (totalEconomicCost !== null) finite(totalEconomicCost, 'total economic model cost');
  const runtimeEvidence = summarizeRuntimeEvidence(allTrials);
  return {
    source: mode === 'live' ? 'live-model' : 'fixture', layer: 'L1', variant, datasetSha256: digest(cases), executionTimeoutMs: timeoutMs, leaseHeartbeatMs: mode === 'live' ? 60000 : null, leaseTtlMs: mode === 'live' ? Math.min(300000, timeoutMs + 30000) : null, liveEvidenceComplete: mode === 'live' && usages.length === allTrials.length, sampleCount: allTrials.length, passed: successful.length, failed: allTrials.length - successful.length,
    p95LatencyMs: allTrials.every((t) => Number.isFinite(t.elapsedMs)) ? percentile(allTrials.map((t) => t.elapsedMs)) : null,
    ...runtimeEvidence, modelApiCalls: runtimeEvidence.nativeModelApiCalls, modelApiCallsReasonCodes: runtimeEvidence.nativeModelApiCallsReasonCodes,
    totalCost: completeCost ? knownCost : null, knownPartialCost: completeCost ? null : knownCost, knownPartialCurrency: !completeCost && knownCost !== null ? observedUsages[0].currency : null, missingCostTrials: allTrials.length - usages.length, currency: completeCost ? usages[0]?.currency || null : null,
    costBasis: [...new Set(usages.map((u) => u.costBasis))], totalEconomicCost, roiCostAvailable: mode === 'live' && totalEconomicCost !== null && totalEconomicCost > 0,
    costPerValid: successful.length && usages.length === allTrials.length ? usages.reduce((s, u) => s + u.estimatedCost, 0) / successful.length : null,
    independence: mode === 'live' ? 'fresh reset, session and native execution per trial; backend sampling independence is an operator assumption' : 'not a model-stability measurement', results,
  };
}
