import defaults from '../eval/defaults.json' with { type: 'json' };
import { plannedRepeat } from '../eval/stability.mjs';
import { openSync, readFileSync, fstatSync, closeSync, constants } from 'node:fs';
import { runEvaluation, taskUsage, summarizeRuntimeEvidence } from '../eval/runner.mjs';
import { validateDataset } from '../eval/dataset.mjs';
import { judgeInput, validateCalibrationArtifact, validateRubric } from '../eval/calibration.mjs';
import { createBinaryJudge, requireJudgeConfig } from '../eval/judge.mjs';
import { passHatK, roganGladen, percentile, paretoFrontier, checkRegression } from '../eval/metrics.mjs';
import { digest, finite, nonempty, endpoint, sha256, fail } from '../eval/validation.mjs';
import { readBoundedJson } from '../eval/revision-evidence.mjs';
import { createRedactor } from '../observability/redaction.mjs';
import { matchesLiveBuild, observeLiveBuild } from './live-builds.mjs';

const LIMIT = 32 * 1024 * 1024;
function readArtifact(filename, missingCode) {
  if (typeof filename !== 'string' || !filename) fail(missingCode);
  let fd;
  try {
    fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > LIMIT) fail('LIVE_EVALUATION_ARTIFACT_TOO_LARGE');
    const bytes = readFileSync(fd);
    if (bytes.length > LIMIT) fail('LIVE_EVALUATION_ARTIFACT_TOO_LARGE');
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  } catch (error) { if (error.code === 'LIVE_EVALUATION_ARTIFACT_TOO_LARGE') throw error; fail(missingCode); }
  finally { if (fd !== undefined) closeSync(fd); }
}
const inputBinding = (sc) => digest({ prompt: sc.prompt, revision: sc.revision, ...(sc.revisions?.length ? { revisions: sc.revisions } : {}), attachments: sc.attachments });
const codeOf = (error) => /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'LIVE_EVALUATION_INVALID';

/** Verify an actual runner receipt, rather than trusting an accuracy/cost summary. */
export function validateLiveReport(report, cases, variant, repeat = null) {
  if (report?.source !== 'live-model' || report.liveEvidenceComplete !== true || report.layer !== 'L1') fail('LIVE_BASELINE_PROVENANCE_INVALID');
  if (report.variant !== variant || report.datasetSha256 !== digest(cases)) fail('LIVE_BASELINE_BINDING_INVALID');
  if (!Array.isArray(report.results) || report.results.length !== cases.length || new Set(report.results.map((r) => r.id)).size !== cases.length) fail('LIVE_BASELINE_CASES_INVALID');
  const receipts = new Set(), trials = [];
  for (const sc of cases) {
    const row = report.results.find((r) => r.id === sc.id);
    if (!row || !Array.isArray(row.trials) || !row.trials.length || row.trials.length > 100 || (repeat !== null && row.trials.length !== repeat)) fail('LIVE_BASELINE_TRIALS_INVALID');
    for (const trial of row.trials) {
      for (const field of ['trialId', 'taskId', 'threadId']) { nonempty(trial[field], field, 200); const key = `${field}:${trial[field]}`; if (receipts.has(key)) fail('LIVE_BASELINE_RECEIPT_REUSED'); receipts.add(key); }
      if (typeof trial.pass !== 'boolean' || !Array.isArray(trial.failures) || !['completed','failed','cancelled','unconfirmed'].includes(trial.status)) fail('LIVE_BASELINE_TRIALS_INVALID');
      if (trial.inputSha256 !== digest(sc.prompt) || trial.inputBindingSha256 !== inputBinding(sc)) fail('LIVE_BASELINE_BINDING_INVALID');
      if (sc.revisions?.length && (trial.reviseRounds !== sc.revisions.length || !Array.isArray(trial.revisionHistory)
        || digest(trial.revisionHistory) !== digest(sc.revisions))) fail('LIVE_REVISION_HISTORY_MISMATCH');
      nonempty(trial.output, 'baseline output');
      if (trial.outputSha256 !== digest(trial.output)) fail('LIVE_BASELINE_OUTPUT_HASH_INVALID');
      if (!Array.isArray(trial.artifactHashes)) fail('LIVE_BASELINE_TRIALS_INVALID');
      trial.artifactHashes.forEach((h) => sha256(h, 'artifact hash'));
      finite(trial.elapsedMs, 'trial elapsedMs');
      const usage = taskUsage([{ taskId: trial.taskId, usage: { ...trial.usage, priced: true, variant,
        // Runner summaries preserve pricingSources, not the individual turn's singular source.
        pricingSource: trial.usage?.pricingSources?.length === 1 ? trial.usage.pricingSources[0] : null } }], trial.taskId, { requireLive: true, variant });
      if (digest(usage) !== digest(trial.usage)) fail('LIVE_BASELINE_BILLING_INVALID');
      trials.push(trial);
    }
    if (row.total !== row.trials.length || row.successes !== row.trials.filter((t) => t.pass).length || row.passRate !== row.successes / row.total) fail('LIVE_BASELINE_COUNTS_INVALID');
  }
  if (report.sampleCount !== trials.length || report.passed !== trials.filter((t) => t.pass).length || report.failed !== trials.length - report.passed) fail('LIVE_BASELINE_COUNTS_INVALID');
  // Plain runner archives predate build capture. If a binding is present it
  // must cover every trial, including the admission baseline's own samples.
  const hasBuild = row => row.agentHash !== undefined || row.selectedModel !== undefined;
  if ((hasBuild(report) || trials.some(hasBuild)) && !matchesLiveBuild(report, variant, report.agentHash, trials.length)) {
    fail('LIVE_BASELINE_BINDING_INVALID');
  }
  const cost = trials.reduce((n,t) => n + t.usage.estimatedCost, 0);
  finite(cost, 'reported cost');
  if (report.totalCost !== cost || report.missingCostTrials !== 0 || new Set(trials.map((t) => t.usage.currency)).size !== 1 || report.currency !== trials[0].usage.currency) fail('LIVE_BASELINE_BILLING_INVALID');
  const economicCost = trials.every((t) => t.usage.economicCost !== null) ? trials.reduce((n,t) => n + t.usage.economicCost, 0) : null;
  if (report.totalEconomicCost !== economicCost || report.roiCostAvailable !== (economicCost !== null && economicCost > 0)) fail('LIVE_BASELINE_BILLING_INVALID');
  return report;
}

/** Trusted bootstrap only: credentials and file locations are never accepted from job HTTP bodies. */
export function createLiveEvaluationRunner({ config = {}, fetchImpl = globalThis.fetch } = {}) {
  let published=null;
  const redactor = createRedactor({ secrets: [config.app?.adminPassword, config.judge?.apiKey].filter((v) => typeof v === 'string' && v) });
  function snapshot(stage) {
    if (!['L2', 'L3'].includes(stage)) fail('EVALUATION_STAGE_INVALID');
    const active=published?.();
    const calibration = active?.calibration ?? readArtifact(config.calibrationPath, 'HUMAN_CALIBRATION_REQUIRED');
    const baseline = readArtifact(config.baselinePath, 'LIVE_BASELINE_REQUIRED');
    const rubric = validateRubric(active?.rubric ?? readArtifact(config.rubricPath, 'LIVE_RUBRIC_REQUIRED'));
    const raw = readArtifact(config.datasetPath, 'HUMAN_REVIEWED_DATASET_REQUIRED');
    const dataset = Array.isArray(raw) ? raw : raw.cases, cases = validateDataset(dataset, { mode: 'live' });
    if (cases.length > 100) fail('LIVE_EVALUATION_DATASET_TOO_LARGE');
    const judge = requireJudgeConfig(config.judge || {});
    const app = { baseUrl: endpoint(config.app?.baseUrl, 'application URL'),
      adminPassword: nonempty(config.app?.adminPassword, 'administrator password', 512) };
    const baselineVariant = nonempty(config.baselineVariant, 'baseline variant', 100), candidateVariant = nonempty(config.candidateVariant, 'candidate variant', 100);
    if (baselineVariant === candidateVariant) fail('LIVE_VARIANTS_MUST_DIFFER');
    validateCalibrationArtifact(calibration, { ...judge, rubric, requireLive: true });
    if (active && cases.some(sc=>[digest(sc.prompt),digest(judgeInput(sc))].some(h=>active.exampleHashes.includes(h)))) fail('LIVE_CALIBRATION_DATASET_OVERLAP');
    if (dataset.some((row) => row.targetDataset === 'calibration') || cases.some((sc) => calibration.reviewManifest.some((r) => [digest(sc.prompt), digest(judgeInput(sc))].includes(r.inputSha256)))) fail('LIVE_CALIBRATION_DATASET_OVERLAP');
    if (baseline?.variant !== baselineVariant || baseline.datasetSha256 !== digest(cases)) fail('LIVE_BASELINE_BINDING_INVALID');
    validateLiveReport(baseline.report, cases, baselineVariant);
    if (cases.some((sc) => sc.rubricIds.length && !sc.rubricIds.includes(rubric.id))) fail('LIVE_DATASET_RUBRIC_MISMATCH');
    const timeoutMs = finite(config.timeoutMs ?? 180000, 'trial timeout', { min: 1000, max: 600000, integer: true });
    const jobTimeoutMs = finite(config.jobTimeoutMs ?? 3600000, 'job timeout', { min: timeoutMs, max: 21600000, integer: true });
    const repeat = stage==='L3' ? plannedRepeat(config.stabilityTrials) : 1;
    const thresholds = Object.fromEntries(Object.entries(defaults.live).map(([key,value])=>[key,config[key]??value]));
    for (const [key,value] of Object.entries(thresholds)) finite(value, key, { max: key === 'maxCostIncrease' ? Infinity : 1 });
    const configDigest = digest({ stage, repeat, app: { baseUrl: app.baseUrl, credentialSha256: digest(app.adminPassword) },
      judge: { ...judge, apiKey: digest(judge.apiKey) }, rubric, calibration, baseline, dataset, baselineVariant, candidateVariant, timeoutMs, jobTimeoutMs, thresholds, judgePricing: config.judgePricing || null });
    return { app, judge, rubric, calibration, dataset, cases, baseline, baselineVariant, candidateVariant, timeoutMs, jobTimeoutMs, thresholds, repeat, configDigest };
  }
  function preflight(stage) {
    try { const data = snapshot(stage); return { available: true, reasonCodes: [], source: 'live-model', minimumHumanGoldSamples: defaults.calibration.samples, configDigest: data.configDigest, repeat:data.repeat, jobTimeoutMs: data.jobTimeoutMs }; }
    catch (error) { return { available: false, reasonCodes: [codeOf(error)], source: 'live-model', minimumHumanGoldSamples: defaults.calibration.samples, modelApiCalls: 0 }; }
  }
  return {
    preflight,
    usePublishedCalibration(resolve) { published=resolve; },
    async execute(stage, { signal, expectedConfigDigest, onProgress = () => {} } = {}) {
      const data = snapshot(stage);
      if (expectedConfigDigest !== data.configDigest) fail('LIVE_EVALUATION_CONFIG_CHANGED');
      signal?.throwIfAborted();
      const { app, judge, rubric, calibration, dataset, cases, baselineVariant, candidateVariant, timeoutMs, thresholds } = data;
      const healthResponse = await fetchImpl(`${app.baseUrl}/health`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), redirect: 'error' });
      if (!healthResponse.ok) fail('LIVE_EVALUATION_RUNTIME_UNAVAILABLE');
      const health = await readBoundedJson(healthResponse);
      if (health.mode !== 'native' || health.evidenceMode !== 'live-model' || health.capabilities?.isolatedTrials !== true) fail('EVAL_LIVE_RUNTIME_REQUIRED');
      if (![baselineVariant,candidateVariant].every((v) => health.availableVariants?.includes(v))) fail('LIVE_VARIANT_UNAVAILABLE');
      const {repeat} = data, k = repeat;
      let judgeApiCalls = 0;
      const judgeBilling = [], nativeReports = {}, judgments = [];
      const live = { source: 'live-model', layer: stage, sampleCount: cases.length * repeat, passed: 0, failed: null, baselineVariant, candidateVariant,
        datasetSha256: digest(cases), configurationSha256: data.configDigest, baselineAdmissionSha256: digest(data.baseline),
        calibration: { available: true, artifactSha256: calibration.artifactSha256, sampleCount: calibration.total, tpr: calibration.tpr, tnr: calibration.tnr },
        versionProvenance: { model: judge.model, modelRevision: judge.modelRevision, revisionPolicy: judge.revisionPolicy, judgeFingerprint: calibration.judgeFingerprint },
        repeat, k, modelApiCalls: null, nativeModelApiCalls: null, knownPartialNativeModelApiCalls: null,
        nativeModelApiCallsReasonCodes: ['NATIVE_REPORT_INCOMPLETE'], modelApiCallsReasonCodes: ['NATIVE_REPORT_INCOMPLETE'],
        latencySummary: null, tokenEfficiency: null, judgeApiCalls: 0, totalCost: null, cost: null, costCny: null, currency: null,
        costBasis: 'live-accounting-incomplete', reports: nativeReports, judgments, judgeBilling, releaseGate: { passed: false, reasonCodes: ['LIVE_EVALUATION_RUNNING'] }, pareto: { available: false, reasonCodes: ['LIVE_EVALUATION_RUNNING'] } };
      const emit = () => { live.judgeApiCalls = judgeApiCalls;
        const reports = Object.values(nativeReports), nativeCurrencies = new Set(reports.map((r) => r.currency));
        const observed = summarizeRuntimeEvidence(reports.flatMap((report) => report.results?.flatMap((row) => row.trials) || []));
        live.nativeModelApiCalls = reports.length === 2 && reports.every((report) => Number.isSafeInteger(report.nativeModelApiCalls)) ? reports.reduce((sum, report) => sum + report.nativeModelApiCalls, 0) : null;
        live.knownPartialNativeModelApiCalls = observed.knownPartialNativeModelApiCalls;
        live.nativeModelApiCallsReasonCodes = live.nativeModelApiCalls === null ? reports.length < 2 ? ['NATIVE_REPORT_INCOMPLETE'] : observed.nativeModelApiCallsReasonCodes : [];
        live.modelApiCalls = live.nativeModelApiCalls === null ? null : live.nativeModelApiCalls + judgeApiCalls;
        live.modelApiCallsReasonCodes = live.nativeModelApiCallsReasonCodes;
        live.latencySummary = observed.latencySummary; live.tokenEfficiency = observed.tokenEfficiency;
        const pricedJudge = judgeBilling.filter(Boolean), judgeCurrencies = new Set(pricedJudge.map((b) => b.currency));
        live.knownPartialNativeCurrency = reports.length && nativeCurrencies.size === 1 && reports.every((r) => r.currency && r.totalCost !== null) ? reports[0].currency : null;
        live.knownPartialNativeCost = live.knownPartialNativeCurrency ? reports.reduce((n,r) => n + r.totalCost, 0) : null;
        live.knownPartialJudgeCurrency = pricedJudge.length && judgeCurrencies.size === 1 ? pricedJudge[0].currency : null;
        live.knownPartialJudgeCost = live.knownPartialJudgeCurrency ? pricedJudge.reduce((n,b) => n + b.cashCost, 0) : null;
        onProgress(redactor.object(live)); };
      emit();
      // Each arm uses fresh accounts, workspaces and sessions. Prior baseline outputs are admission evidence only.
      for (const [name,variant] of [['baseline',baselineVariant],['candidate',candidateVariant]]) {
        const observer = observeLiveBuild(fetchImpl, app.baseUrl);
        const report = await runEvaluation({ ...app, dataset, mode: 'live', variant, repeat, k, timeoutMs, fetchImpl: observer.fetch, signal });
        nativeReports[name] = report;
        emit();
        validateLiveReport(report, cases, variant, repeat);
        observer.bind(report);
        if (name === 'baseline') {
          const prior = data.baseline.report;
          if ((prior.agentHash !== undefined && prior.agentHash !== report.agentHash) ||
              (prior.selectedModel !== undefined && prior.selectedModel !== report.selectedModel)) fail('LIVE_BASELINE_BINDING_INVALID');
        } else if (Boolean(report.agentHash) !== Boolean(nativeReports.baseline.agentHash) ||
            (report.agentHash && report.agentHash === nativeReports.baseline.agentHash)) fail('LIVE_BUILD_BINDING_INVALID');
      }
      if (stage === 'L3') {
        // Count only exercised multi-round cases with explicit retention checks.
        const scenarios = cases.filter(sc => sc.revisions?.length >= 2 && sc.mustRetainAcrossRevisions?.length);
        const trials = scenarios.flatMap(sc => nativeReports.candidate.results.find(r => r.id === sc.id).trials);
        const retained = trials.filter(t => t.stateRetentionPassed === true && t.status === 'completed').length;
        live.multiTurn = { scenarios: scenarios.length, trials: trials.length, retained,
          passed: trials.length > 0 && retained === trials.length };
      }
      const nativeReceipts = new Set();
      for (const report of [data.baseline.report, nativeReports.baseline, nativeReports.candidate]) {
        for (const trial of report.results.flatMap((r) => r.trials)) for (const field of ['trialId','taskId','threadId']) {
          const receipt = `${field}:${trial[field]}`;
          if (nativeReceipts.has(receipt)) fail('LIVE_COMPARISON_RECEIPT_REUSED'); nativeReceipts.add(receipt);
        }
      }
      // Billing observes the same bounded real HTTP responses used by the judge; it never invents request counts from trials.
      const billingFetch = async (url, options) => {
        const modelCall = url === `${judge.baseUrl}/chat/completions` && options?.method === 'POST';
        if (modelCall) { judgeApiCalls++; emit(); }
        const response = await fetchImpl(url, options);
        if (modelCall) {
          let billing = null;
          try {
            const body = await readBoundedJson(response.clone()), u = body.usage;
            if (!response.ok || body.model !== judge.model) fail('JUDGE_MODEL_MISMATCH');
            nonempty(body.id, 'judge billing request id', 200);
            finite(u?.prompt_tokens, 'judge input tokens', { integer: true }); finite(u?.completion_tokens, 'judge output tokens', { integer: true });
            if (config.judgePricing) {
              const p = config.judgePricing, cached = u.prompt_tokens_details?.cached_tokens ?? 0;
              if (!['CNY','USD'].includes(p.currency)) fail('EVAL_CURRENCY_REQUIRED');
              finite(cached,'judge cached tokens',{ integer:true, max:u.prompt_tokens });
              for (const value of [p.inputPerMillion,p.cachedInputPerMillion,p.outputPerMillion]) finite(value,'judge pricing');
              const cost = ((u.prompt_tokens-cached)*p.inputPerMillion+cached*p.cachedInputPerMillion+u.completion_tokens*p.outputPerMillion)/1000000;
              finite(cost,'judge cost'); billing = { requestId: body.id, cashCost: cost, currency:p.currency, economicCost:cost, costBasis:'configured-model-rate-estimate' };
            }
          } catch { /* Missing or invalid judge pricing cannot be presented as zero. */ }
          judgeBilling.push(billing); emit();
        }
        return response;
      };
      const binaryJudge = createBinaryJudge(config.judge, { fetchImpl: billingFetch });
      const verdicts = { baseline: [], candidate: [] }, requestIds = new Set();
      for (const sc of cases) {
        const baselineTrials = nativeReports.baseline.results.find((r) => r.id === sc.id).trials;
        const candidateTrials = nativeReports.candidate.results.find((r) => r.id === sc.id).trials;
        for (let i = 0; i < repeat; i++) {
          signal?.throwIfAborted();
          const pair = await binaryJudge.evaluatePair({ input: judgeInput(sc), baselineOutput: baselineTrials[i].output, candidateOutput: candidateTrials[i].output, rubric, calibration, admission: 'release', signal });
          for (const id of pair.requestIds) { if (requestIds.has(id) || calibration.reviewManifest.some((r) => r.requestIds.includes(id))) fail('JUDGE_REQUEST_REUSED'); requestIds.add(id); }
          judgments.push({ caseId: sc.id, trialIndex: i, baselineTrialId: baselineTrials[i].trialId, candidateTrialId: candidateTrials[i].trialId, ...pair });
          verdicts.baseline.push({ id: sc.id, semantic: pair.baselinePass, joint: pair.baselinePass && baselineTrials[i].pass });
          verdicts.candidate.push({ id: sc.id, semantic: pair.pass, joint: pair.pass && candidateTrials[i].pass }); emit();
        }
      }
      const metrics = {};
      for (const name of ['baseline','candidate']) {
        const values = verdicts[name], report = nativeReports[name], jointPassed = values.filter((v) => v.joint).length;
        const accuracy = roganGladen(values.filter((v) => v.semantic).length / values.length, calibration.tpr, calibration.tnr);
        const stability = stage === 'L3' ? cases.reduce((n,sc) => n + passHatK(values.filter((v) => v.id===sc.id && v.joint).length, repeat, k),0)/cases.length : null;
        metrics[name] = { id: name === 'baseline' ? baselineVariant : candidateVariant, source:'live-model',sampleCount:values.length,
          accuracy, observedSemanticAccuracy: values.filter((v)=>v.semantic).length/values.length, coverage:jointPassed/values.length, passHatK:stability,
          p95LatencyMs:percentile(report.results.flatMap((r)=>r.trials.map((t)=>t.elapsedMs))),
          costPerValid:jointPassed && report.totalEconomicCost !== null ? report.totalEconomicCost/jointPassed : null,
          currency:report.currency, calibrationFingerprint:calibration.artifactSha256, jointPassed };
      }
      const qualityReasons = [];
      if (metrics.candidate.accuracy < thresholds.minAccuracy) qualityReasons.push('LIVE_ABSOLUTE_ACCURACY_FAILED');
      if (metrics.baseline.accuracy-metrics.candidate.accuracy > thresholds.maxAccuracyDrop + Number.EPSILON) qualityReasons.push('LIVE_ACCURACY_REGRESSED');
      if (metrics.candidate.coverage < thresholds.minAccuracy) qualityReasons.push('LIVE_JOINT_VALIDITY_FAILED');
      if (live.multiTurn?.trials && !live.multiTurn.passed) qualityReasons.push('LIVE_RETENTION_FAILED');
      if (stage === 'L3' && metrics.candidate.passHatK < thresholds.minPassHatK) qualityReasons.push('LIVE_STABILITY_FAILED');
      const nativeCosts = Object.values(nativeReports).map((r)=>r.totalCost), currencies = new Set([...Object.values(nativeReports).map((r)=>r.currency), ...judgeBilling.filter(Boolean).map((b)=>b.currency)]);
      const billingComplete = judgeBilling.length === judgeApiCalls && judgeBilling.every(Boolean) && currencies.size === 1;
      const totalCost = billingComplete ? nativeCosts.reduce((n,c)=>n+c,0)+judgeBilling.reduce((n,b)=>n+b.cashCost,0) : null;
      const totalEconomicCost = billingComplete && Object.values(nativeReports).every((r)=>r.totalEconomicCost!==null) && judgeBilling.every((b)=>b.economicCost!==null)
        ? Object.values(nativeReports).reduce((n,r)=>n+r.totalEconomicCost,0)+judgeBilling.reduce((n,b)=>n+b.economicCost,0) : null;
      if (totalCost!==null) finite(totalCost,'full evaluation cost'); if(totalEconomicCost!==null) finite(totalEconomicCost,'full evaluation economic cost');
      const costComparable = metrics.baseline.costPerValid !== null && metrics.baseline.costPerValid > 0 && metrics.candidate.costPerValid !== null && totalEconomicCost !== null && totalEconomicCost > 0;
      const costReasons = costComparable ? [] : ['LIVE_ECONOMIC_COST_UNAVAILABLE'];
      if (costComparable) {
        const frontier=paretoFrontier(Object.values(metrics),{requireLive:true,calibration});
        const candidate=frontier.find((m)=>m.id===candidateVariant),baseline=frontier.find((m)=>m.id===baselineVariant);
        const regression=checkRegression(candidate,baseline,{...thresholds,requireLive:true,calibration});
        if(!regression.passed)costReasons.push('LIVE_REGRESSION_GATE_FAILED');
        live.pareto={available:true,source:'live-model',candidates:frontier,reasonCodes:[]}; live.regression=regression;
      } else live.pareto={available:false,source:'live-model',reasonCodes:costReasons};
      live.passed=metrics.candidate.jointPassed;live.failed=live.sampleCount-live.passed;live.metrics=metrics;
      live.totalCost=totalCost;live.cost=totalCost;live.costCny=billingComplete&&[...currencies][0]==='CNY'?totalCost:null;live.currency=billingComplete?[...currencies][0]:null;
      live.totalEconomicCost=totalEconomicCost;live.costBasis=billingComplete?'native-and-judge-reported-cost':'live-accounting-incomplete';live.judgeBilling=judgeBilling;
      live.qualityGate={passed:!qualityReasons.length,reasonCodes:qualityReasons};live.releaseGate={passed:!qualityReasons.length&&!costReasons.length,reasonCodes:[...qualityReasons,...costReasons]};
      live.reasonCodes=live.releaseGate.reasonCodes; emit(); return redactor.object(live);
    },
  };
}
