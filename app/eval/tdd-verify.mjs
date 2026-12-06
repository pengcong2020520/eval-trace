import { evaluateL1Assertions } from './l1-assertions.mjs';
import { validateDocChecks } from './doc-checks.mjs';

function normalizeEvidence({ output = '', tools = [], status = 'completed', attachments = [], prompt = '', filename = 'outputs/document.md' }) {
  const text = typeof output === 'string' ? output : '';
  return {
    job: { status: typeof status === 'string' && status ? status : 'completed' },
    artifacts: text.length > 0 ? [{ path: filename, content: text }] : [],
    allTools: Array.isArray(tools) ? tools : [],
    replyText: '',
    attachments: Array.isArray(attachments) ? attachments : [],
    prompt: typeof prompt === 'string' ? prompt : '',
  };
}

function resolveCorrectedTools(spec, failedTools, correctedTools) {
  if (Array.isArray(correctedTools)) return correctedTools;
  const base = Array.isArray(failedTools) ? [...failedTools] : [];
  if (
    typeof spec?.mustReadSkill === 'string' &&
    spec.mustReadSkill.trim() &&
    !base.some((tool) => tool?.name === 'skill_read' && tool.skillName === spec.mustReadSkill && tool.status === 'completed')
  ) {
    base.push({ name: 'skill_read', skillName: spec.mustReadSkill, status: 'completed' });
  }
  return base;
}

function hasInvalidSpecFailure(result) {
  return Array.isArray(result?.failures) && result.failures.some((message) => /^(?:assertionSpec|unsupported assertion rule|invalid )/.test(message));
}

/**
 * Red→Green TDD regression assertion verifier.
 *
 * A regression assertion is only valid when:
 *   1. Red light: it FAILS against the original badcase snapshot (proving it catches the bug).
 *   2. Green light: it PASSES against the corrected/candidate output (proving it accepts the fix).
 */
export function verifyCaseRedGreen(
  caseRecord,
  {
    failedOutput,
    failedTools = [],
    failedStatus = 'completed',
    correctedOutput,
    correctedTools = null,
    correctedStatus = 'completed',
    attachments = null,
    prompt = null,
  } = {},
) {
  const spec = caseRecord?.assertionSpec;
  if (caseRecord?.targetDataset === 'calibration' || (spec?.layer && spec.layer !== 'L1')) {
    return {
      passed: false,
      redLightCaughtFailure: false,
      greenLightPassedFix: false,
      reasonCode: 'NON_L1_CASE_UNSUPPORTED',
      red: { pass: false, failures: ['TDD verification only supports L1 regression assertion specs'], checks: [] },
      green: { pass: false, failures: ['TDD verification only supports L1 regression assertion specs'], checks: [] },
    };
  }

  if (spec?.checks !== undefined) {
    const checkErrors = validateDocChecks(spec.checks);
    if (checkErrors.length) {
      const failures = checkErrors.map((err) => `invalid checks: ${err}`);
      return {
        passed: false,
        redLightCaughtFailure: false,
        greenLightPassedFix: false,
        reasonCode: 'INVALID_ASSERTION_SPEC',
        red: { pass: false, failures, checks: [] },
        green: { pass: false, failures, checks: [] },
      };
    }
  }

  const effectiveFailedOutput = failedOutput !== undefined ? failedOutput : (caseRecord?.candidateOutput ?? '');
  const effectiveCorrectedOutput = correctedOutput !== undefined ? correctedOutput : (caseRecord?.correctedOutput ?? '');
  const effectiveAttachments = attachments ?? caseRecord?.input?.attachments ?? [];
  const effectivePrompt = prompt ?? caseRecord?.input?.text ?? '';

  const redEval = evaluateL1Assertions(
    spec,
    normalizeEvidence({
      output: effectiveFailedOutput,
      tools: failedTools,
      status: failedStatus,
      attachments: effectiveAttachments,
      prompt: effectivePrompt,
      filename: 'outputs/badcase.md',
    }),
  );

  const effectiveCorrectedTools = resolveCorrectedTools(spec, failedTools, correctedTools);
  const greenEval = evaluateL1Assertions(
    spec,
    normalizeEvidence({
      output: effectiveCorrectedOutput,
      tools: effectiveCorrectedTools,
      status: correctedStatus,
      attachments: effectiveAttachments,
      prompt: effectivePrompt,
      filename: 'outputs/corrected.md',
    }),
  );

  const red = { pass: redEval.pass, failures: redEval.failures, checks: redEval.checks || [] };
  const green = { pass: greenEval.pass, failures: greenEval.failures, checks: greenEval.checks || [] };

  if (hasInvalidSpecFailure(redEval) || hasInvalidSpecFailure(greenEval)) {
    return {
      passed: false,
      redLightCaughtFailure: false,
      greenLightPassedFix: false,
      reasonCode: 'INVALID_ASSERTION_SPEC',
      red,
      green,
    };
  }

  const redLightCaughtFailure = !redEval.pass;
  const greenLightPassedFix = greenEval.pass;

  if (!redLightCaughtFailure) {
    return {
      passed: false,
      redLightCaughtFailure: false,
      greenLightPassedFix,
      reasonCode: 'ASSERTION_TOO_WEAK_PASSED_ON_BADCASE',
      red,
      green,
    };
  }

  if (!greenLightPassedFix) {
    return {
      passed: false,
      redLightCaughtFailure: true,
      greenLightPassedFix: false,
      reasonCode: 'ASSERTION_REJECTED_CORRECTED_OUTPUT',
      red,
      green,
    };
  }

  return {
    passed: true,
    redLightCaughtFailure: true,
    greenLightPassedFix: true,
    reasonCode: null,
    red,
    green,
  };
}
