import { fail } from '../eval/validation.mjs';

const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validModel = value => typeof value === 'string' && value.trim() && !value.includes('[REDACTED');

// Observe the same authenticated /state body consumed by the trial runner.
// Keep only build metadata, never the headers, message or session contents.
export function observeLiveBuild(fetchImpl, baseUrl) {
  const sessions = new Map();
  async function observe(url, options) {
    const response = await fetchImpl(url, options);
    if (!response.ok || !url.startsWith(baseUrl + '/state?')) return response;
    const threadId = new URL(url).searchParams.get('threadId');
    return { ok: response.ok, status: response.status, async json() {
      const state = await response.json();
      const { id, turns } = state.session ?? {};
      if (Array.isArray(turns)) {
        sessions.set(threadId, turns.map(({ taskId, agentHash, selectedModel, variant, usage }) => ({
          taskId, agentHash, selectedModel, variant,
          consistent: id === threadId && variant === usage?.variant &&
            (usage?.selectedModel === undefined || usage.selectedModel === selectedModel),
        })));
      }
      return state;
    } };
  }

  function bind(report) {
    const trials = report.results.flatMap(row => row.trials);
    for (const trial of trials) {
      const turns = sessions.get(trial.threadId)?.filter(turn => turn.taskId === trial.taskId) ?? [];
      const first = turns[0];
      if (!turns.some(turn => turn.agentHash !== undefined || turn.selectedModel !== undefined)) continue;
      if (turns.length !== trial.stepElapsedMs?.length || !validHash(first.agentHash) || !validModel(first.selectedModel) ||
          turns.some(turn => !turn.consistent || turn.variant !== report.variant ||
            turn.agentHash !== first.agentHash || turn.selectedModel !== first.selectedModel)) fail('LIVE_BUILD_BINDING_INVALID');
      trial.agentHash = first.agentHash;
      trial.selectedModel = first.selectedModel;
    }
    // Older servers can still report quality and cost. Neither a version
    // name nor the current catalogue can fill in a missing execution receipt.
    if (!trials.some(trial => trial.agentHash)) return;
    const { agentHash, selectedModel } = trials[0];
    if (trials.some(trial => trial.agentHash !== agentHash || trial.selectedModel !== selectedModel)) fail('LIVE_BUILD_BINDING_INVALID');
    report.agentHash = agentHash;
    report.selectedModel = selectedModel;
  }
  return { fetch: observe, bind };
}

export function matchesLiveBuild(report, variant, hash, sampleCount) {
  if (!validHash(hash) || report?.source !== 'live-model' || report.liveEvidenceComplete !== true ||
      report.variant !== variant || report.agentHash !== hash || !validModel(report.selectedModel) ||
      !Array.isArray(report.results) || report.sampleCount !== sampleCount || !(sampleCount > 0)) return false;
  let count = 0;
  for (const row of report.results) {
    if (!Array.isArray(row?.trials) || !row.trials.length) return false;
    for (const trial of row.trials) {
      if (trial?.agentHash !== hash || trial.selectedModel !== report.selectedModel) return false;
      count++;
    }
  }
  return count === sampleCount;
}
