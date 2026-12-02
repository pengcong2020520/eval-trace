/** Shared bootstrap/preflight configuration. Resolving it performs no network calls. */
export function liveEvaluationConfig({ env = process.env, catalogue = null, goCapabilities = null } = {}) {
  return {
    app: { baseUrl: env.EVAL_APP_URL || 'http://127.0.0.1:4317', slotPassword: env.APP_EVAL_PASSWORD || env.EVAL_SLOT_PASSWORD, resetSecret: env.AGENT_EVAL_RESET_SECRET },
    judge: {
      baseUrl: env.EVAL_JUDGE_URL || env.AGENT_GATEWAY_URL, apiKey: env.EVAL_JUDGE_API_KEY || env.AGENT_GATEWAY_KEY,
      model: env.EVAL_JUDGE_MODEL || env.CODEX_MODEL, modelRevision: env.EVAL_JUDGE_MODEL_REVISION || goCapabilities?.entry?.canonical_id,
      revisionPolicy: env.EVAL_JUDGE_REVISION_POLICY || (goCapabilities ? 'catalog-attested' : 'response-revision'),
      catalogBaseUrl: goCapabilities ? env.AGENT_GATEWAY_URL : env.EVAL_JUDGE_CATALOG_BASE_URL,
      trustedGatewayBaseUrl: env.AGENT_GATEWAY_URL, billingProvider: env.MODEL_BILLING_PROVIDER,
    },
    calibrationPath: env.APP_CALIBRATION_FILE, rubricPath: env.APP_RUBRIC_FILE,
    datasetPath: env.APP_LIVE_DATASET_FILE, baselinePath: env.APP_BASELINE_FILE,
    timeoutMs: Number(env.APP_EVAL_TRIAL_TIMEOUT_MS || 480000),
    baselineVariant: env.EVAL_BASELINE_VARIANT || catalogue?.stable,
    candidateVariant: env.EVAL_CANDIDATE_VARIANT || catalogue?.candidate,
  };
}
