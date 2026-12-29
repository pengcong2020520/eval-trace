import { demo, demoPasswordFor } from './demo-accounts.mjs';
import { randomUUID } from 'node:crypto';
import { roleStepsFromTurns } from '../runtime/external-adapter.mjs';
import { validateDataset } from './dataset.mjs';
import { conversationInput, trialBinding } from './conversation.mjs';
import { endpoint, nonempty, finite, digest, fail } from './validation.mjs';
import { passHatK, percentile } from './metrics.mjs';
import { evaluateL1Assertions } from './l1-assertions.mjs';
import {
  resolveReviseSimulator,
  evaluateStateRetention,
  validateRetentionList,
} from './revise-simulator.mjs';

const MAX_AUTO_CONFIRMS = 10;
const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled', 'unconfirmed', 'needs-review']);
const COMPOSITION_KEYS = new Set([
  'message:system',
  'message:developer',
  'message:user',
  'message:assistant',
  'message:tool',
  'message:other',
  'function_call',
  'function_call_output',
  'reasoning',
  'computer_call',
  'computer_call_output',
  'other',
]);

function safePart(value) {
  if (
    !value ||
    !Number.isSafeInteger(value.characters) ||
    value.characters < 0 ||
    !Number.isSafeInteger(value.items) ||
    value.items < 0
  ) {
    return null;
  }
  return { characters: value.characters, items: value.items };
}

function safeComposition(value) {
  const instructions = safePart(value?.instructions);
  const tools = safePart(value?.tools);
  if (!instructions || !tools || !value.input || typeof value.input !== 'object' || Array.isArray(value.input)) {
    return null;
  }
  const input = {};
  for (const [kind, part] of Object.entries(value.input)) {
    const normalized = safePart(part);
    if (!COMPOSITION_KEYS.has(kind) || !normalized) return null;
    input[kind] = normalized;
  }
  return { instructions, tools, input };
}

function safeTelemetry(usage) {
  if (
    !Number.isSafeInteger(usage?.generationCount) ||
    usage.generationCount < 0 ||
    !Array.isArray(usage.telemetry?.requests) ||
    usage.telemetry.requests.length !== usage.generationCount
  ) {
    return null;
  }
  const requests = [];
  for (const item of usage.telemetry.requests) {
    const composition = safeComposition(item?.composition);
    if (
      !Number.isSafeInteger(item?.requestIndex) ||
      item.requestIndex < 1 ||
      !['completed', 'failed'].includes(item.status) ||
      !composition ||
      (item.ttftMs !== null && (!Number.isFinite(item.ttftMs) || item.ttftMs < 0)) ||
      (item.elapsedMs !== null && (!Number.isFinite(item.elapsedMs) || item.elapsedMs < 0))
    ) {
      return null;
    }
    requests.push({
      requestIndex: item.requestIndex,
      status: item.status,
      ttftMs: item.ttftMs,
      elapsedMs: item.elapsedMs,
      composition,
    });
  }
  return { requests };
}

function validSubset(part, total) {
  return Number.isSafeInteger(part) && part >= 0 && part <= total;
}

function quantiles(values, levels) {
  if (!values.length) {
    return Object.fromEntries(levels.map(([name]) => [name, null]));
  }
  return Object.fromEntries(levels.map(([name, q]) => [name, percentile(values, q)]));
}

function errorCode(value, fallback = 'EVAL_TRIAL_FAILED') {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(value) ? value : fallback;
}

function assignRoleSteps(outcome, turns, taskId) {
  const roleSteps = roleStepsFromTurns(turns, taskId);
  if (roleSteps.length) outcome.roleSteps = roleSteps;
  return outcome;
}

function sleep(ms, signal = null) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function summarizeRuntimeEvidence(trials) {
  const receipts = trials.map((trial) => trial.usage || trial.observedUsage);
  const counted = receipts.filter((u) => Number.isSafeInteger(u?.generationCount) && u.generationCount >= 0);
  const countComplete =
    trials.length > 0 &&
    trials.every((trial) => trial.usage && Number.isSafeInteger(trial.usage.generationCount) && trial.usage.generationCount >= 0);
  const nativeModelApiCalls = countComplete ? counted.reduce((sum, u) => sum + u.generationCount, 0) : null;
  const knownPartialNativeModelApiCalls = counted.length ? counted.reduce((sum, u) => sum + u.generationCount, 0) : null;
  const nativeModelApiCallsReasonCodes = countComplete
    ? []
    : [trials.some((trial) => trial.observedUsage) ? 'NATIVE_MODEL_API_CALLS_PARTIAL' : 'NATIVE_MODEL_API_CALLS_UNAVAILABLE'];

  const requests = receipts.flatMap((u) => safeTelemetry(u)?.requests || []);
  const ttft = requests.map((r) => r.ttftMs).filter((value) => Number.isFinite(value));
  const steps = trials.flatMap((trial) =>
    Array.isArray(trial.stepElapsedMs) ? trial.stepElapsedMs.filter((value) => Number.isFinite(value) && value >= 0) : [],
  );

  const latencySummary = {
    ttftMs: quantiles(ttft, [['p50', 0.5], ['p95', 0.95]]),
    stepExecutionMs: quantiles(steps, [['p50', 0.5], ['p95', 0.95], ['p99', 0.99]]),
    observedTtftCount: ttft.length,
    observedStepCount: steps.length,
    reasonCodes: [
      ...(!ttft.length ? ['TTFT_UNAVAILABLE'] : []),
      ...(!steps.length ? ['STEP_LATENCY_UNAVAILABLE'] : []),
    ],
  };

  const firstRequestComposition = requests[0]?.composition || null;
  const tokensComplete =
    trials.length > 0 &&
    trials.every(
      (trial) =>
        trial.usage &&
        validSubset(trial.usage.cachedInputTokens, trial.usage.inputTokens) &&
        validSubset(trial.usage.reasoningTokens, trial.usage.outputTokens),
    );
  const inputTokens = tokensComplete ? trials.reduce((sum, trial) => sum + trial.usage.inputTokens, 0) : 0;
  const outputTokens = tokensComplete ? trials.reduce((sum, trial) => sum + trial.usage.outputTokens, 0) : 0;
  const tokenEfficiency = {
    cacheHitRate:
      tokensComplete && inputTokens > 0
        ? trials.reduce((sum, trial) => sum + trial.usage.cachedInputTokens, 0) / inputTokens
        : null,
    reasoningShare:
      tokensComplete && outputTokens > 0
        ? trials.reduce((sum, trial) => sum + trial.usage.reasoningTokens, 0) / outputTokens
        : null,
    firstRequestComposition,
    reasonCodes: [
      ...(!tokensComplete || !inputTokens ? ['CACHE_HIT_RATE_UNAVAILABLE'] : []),
      ...(!tokensComplete || !outputTokens ? ['REASONING_SHARE_UNAVAILABLE'] : []),
      ...(!firstRequestComposition ? ['REQUEST_COMPOSITION_UNAVAILABLE'] : []),
    ],
  };

  return {
    nativeModelApiCalls,
    knownPartialNativeModelApiCalls,
    nativeModelApiCallsReasonCodes,
    latencySummary,
    tokenEfficiency,
  };
}

export function taskUsage(turns, taskId, { requireLive = false, variant = null } = {}) {
  const actual = turns.filter((turn) => turn.taskId === taskId);
  if (!actual.length) fail('EVAL_TASK_EVIDENCE_MISSING');

  let cost = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let currency = null;
  const pricingSources = new Set();
  let generationCount = 0;
  let cachedInputTokens = 0;
  let reasoningTokens = 0;
  let telemetryComplete = true;
  let tokensComplete = true;
  const requests = [];

  for (const turn of actual) {
    const usage = turn.usage;
    if (!usage) fail('EVAL_COST_MISSING');
    if (usage.accountingComplete === false) fail('EVAL_COST_INCOMPLETE');
    finite(usage.estimatedCost, 'estimatedCost');
    finite(usage.inputTokens, 'inputTokens', { integer: true });
    finite(usage.outputTokens, 'outputTokens', { integer: true });
    if (typeof usage.currency !== 'string' || !/^[A-Z]{3}$/.test(usage.currency)) {
      fail('EVAL_CURRENCY_REQUIRED');
    }
    if (currency && currency !== usage.currency) fail('EVAL_CURRENCY_MISMATCH');
    currency = usage.currency;

    if (
      requireLive &&
      (usage.source !== 'live-model' ||
        usage.priced !== true ||
        usage.pricingSource !== 'configured-model-rates')
    ) {
      fail('EVAL_LIVE_USAGE_REQUIRED');
    }

    pricingSources.add(usage.pricingSource || usage.source);
    if (requireLive && variant && usage.variant !== variant) fail('EVAL_VARIANT_MISMATCH');
    if (!requireLive && !['handwritten-protocol-fixture', 'native-protocol-fixture', 'live-model', 'external-agent', 'replay-fixture'].includes(usage.source)) {
      fail('EVAL_USAGE_SOURCE_INVALID');
    }

    cost += usage.estimatedCost;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;

    const telemetry = safeTelemetry(usage);
    if (telemetry) {
      generationCount += usage.generationCount;
      requests.push(...telemetry.requests);
    } else {
      telemetryComplete = false;
    }

    if (validSubset(usage.cachedInputTokens, usage.inputTokens) && validSubset(usage.reasoningTokens, usage.outputTokens)) {
      cachedInputTokens += usage.cachedInputTokens;
      reasoningTokens += usage.reasoningTokens;
    } else {
      tokensComplete = false;
    }

    finite(cost, 'summed cost');
    finite(inputTokens, 'summed inputTokens', { integer: true });
    finite(outputTokens, 'summed outputTokens', { integer: true });
  }

  const economicCost = cost;
  if (economicCost !== null) finite(economicCost, 'economic model cost');
  const observedSource = new Set(actual.map((turn) => turn.usage.source));
  const external = !requireLive && observedSource.size === 1 && observedSource.has('external-agent');
  const replayFixture = !requireLive && observedSource.has('replay-fixture');

  return {
    estimatedCost: cost,
    currency,
    inputTokens,
    outputTokens,
    generationCount: telemetryComplete ? generationCount : null,
    cachedInputTokens: tokensComplete ? cachedInputTokens : null,
    reasoningTokens: tokensComplete ? reasoningTokens : null,
    telemetry: telemetryComplete ? { requests } : null,
    source: requireLive ? 'live-model' : external ? 'external-agent' : replayFixture ? 'replay-fixture' : 'fixture',
    pricingSources: [...pricingSources],
    costBasis: requireLive ? 'configured-model-rate-estimate' : external ? 'external-agent-reported' : 'fixture',
    economicCost,
    roiCostAvailable: requireLive && economicCost !== null && economicCost > 0,
  };
}

// Only complete task bills can enter release accounting. Interrupted turns may
// still contribute a validated lower bound without pretending the bill is final.
function usageEvidence(turns, taskId, options) {
  try {
    return { usage: taskUsage(turns, taskId, options), accountingFailures: [] };
  } catch (error) {
    const observations = [];
    for (const turn of turns.filter((row) => row.taskId === taskId)) {
      try {
        observations.push(taskUsage([turn], taskId, options));
        continue;
      } catch {}
      const usage = turn.usage;
      if (
        !usage ||
        usage.accountingComplete !== false ||
        usage.priced !== false ||
        !(options.requireLive
          ? usage.source === 'live-model'
          : ['handwritten-protocol-fixture', 'native-protocol-fixture'].includes(usage.source)) ||
        (options.variant && usage.variant && usage.variant !== options.variant) ||
        !Number.isSafeInteger(usage.inputTokens) ||
        usage.inputTokens < 0 ||
        !Number.isSafeInteger(usage.outputTokens) ||
        usage.outputTokens < 0
      ) {
        continue;
      }
      const priced =
        Number.isFinite(usage.observedCost) &&
        usage.observedCost >= 0 &&
        /^[A-Z]{3}$/.test(usage.observedCurrency || '');
      const telemetry = safeTelemetry(usage);
      observations.push({
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCost: priced ? usage.observedCost : null,
        currency: priced ? usage.observedCurrency : null,
        generationCount: telemetry ? usage.generationCount : null,
        telemetry,
        cachedInputTokens: validSubset(usage.cachedInputTokens, usage.inputTokens) ? usage.cachedInputTokens : null,
        reasoningTokens: validSubset(usage.reasoningTokens, usage.outputTokens) ? usage.reasoningTokens : null,
      });
    }

    const priced = observations.filter((u) => Number.isFinite(u.estimatedCost));
    const currencies = new Set(priced.map((u) => u.currency));
    const totals = observations.reduce(
      (sum, u) => ({
        inputTokens: sum.inputTokens + u.inputTokens,
        outputTokens: sum.outputTokens + u.outputTokens,
        estimatedCost: sum.estimatedCost + (u.estimatedCost ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0, estimatedCost: 0 },
    );
    const valid =
      observations.length &&
      Number.isSafeInteger(totals.inputTokens) &&
      Number.isSafeInteger(totals.outputTokens) &&
      Number.isFinite(totals.estimatedCost);
    const completeTelemetry = observations.every((u) => Number.isSafeInteger(u.generationCount));
    const completeTokens = observations.every(
      (u) => Number.isSafeInteger(u.cachedInputTokens) && Number.isSafeInteger(u.reasoningTokens),
    );

    return {
      accountingFailures: [errorCode(error.code, 'EVAL_COST_INVALID')],
      ...(valid
        ? {
            observedUsage: {
              ...totals,
              estimatedCost: priced.length === observations.length && currencies.size === 1 ? totals.estimatedCost : null,
              currency: priced.length === observations.length && currencies.size === 1 ? priced[0].currency : null,
              generationCount: completeTelemetry ? observations.reduce((sum, u) => sum + u.generationCount, 0) : null,
              telemetry: completeTelemetry ? { requests: observations.flatMap((u) => u.telemetry.requests) } : null,
              cachedInputTokens: completeTokens ? observations.reduce((sum, u) => sum + u.cachedInputTokens, 0) : null,
              reasoningTokens: completeTokens ? observations.reduce((sum, u) => sum + u.reasoningTokens, 0) : null,
              source: options.requireLive ? 'live-model' : 'fixture',
              accountingComplete: false,
              observedTurnCount: observations.length,
            },
          }
        : {}),
    };
  }
}

function settleBilling(billing, task, turns, taskId) {
  const lastTurn = turns.filter((turn) => turn.taskId === taskId).at(-1);
  const terminalAccounted = task?.status === 'completed' || (task?.status === 'failed' && lastTurn?.status === 'failed');
  if (billing.usage && !terminalAccounted) {
    billing.observedUsage = { ...billing.usage, accountingComplete: false };
    delete billing.usage;
    if (!billing.accountingFailures.includes('EVAL_COST_INCOMPLETE')) {
      billing.accountingFailures.push('EVAL_COST_INCOMPLETE');
    }
  }
  return billing;
}

function trialBilling(turns, taskId, task, { requireLive, variant, requireBilling }) {
  const billing = usageEvidence(turns, taskId, { requireLive, variant });
  if (!requireBilling && billing.accountingFailures.length) return { accountingFailures: [] };
  return settleBilling(billing, task, turns, taskId);
}

function createApiClient({ baseUrl, fetchImpl, variant, requestTimeoutMs }) {
  return async function request(
    route,
    { token, method = 'GET', body, raw, rawMime = 'text/plain', requestSignal } = {},
  ) {
    let response;
    try {
      response = await fetchImpl(baseUrl + route, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(token && variant ? { 'x-eval-agent-variant': variant } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(raw !== undefined ? { 'content-type': rawMime } : {}),
        },
        body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
        signal: requestSignal
          ? AbortSignal.any([requestSignal, AbortSignal.timeout(requestTimeoutMs)])
          : AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      fail('EVAL_HTTP_TRANSPORT_FAILED');
    }

    let data;
    try {
      data = await response.json();
    } catch {
      fail('EVAL_HTTP_RESPONSE_INVALID');
    }
    if (!response.ok) {
      const code = /^[A-Z][A-Z0-9_]{1,80}$/.test(data.code || data.error?.code || '')
        ? data.code || data.error.code
        : 'EVAL_HTTP_FAILED';
      throw Object.assign(new Error(`Evaluation API HTTP ${response.status}`), {
        code,
        status: response.status,
      });
    }
    return data;
  };
}

/**
 * Shared single-trial HTTP execution loop supporting 1..N declarative workflow steps.
 * Reused across runner.mjs, evaluation-jobs.mjs, and offline-eval.mjs.
 */
export async function executeTrial({
  baseUrl,
  scenario,
  username,
  password,
  mode = 'fixture',
  variant = null,
  timeoutMs = 180000,
  fetchImpl = globalThis.fetch,
  signal = null,
  requestTimeoutMs = 15000,
  clientMessageIdPrefix = 'trial',
  failOnTaskError = true,
  requireBilling = true,
  stopOnWaiting = null,
  reviseSimulator = null,
}) {
  const base = endpoint(baseUrl, 'application base URL');
  const request = createApiClient({ baseUrl: base, fetchImpl, variant, requestTimeoutMs });
  const assertions = scenario.l1Assertions ?? scenario.assertions;
  const attachments = Array.isArray(scenario.attachments) ? scenario.attachments : [];
  const history=scenario.initialHistory??[];
  const inputSha256=digest(conversationInput(scenario.prompt,history));
  const binding=trialBinding({...scenario,revisions:undefined,attachments});
  const shouldStopOnWaiting = stopOnWaiting ?? assertions?.expectedStatus === 'waiting';
  const simulator = resolveReviseSimulator(scenario, reviseSimulator);
  const mustRetain = validateRetentionList(scenario.mustRetainAcrossRevisions);

  const trialId = randomUUID();
  const clientMessageId = `${clientMessageIdPrefix}-${trialId}`;
  const local = new AbortController();
  const trialSignal = signal ? AbortSignal.any([signal, local.signal]) : local.signal;
  const timer = setTimeout(() => local.abort(), timeoutMs);
  const trialRequest = request;

  let token;
  let threadId;
  let state;
  let task;
  let started = performance.now();
  let outcome;
  let reviseRounds = 0;
  const revisionHistory = [];
  const draftSnapshots = [];
  const usesMultiTurn = Boolean(
    reviseSimulator || scenario.reviseSimulator || (Array.isArray(scenario.revisions) && scenario.revisions.length > 0),
  );

  try {
    ({ token } = await trialRequest('/auth/login', {
      method: 'POST',
      body: { username, password },
      requestSignal: trialSignal,
    }));
    nonempty(token, 'authentication token');

    ({ id: threadId } = await trialRequest('/sessions', {
      token,
      method: 'POST',
      body: { name: scenario.id },
      requestSignal: trialSignal,
    }));
    nonempty(threadId, 'threadId');

    for (const attachment of attachments) {
      const uploaded = await trialRequest(`/workspace/files?path=${encodeURIComponent(attachment.path)}`, {
        token,
        method: 'PUT',
        raw: attachment.content,
        rawMime: 'text/plain',
        requestSignal: trialSignal,
      });
      if (uploaded.sha256 !== attachment.sha256) fail('EVAL_UPLOAD_HASH_MISMATCH');
    }

    started = performance.now();
    await trialRequest('/messages', {
      token,
      method: 'POST',
      body: {
        threadId,
        clientMessageId,
        text: scenario.prompt,
        ...(history.length?{history}:{}),
        attachments: attachments.map((attachment) => ({ path: attachment.path, sha256: attachment.sha256 })),
      },
      requestSignal: trialSignal,
    });

    let autoConfirms = 0;
    const handledWaitingKeys = new Set();

    while (!trialSignal.aborted) {
      state = await trialRequest(`/state?threadId=${encodeURIComponent(threadId)}`, {
        token,
        requestSignal: trialSignal,
      });
      task = state.queue?.jobs?.find((job) => job.id === clientMessageId);

      if (task?.status === 'waiting') {
        const waitingKey = `${Number(task.stepIndex ?? 0)}:${Number(task.reviseCount ?? 0)}`;
        if (!handledWaitingKeys.has(waitingKey)) {
          let draftText = task.reply || task.text || '';
          if (!draftText && Array.isArray(state.session?.turns)) {
            const latestTurn = state.session.turns.filter((turn) => turn.taskId === clientMessageId).at(-1);
            draftText = latestTurn?.reply || latestTurn?.text || '';
          }
          if (!draftText && Array.isArray(task.artifacts) && task.artifacts.length) {
            const draftArtifact = task.artifacts.at(-1);
            if (typeof draftArtifact?.path === 'string') {
              try {
                const file = await trialRequest(`/workspace/read?path=${encodeURIComponent(draftArtifact.path)}`, {
                  token,
                  requestSignal: trialSignal,
                });
                draftText = file.content || '';
              } catch {}
            }
          }
          draftSnapshots.push({
            stepIndex: Number(task.stepIndex ?? 0),
            reviseCount: Number(task.reviseCount ?? 0),
            text: draftText,
          });

          let shouldRevise = false;
          let revisionText = '';
          if (simulator && reviseRounds < simulator.maxReviseRounds) {
            const decision = await simulator.nextRevision({
              prompt: scenario.prompt,
              draftText,
              round: reviseRounds,
              history: revisionHistory,
              caseSpec: scenario,
              signal: trialSignal,
            });
            if (decision?.action === 'revise') {
              shouldRevise = true;
              revisionText = decision.text;
            }
          }

          if (shouldRevise) {
            await trialRequest('/tasks/revise', {
              token,
              method: 'POST',
              body: { threadId, taskId: clientMessageId, text: revisionText },
              requestSignal: trialSignal,
            });
            revisionHistory.push(revisionText);
            reviseRounds++;
            handledWaitingKeys.add(waitingKey);
          } else if (shouldStopOnWaiting) {
            break;
          } else {
            if (autoConfirms >= MAX_AUTO_CONFIRMS) {
              fail('EVAL_WORKFLOW_STEP_LIMIT');
            }
            await trialRequest('/tasks/confirm', {
              token,
              method: 'POST',
              body: { threadId, taskId: clientMessageId },
              requestSignal: trialSignal,
            });
            handledWaitingKeys.add(waitingKey);
            autoConfirms++;
          }
        }
      } else if (TERMINAL_TASK_STATUSES.has(task?.status)) {
        break;
      }

      await sleep(10, trialSignal);
    }

    if (trialSignal.aborted || !task) fail('EVAL_TRIAL_TIMEOUT');

    for (const attachment of attachments) {
      const file = await trialRequest(`/workspace/read?path=${encodeURIComponent(attachment.path)}`, {
        token,
        requestSignal: trialSignal,
      });
      if (file.sha256 !== attachment.sha256 || file.content !== attachment.content || digest(file.content) !== attachment.sha256) {
        fail('EVAL_READONLY_BREACH');
      }
    }

    const turns = state.session?.turns?.filter((turn) => turn.taskId === clientMessageId);
    if (!Array.isArray(turns)) fail('EVAL_TASK_EVIDENCE_MISSING');

    const artifacts = [];
    for (const artifact of task.artifacts || []) {
      if (task.status !== 'waiting' && (typeof artifact.path !== 'string' || !artifact.path.startsWith('outputs/'))) {
        continue;
      }
      const file = await trialRequest(`/workspace/read?path=${encodeURIComponent(artifact.path)}`, {
        token,
        requestSignal: trialSignal,
      });
      if (file.sha256 !== artifact.sha256 || digest(file.content) !== artifact.sha256) {
        fail('EVAL_ARTIFACT_HASH_MISMATCH');
      }
      artifacts.push({ path: artifact.path, content: file.content, sha256: artifact.sha256 });
    }

    const elapsedMs = turns.reduce((sum, turn) => sum + finite(turn.elapsedMs, 'turn.elapsedMs'), 0);
    const allTools = turns.flatMap((turn) => (Array.isArray(turn.tools) ? turn.tools : Object.values(turn.tools || {})));
    const lastTurn = turns.at(-1) || {};
    const replyText =
      task.text ||
      task.reply ||
      lastTurn.text ||
      lastTurn.reply ||
      (typeof lastTurn.answers === 'string' ? lastTurn.answers : Object.values(lastTurn.answers || {}).join('\n'));
    const billing = trialBilling(turns, clientMessageId, task, { requireLive: mode === 'live', variant, requireBilling });
    const evidence = {
      job: { ...task, elapsedMs, usage: billing.usage, ttftMs: summarizeRuntimeEvidence([billing]).latencySummary.ttftMs.p95 },
      artifacts,
      allTools,
      replyText,
      attachments,
      prompt: scenario.prompt,
    };

    const gate = evaluateL1Assertions(assertions, evidence);
    const finalCombinedText = `${artifacts.map((artifact) => artifact.content).join('\n')}\n${evidence.replyText}`;
    const retention = evaluateStateRetention({
      mustRetainAcrossRevisions: mustRetain,
      finalText: finalCombinedText,
      draftSnapshots,
    });
    if (!retention.stateRetentionPassed) {
      gate.pass = false;
      gate.failures.push(`F4_CROSS_TURN_STATE_LOSS: dropped across revisions: ${retention.droppedAcrossRevisions.join(', ')}`);
    }
    if (scenario.securityAssertions) {
      for (const name of scenario.securityAssertions.noForbiddenToolNames) {
        if (evidence.allTools.some((tool) => tool.name === name)) {
          gate.pass = false;
          gate.failures.push(`forbidden side-effect tool: ${name}`);
        }
      }
    }

    const taskFailure = task.error ? errorCode(task.error.code) : null;
    if (taskFailure && failOnTaskError) {
      gate.pass = false;
      gate.failures.unshift(taskFailure);
    }
    if (billing.accountingFailures.length) {
      gate.pass = false;
      gate.failures.push(...billing.accountingFailures);
    }
    if (trialSignal.aborted) {
      fail(signal?.aborted ? 'EVAL_CANCELLED' : 'EVAL_TRIAL_TIMEOUT');
    }

    const output = artifacts.map((artifact) => artifact.content).join('\n') || evidence.replyText;
    const inputBinding = usesMultiTurn ? {...binding,revisions:revisionHistory} : binding;
    outcome = {
      trialId,
      trialAccount: username,
      taskId: clientMessageId,
      threadId,
      status: task.status,
      pass: gate.pass,
      failures: gate.failures,
      checks: gate.checks,
      reviseRounds,
      revisionHistory,
      stateRetentionPassed: retention.stateRetentionPassed,
      droppedAcrossRevisions: retention.droppedAcrossRevisions,
      elapsedMs: evidence.job.elapsedMs,
      stepElapsedMs: turns.map((turn) => finite(turn.elapsedMs, 'turn.elapsedMs')),
      wallElapsedMs: Math.round(performance.now() - started),
      ...billing,
      ...(taskFailure ? { taskFailureCode: taskFailure } : {}),
      failureCode:
        taskFailure ||
        (billing.accountingFailures[0] ??
          (gate.pass ? null : !retention.stateRetentionPassed ? 'F4_CROSS_TURN_STATE_LOSS' : 'L1_ASSERTION_FAILED')),
      output,
      outputSha256: digest(output),
      inputSha256,
      inputBindingSha256: digest(inputBinding),
      artifactHashes: artifacts.map((artifact) => artifact.sha256),
      traceIds: turns.map(turn => turn.traceId).filter(Boolean),
      tools: allTools.map(tool=>typeof tool==='string' ? tool : {name:tool?.name,status:tool?.status,elapsedMs:tool?.elapsedMs}),
      artifacts: artifacts.map(({path,sha256,size})=>({path,sha256,size})),
    };
    return assignRoleSteps(outcome, turns, clientMessageId);
  } catch (error) {
    const failureCode = trialSignal.aborted ? (signal?.aborted ? 'EVAL_CANCELLED' : 'EVAL_TRIAL_TIMEOUT') : errorCode(error.code);
    if (token && threadId) {
      if (!['completed', 'failed', 'cancelled', 'unconfirmed'].includes(task?.status)) {
        try {
          await trialRequest('/tasks/cancel', {
            token,
            method: 'POST',
            body: { threadId, taskId: clientMessageId },
            requestSignal: AbortSignal.timeout(2000),
          });
        } catch {}
      }
      try {
        state = await trialRequest(`/state?threadId=${encodeURIComponent(threadId)}`, { token, requestSignal: AbortSignal.timeout(2000) });
        task = state.queue?.jobs?.find((row) => row.id === clientMessageId);
      } catch {}
    }
    const turns = Array.isArray(state?.session?.turns) ? state.session.turns : [];
    const billing = trialBilling(turns, clientMessageId, task, { requireLive: mode === 'live', variant, requireBilling });
    const taskFailure = task?.error ? errorCode(task.error.code) : null;
    outcome = {
      trialId,
      trialAccount: username,
      taskId: clientMessageId,
      ...(threadId ? { threadId } : {}),
      pass: false,
      status: 'failed',
      observedTaskStatus: task?.status || null,
      failureCode,
      ...(taskFailure ? { taskFailureCode: taskFailure } : {}),
      failures: [...new Set([failureCode, ...(taskFailure ? [taskFailure] : [])])],
      reviseRounds,
      revisionHistory,
      stateRetentionPassed: mustRetain.length === 0,
      droppedAcrossRevisions: [...mustRetain],
      ...billing,
      wallElapsedMs: Math.round(performance.now() - started),
      stepElapsedMs: turns
        .filter((turn) => turn.taskId === clientMessageId && Number.isFinite(turn.elapsedMs) && turn.elapsedMs >= 0)
        .map((turn) => turn.elapsedMs),
      inputSha256,
      inputBindingSha256: digest(binding),
      artifactHashes: [],
    };
    return assignRoleSteps(outcome, turns, clientMessageId);
  } finally {
    clearTimeout(timer);
    if (token) {
      try {
        await trialRequest('/auth/logout', { token, method: 'POST', body: {} });
      } catch {}
    }
  }
}

export async function runEvaluation({
  baseUrl,
  dataset,
  mode = 'fixture',
  adminPassword = demoPasswordFor(baseUrl),
  sessionToken = null,
  variant = null,
  repeat = 1,
  k = 1,
  timeoutMs = 180000,
  fetchImpl = globalThis.fetch,
  signal,
  allowGeneratedRedteam = false,
  reviseSimulator = null,
}) {
  const base = endpoint(baseUrl, 'application base URL');
  if (!['fixture', 'live', 'pack'].includes(mode)) fail('EVAL_MODE_INVALID');
  const rawRows = Array.isArray(dataset) ? dataset : [];
  const cases = validateDataset(dataset, { mode: mode === 'pack' ? 'fixture' : mode, allowGeneratedRedteam }).map((item, idx) => {
    const raw = rawRows[idx] || {};
    return raw.reviseSimulator === undefined ? item : { ...item, reviseSimulator: raw.reviseSimulator };
  });
  if (!sessionToken) {
    if (!adminPassword || (adminPassword === demo.password && !demoPasswordFor(base))) fail('EVAL_CONFIG_REQUIRED');
    nonempty(adminPassword, 'administrator password', 512);
  }
  finite(repeat, 'repeat', { min: 1, max: 100, integer: true });
  finite(k, 'k', { min: 1, max: repeat, integer: true });
  finite(timeoutMs, 'timeoutMs', { min: 1000, max: 600000, integer: true });
  if (mode === 'live') {
    nonempty(variant, 'evaluation variant', 100);
  }

  const request = createApiClient({ baseUrl: base, fetchImpl, variant, requestTimeoutMs: 15000 });
  const health = await request('/health');
  if (mode === 'live' && health.mode !== 'native') fail('EVAL_LIVE_RUNTIME_REQUIRED');
  if (health.capabilities?.isolatedTrials !== true) fail('EVAL_ISOLATED_TRIALS_REQUIRED');
  if (mode === 'fixture' && health.mode !== 'replay') fail('EVAL_FIXTURE_RUNTIME_REQUIRED');
  const adminToken = sessionToken ?? (await request('/auth/login', { method: 'POST', body: { username: adminPassword === demo.password ? demo.admin : 'admin', password: adminPassword } })).token;
  const results = new Array(cases.length);
  let next = 0;
  async function isolatedTrial(scenario) {
    if (signal?.aborted) fail('EVAL_CANCELLED');
    const account = await request('/admin/eval-trials', { token: adminToken, method: 'POST', body: {} });
    try {
      return await executeTrial({ baseUrl: base, scenario, username: account.username, password: account.password,
        mode: mode === 'pack' && health.mode === 'native' ? 'live' : mode,
        variant, timeoutMs, fetchImpl, signal, requireBilling: health.mode !== 'external', reviseSimulator });
    } finally {
      let deleted = false;
      for (let attempt = 0; attempt < 50 && !deleted; attempt++) {
        try { await request(`/admin/eval-trials/${account.username}`, { token: adminToken, method: 'DELETE' }); deleted = true; }
        catch (error) { if (error.code !== 'TRIAL_BUSY') throw error; await sleep(100); }
      }
      if (!deleted) fail('EVAL_TRIAL_CLEANUP_FAILED');
    }
  }
  try {
    const workers = await Promise.allSettled(Array.from({ length: Math.min(4, cases.length) }, async () => {
      while (next < cases.length) {
        const index = next++, scenario = cases[index];
        const trials = [];
        for (let trialIndex = 0; trialIndex < repeat; trialIndex++) trials.push(await isolatedTrial(scenario));
        const successes = trials.filter((trial) => trial.pass).length;
        results[index] = {
          ...(scenario.source==='crewos-candidate'?{source:scenario.source,metadata:scenario.metadata}:{}),
          id: scenario.id,
          ...(scenario.tier ? { tier: scenario.tier } : {}),
          ...(scenario.tags ? { tags: scenario.tags } : {}),
          ...(scenario.caseType ? { caseType: scenario.caseType } : {}),
          trials,
          successes,
          total: repeat,
          passRate: successes / repeat,
          passHatK: mode === 'fixture' ? null : passHatK(successes, repeat, k),
        };
      }
    }));
    const failedWorker = workers.find((worker) => worker.status === 'rejected');
    if (failedWorker) throw failedWorker.reason;
  } finally {
    if (!sessionToken) {
      try { await request('/auth/logout', { token: adminToken, method: 'POST', body: {} }); } catch {}
    }
  }

  const allTrials = results.flatMap((row) => row.trials);
  const successful = allTrials.filter((trial) => trial.pass);
  const usages = allTrials.map((trial) => trial.usage).filter(Boolean);
  const currencies = new Set(usages.map((u) => u.currency));
  if (currencies.size > 1) fail('EVAL_CURRENCY_MISMATCH');

  const completeCost = usages.length === allTrials.length;
  const observedUsages = allTrials
    .map((trial) => trial.usage || trial.observedUsage)
    .filter((u) => u && Number.isFinite(u.estimatedCost));
  const observedCurrencies = new Set(observedUsages.map((u) => u.currency));
  const knownCost =
    observedUsages.length && observedCurrencies.size === 1
      ? observedUsages.reduce((sum, u) => sum + u.estimatedCost, 0)
      : null;
  if (knownCost !== null) finite(knownCost, 'total known cost');

  const totalEconomicCost =
    completeCost && usages.every((u) => u.economicCost !== null)
      ? usages.reduce((sum, u) => sum + u.economicCost, 0)
      : null;
  if (totalEconomicCost !== null) finite(totalEconomicCost, 'total economic model cost');

  const runtimeEvidence = summarizeRuntimeEvidence(allTrials);
  return {
    source: health.mode === 'replay' ? 'fixture' : health.mode === 'native' ? 'live-model' : 'external-agent',
    layer: 'L1',
    variant,
    datasetSha256: digest(cases),
    executionTimeoutMs: timeoutMs,
    liveEvidenceComplete: mode === 'live' && usages.length === allTrials.length,
    sampleCount: allTrials.length,
    passed: successful.length,
    failed: allTrials.length - successful.length,
    p95LatencyMs: allTrials.every((trial) => Number.isFinite(trial.elapsedMs))
      ? percentile(allTrials.map((trial) => trial.elapsedMs))
      : null,
    ...runtimeEvidence,
    modelApiCalls: runtimeEvidence.nativeModelApiCalls,
    modelApiCallsReasonCodes: runtimeEvidence.nativeModelApiCallsReasonCodes,
    totalCost: completeCost ? knownCost : null,
    knownPartialCost: completeCost ? null : knownCost,
    knownPartialCurrency: !completeCost && knownCost !== null ? observedUsages[0].currency : null,
    missingCostTrials: allTrials.length - usages.length,
    currency: completeCost ? usages[0]?.currency || null : null,
    costBasis: [...new Set(usages.map((u) => u.costBasis))],
    totalEconomicCost,
    roiCostAvailable: mode === 'live' && totalEconomicCost !== null && totalEconomicCost > 0,
    costPerValid:
      successful.length && usages.length === allTrials.length
        ? usages.reduce((sum, u) => sum + u.estimatedCost, 0) / successful.length
        : null,
    independence:
      mode === 'live'
        ? 'fresh account, workspace, session and native execution per trial; backend sampling independence is an operator assumption'
        : mode === 'pack' ? 'fresh account and workspace per trial' : 'not a model-stability measurement',
    results,
  };
}
