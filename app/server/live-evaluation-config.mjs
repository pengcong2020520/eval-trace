import { demoPasswordFor } from '../eval/demo-accounts.mjs';
/** Shared bootstrap/preflight configuration. Resolving it performs no network calls. */
export function liveEvaluationConfig({ env = process.env, catalogue = null } = {}) {
  const baseUrl = env.EVAL_APP_URL || 'http://127.0.0.1:4317';
  return {
    app: { baseUrl, adminPassword: env.APP_ADMIN_PASSWORD || demoPasswordFor(baseUrl) },
    judge: {
      baseUrl: env.EVAL_JUDGE_URL || env.AGENT_GATEWAY_URL,
      apiKey: env.EVAL_JUDGE_API_KEY || env.AGENT_GATEWAY_KEY,
      model: env.EVAL_JUDGE_MODEL || env.CODEX_MODEL,
      modelRevision: env.EVAL_JUDGE_MODEL_REVISION || env.EVAL_JUDGE_MODEL || env.CODEX_MODEL,
      revisionPolicy: env.EVAL_JUDGE_REVISION_POLICY || (env.EVAL_JUDGE_MODEL_REVISION ? 'response-revision' : 'declared-model'),
    },
    calibrationPath: env.APP_CALIBRATION_FILE, rubricPath: env.APP_RUBRIC_FILE,
    datasetPath: env.APP_LIVE_DATASET_FILE, baselinePath: env.APP_BASELINE_FILE,
    timeoutMs: Number(env.APP_EVAL_TRIAL_TIMEOUT_MS || 480000),
    stabilityTrials: env.APP_EVAL_STABILITY_TRIALS === undefined ? undefined : Number(env.APP_EVAL_STABILITY_TRIALS),
    baselineVariant: env.EVAL_BASELINE_VARIANT || catalogue?.stable,
    candidateVariant: env.EVAL_CANDIDATE_VARIANT || catalogue?.candidate,
  };
}
