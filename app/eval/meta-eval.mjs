import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateL1Assertions } from './l1-assertions.mjs';

import { META_EVAL_BASELINES, META_EVAL_MUTATIONS } from './fixtures/doc-check-suite.mjs';
export { META_EVAL_BASELINES, META_EVAL_MUTATIONS };

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function buildEvidence(document, { attachments, l1Assertions }) {
  return {
    job: { status: 'completed', elapsedMs: 12 },
    artifacts: [{ path: 'outputs/artifact.md', content: document, sha256: sha256(document) }],
    allTools: l1Assertions.mustReadSkill
      ? [{ name: 'skill_read', skillName: l1Assertions.mustReadSkill, status: 'completed' }] : [],
    replyText: document,
    attachments,
    prompt: 'meta-eval fixture',
  };
}

export async function runMetaEvaluation({ reportFile = 'artifacts/eval-meta.json',
  baselines = META_EVAL_BASELINES, mutations = META_EVAL_MUTATIONS } = {}) {
  const baselineMap = new Map(baselines.map((item) => [item.id, item]));

  const baselineResults = baselines.map((baseline) => {
    const gate = evaluateL1Assertions(baseline.l1Assertions, buildEvidence(baseline.document, baseline));
    return {
      id: baseline.id,
      description: baseline.description,
      pass: gate.pass,
      failures: gate.failures,
      checks: gate.checks,
    };
  });

  const mutationResults = mutations.map((mutation) => {
    const baseline = baselineMap.get(mutation.baselineId);
    if (!baseline) throw new Error(`FAIL_CLOSED: unknown baseline ${mutation.baselineId}`);
    const mutatedDoc = mutation.mutate(baseline.document);
    const gate = evaluateL1Assertions(baseline.l1Assertions, buildEvidence(mutatedDoc, baseline));
    const expectedCheckFailed = gate.checks.some(
      (check) => check.id === mutation.expectedCheckId && check.type === mutation.expectedCheckType && check.pass === false,
    );
    const caught = gate.pass === false && expectedCheckFailed;
    return {
      id: mutation.id,
      baselineId: mutation.baselineId,
      category: mutation.category,
      expectedCheckId: mutation.expectedCheckId,
      expectedCheckType: mutation.expectedCheckType,
      caught,
      matchedExpectedCheck: expectedCheckFailed,
      failures: gate.failures,
      checks: gate.checks,
    };
  });

  const baselinePassed = baselineResults.filter((r) => r.pass).length;
  const baselineFailed = baselineResults.length - baselinePassed;
  const mutationCaught = mutationResults.filter((r) => r.caught).length;
  const mutationEscaped = mutationResults.length - mutationCaught;

  const summary = {
    source: 'handwritten-protocol-fixture',
    gate: 'L1 doc-checks mutation meta-evaluation',
    modelApiCalls: 0,
    estimatedModelCostCny: 0,
    baselines: {
      total: baselineResults.length,
      passed: baselinePassed,
      failed: baselineFailed,
      passRate: baselineResults.length ? baselinePassed / baselineResults.length : 0,
      results: baselineResults,
    },
    mutations: {
      total: mutationResults.length,
      caught: mutationCaught,
      escaped: mutationEscaped,
      catchRate: mutationResults.length ? mutationCaught / mutationResults.length : 0,
      results: mutationResults,
    },
    pass: baselineResults.length > 0 && mutationResults.length > 0 && baselineFailed === 0 && mutationEscaped === 0,
  };

  if (reportFile) {
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(reportFile, JSON.stringify(summary, null, 2) + '\n');
  }
  return summary;
}
