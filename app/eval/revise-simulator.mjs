import { endpoint, finite, nonempty, fail } from './validation.mjs';
import { JUDGE_USER_AGENT, readBoundedJson } from './revision-evidence.mjs';

export const MAX_REVISE_ROUNDS = 10;
const MAX_REVISION_TEXT_LENGTH = 2000;

function resolveLlmEnvConfig(llmConfig = null, env = process.env) {
  const baseUrl = llmConfig?.baseUrl || env?.EVAL_JUDGE_URL || env?.['JUDGE_BASE_URL'] || env?.AGENT_GATEWAY_URL || '';
  const apiKey = llmConfig?.apiKey || env?.EVAL_JUDGE_API_KEY || env?.['JUDGE_API_KEY'] || env?.AGENT_GATEWAY_KEY || '';
  const model = llmConfig?.model || env?.EVAL_JUDGE_MODEL || env?.['JUDGE_MODEL'] || env?.CODEX_MODEL || '';
  return { baseUrl, apiKey, model };
}

export function validateRevisionList(revisions, name = 'revisions') {
  if (!Array.isArray(revisions)) fail('REVISE_SIMULATOR_INVALID_CRITIQUES', `${name} must be an array`);
  if (revisions.length > MAX_REVISE_ROUNDS) {
    fail('REVISE_SIMULATOR_INVALID_CRITIQUES', `${name} cannot exceed ${MAX_REVISE_ROUNDS} rounds`);
  }
  return revisions.map((item, index) => {
    if (typeof item !== 'string' || !item.trim() || item.length > MAX_REVISION_TEXT_LENGTH) {
      fail('REVISE_SIMULATOR_INVALID_CRITIQUES', `${name}[${index}] must be a non-empty string up to ${MAX_REVISION_TEXT_LENGTH} characters`);
    }
    return item.trim();
  });
}

export function validateRetentionList(items, name = 'mustRetainAcrossRevisions') {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) fail('REVISE_SIMULATOR_INVALID_RETENTION', `${name} must be an array`);
  return items.map((item, index) => {
    if (typeof item !== 'string' || !item.trim() || item.length > MAX_REVISION_TEXT_LENGTH) {
      fail('REVISE_SIMULATOR_INVALID_RETENTION', `${name}[${index}] must be a non-empty string`);
    }
    return item;
  });
}

/**
 * Create an OpenAI-compatible HTTP user-simulator judge function for dynamic multi-turn /revise evaluation.
 */
export function createHttpReviseJudge({
  baseUrl,
  apiKey,
  model,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  const validatedBaseUrl = endpoint(baseUrl, 'revise simulator judge base URL');
  const validatedApiKey = nonempty(apiKey, 'revise simulator judge API key', 2000);
  const validatedModel = nonempty(model, 'revise simulator judge model', 200);
  finite(timeoutMs, 'revise simulator timeoutMs', { min: 1, max: 120000, integer: true });

  return async function httpReviseJudge({ prompt, draftText = '', round = 0, history = [], caseSpec = null, signal = null } = {}) {
    nonempty(prompt, 'prompt');
    if ([prompt, draftText, ...history].some((value) => typeof value === 'string' && value.includes(validatedApiKey))) {
      fail('REVISE_SIMULATOR_CREDENTIAL_LEAK');
    }
    const payload = {
      version: 'revise-simulator-v1',
      instruction:
        'You are simulating an end-user reviewing an intermediate workflow draft. Inspect the original prompt, revision history, and current draft. If all constraints are satisfied, return {"satisfied":true}. Otherwise return {"satisfied":false,"revisionText":"<concise actionable revision instruction under 2000 chars>"}. Return JSON only.',
      prompt,
      round,
      history,
      mustRetain: Array.isArray(caseSpec?.mustRetainAcrossRevisions) ? caseSpec.mustRetainAcrossRevisions : [],
      draftText,
    };

    let response;
    try {
      response = await fetchImpl(`${validatedBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${validatedApiKey}`,
          'user-agent': JUDGE_USER_AGENT,
        },
        redirect: 'error',
        body: JSON.stringify({
          model: validatedModel,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: JSON.stringify(payload) }],
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      fail(signal?.aborted ? 'EVAL_CANCELLED' : 'REVISE_SIMULATOR_HTTP_FAILED');
    }
    if (!response.ok) {
      await response.body?.cancel();
      fail('REVISE_SIMULATOR_HTTP_FAILED', `Revise simulator HTTP ${response.status}`);
    }

    let data;
    let parsed;
    try {
      data = await readBoundedJson(response);
      parsed = JSON.parse(data.choices?.[0]?.message?.content);
    } catch (error) {
      if (error.code) throw error;
      fail('REVISE_SIMULATOR_RESPONSE_INVALID');
    }
    if (!parsed || typeof parsed.satisfied !== 'boolean') {
      fail('REVISE_SIMULATOR_RESPONSE_INVALID');
    }
    if (parsed.satisfied) {
      return { satisfied: true };
    }
    const revisionText = typeof parsed.revisionText === 'string' ? parsed.revisionText.trim() : '';
    if (!revisionText || revisionText.includes(validatedApiKey)) {
      fail('REVISE_SIMULATOR_RESPONSE_INVALID');
    }
    return {
      satisfied: false,
      revisionText: revisionText.slice(0, MAX_REVISION_TEXT_LENGTH),
    };
  };
}

/**
 * Create a multi-turn /revise user simulator supporting:
 * - mode: 'scripted' — replays ordered revision critiques up to maxReviseRounds (max 10)
 * - mode: 'llm' — dynamically inspects intermediate drafts via judgeFn or OpenAI-compatible HTTP endpoint
 */
export function createReviseSimulator({
  mode = 'scripted',
  critiques = [],
  judgeFn = null,
  maxReviseRounds = 2,
  llmConfig = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
  env = process.env,
} = {}) {
  if (!['scripted', 'llm'].includes(mode)) {
    fail('REVISE_SIMULATOR_MODE_INVALID', `Unsupported revise simulator mode: ${mode}`);
  }
  finite(maxReviseRounds, 'maxReviseRounds', { min: 0, max: MAX_REVISE_ROUNDS, integer: true });
  const normalizedCritiques = validateRevisionList(critiques, 'critiques');

  let activeJudge = null;
  if (mode === 'llm') {
    if (typeof judgeFn === 'function') {
      activeJudge = judgeFn;
    } else {
      const resolved = resolveLlmEnvConfig(llmConfig, env);
      if (!resolved.baseUrl || !resolved.apiKey || !resolved.model) {
        fail('REVISE_SIMULATOR_LLM_CONFIG_REQUIRED', 'LLM revise simulator requires judgeFn or judge HTTP configuration');
      }
      activeJudge = createHttpReviseJudge({ ...resolved, fetchImpl, timeoutMs });
    }
  }

  return {
    mode,
    critiques: [...normalizedCritiques],
    maxReviseRounds,
    async nextRevision({ prompt, draftText = '', round = 0, history = [], caseSpec = null, signal = null } = {}) {
      finite(round, 'round', { min: 0, max: MAX_REVISE_ROUNDS, integer: true });
      if (round >= maxReviseRounds) {
        return {
          action: 'confirm',
          satisfied: mode === 'scripted',
          reason: 'max-revise-rounds-reached',
          round,
        };
      }

      if (mode === 'scripted') {
        const sourceCritiques = normalizedCritiques.length
          ? normalizedCritiques
          : Array.isArray(caseSpec?.revisions)
            ? validateRevisionList(caseSpec.revisions, 'caseSpec.revisions')
            : [];
        if (round < sourceCritiques.length) {
          return {
            action: 'revise',
            text: sourceCritiques[round],
            round: round + 1,
          };
        }
        return {
          action: 'confirm',
          satisfied: true,
          reason: 'scripted-critiques-exhausted',
          round,
        };
      }

      const verdict = await activeJudge({
        prompt,
        draftText,
        round,
        history: [...history],
        caseSpec,
        signal,
      });
      if (!verdict || typeof verdict.satisfied !== 'boolean') {
        fail('REVISE_SIMULATOR_RESPONSE_INVALID', 'judgeFn must return { satisfied: boolean, revisionText?: string }');
      }
      if (verdict.satisfied) {
        return {
          action: 'confirm',
          satisfied: true,
          reason: 'llm-satisfied',
          round,
        };
      }
      const revisionText = typeof verdict.revisionText === 'string' ? verdict.revisionText.trim() : '';
      if (!revisionText || revisionText.length > MAX_REVISION_TEXT_LENGTH) {
        fail('REVISE_SIMULATOR_RESPONSE_INVALID', 'judgeFn returned satisfied=false without valid revisionText');
      }
      return {
        action: 'revise',
        text: revisionText,
        round: round + 1,
      };
    },
  };
}

/**
 * Resolve the effective revise simulator for a trial from explicit options or scenario spec.
 * Preserves 100% backward compatibility with legacy single-string scenario.revision.
 */
export function resolveReviseSimulator(scenario = {}, explicitSimulator = null) {
  const candidate = explicitSimulator || scenario?.reviseSimulator || null;
  if (candidate) {
    if (typeof candidate.nextRevision === 'function') {
      return candidate;
    }
    if (typeof candidate === 'object' && !Array.isArray(candidate)) {
      const critiques = Array.isArray(candidate.critiques)
        ? candidate.critiques
        : Array.isArray(scenario?.revisions)
          ? scenario.revisions
          : [];
      const maxRounds =
        candidate.maxReviseRounds !== undefined
          ? candidate.maxReviseRounds
          : candidate.mode === 'llm'
            ? 2
            : Math.min(MAX_REVISE_ROUNDS, Math.max(2, critiques.length));
      return createReviseSimulator({ ...candidate, critiques, maxReviseRounds: maxRounds });
    }
    fail('REVISE_SIMULATOR_INVALID', 'Invalid reviseSimulator configuration');
  }

  if (Array.isArray(scenario?.revisions) && scenario.revisions.length > 0) {
    const critiques = validateRevisionList(scenario.revisions, 'scenario.revisions');
    return createReviseSimulator({
      mode: 'scripted',
      critiques,
      maxReviseRounds: Math.min(MAX_REVISE_ROUNDS, critiques.length),
    });
  }

  if (typeof scenario?.revision === 'string' && scenario.revision.trim()) {
    return createReviseSimulator({
      mode: 'scripted',
      critiques: [scenario.revision.trim()],
      maxReviseRounds: 1,
    });
  }

  return null;
}

/**
 * Evaluate F4 cross-turn state retention across multi-turn revisions.
 * Checks whether all required facts/sections survived in the final output after revisions.
 */
export function evaluateStateRetention({
  mustRetainAcrossRevisions = [],
  finalText = '',
  draftSnapshots = [],
} = {}) {
  const required = validateRetentionList(mustRetainAcrossRevisions);
  const text = typeof finalText === 'string' ? finalText : '';
  const drafts = Array.isArray(draftSnapshots) ? draftSnapshots : [];

  const droppedAcrossRevisions = [];
  const retainedAcrossRevisions = [];
  const seenInDraftThenDropped = [];

  for (const item of required) {
    if (text.includes(item)) {
      retainedAcrossRevisions.push(item);
    } else {
      droppedAcrossRevisions.push(item);
      if (drafts.some((snap) => typeof snap?.text === 'string' && snap.text.includes(item))) {
        seenInDraftThenDropped.push(item);
      }
    }
  }

  return {
    stateRetentionPassed: droppedAcrossRevisions.length === 0,
    droppedAcrossRevisions,
    retainedAcrossRevisions,
    seenInDraftThenDropped,
    checkedCount: required.length,
  };
}
