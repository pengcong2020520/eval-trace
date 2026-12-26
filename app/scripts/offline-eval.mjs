import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { demo } from '../eval/demo-accounts.mjs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { saveReport } from '../core/cli-store.mjs';
import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { validateSliceMetadata } from '../eval/dataset.mjs';
import { executeTrial } from '../eval/runner.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { resolveFixtureReferences, loadWalkthrough } from '../eval/walkthrough.mjs';

const DEFAULT_SUITE_FILE = new URL('../eval/golden-dataset/core-l1.json', import.meta.url);

export { evaluateL1Assertions } from '../eval/l1-assertions.mjs';

function validateInlineAttachments(attachments, scenarioId) {
  if (!Array.isArray(attachments) || attachments.length > 4) {
    throw new Error(`FAIL_CLOSED: invalid attachments for ${scenarioId}`);
  }
  for (const item of attachments) {
    if (
      typeof item?.path !== 'string' ||
      !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/i.test(item.path) ||
      typeof item.content !== 'string' ||
      !item.content.trim() ||
      item.content.includes('\0') ||
      item.sha256 !== createHash('sha256').update(item.content).digest('hex')
    ) {
      throw new Error(`FAIL_CLOSED: invalid attachments for ${scenarioId}`);
    }
  }
}

export function validateSuite(suite) {
  if (!Array.isArray(suite) || !suite.length) {
    throw new Error('FAIL_CLOSED: evaluation suite is empty');
  }
  const ids = new Set();
  for (const scenario of suite) {
    if (
      typeof scenario?.id !== 'string' ||
      !scenario.id.trim() ||
      ids.has(scenario.id) ||
      typeof scenario.prompt !== 'string' ||
      !scenario.prompt.trim() ||
      (scenario.revision !== undefined && typeof scenario.revision !== 'string') ||
      (scenario.referenceFixture !== undefined && scenario.referenceFixture !== 'demo') ||
      (scenario.referenceFixture !== undefined && scenario.attachments !== undefined)
    ) {
      throw new Error('FAIL_CLOSED: invalid or duplicate scenario');
    }
    if (scenario.attachments !== undefined) {
      validateInlineAttachments(scenario.attachments, scenario.id);
    }
    try {
      validateSliceMetadata(scenario);
    } catch (error) {
      throw new Error(`FAIL_CLOSED: invalid slice metadata for ${scenario.id}: ${error.message}`);
    }
    const validation = evaluateL1Assertions(scenario.l1Assertions, {
      job: { status: 'completed' },
      artifacts: [],
      allTools: [],
      replyText: '',
    });
    if (validation.failures.some((message) => /invalid|unsupported|assertionSpec/.test(message))) {
      throw new Error(`FAIL_CLOSED: invalid assertions for ${scenario.id}`);
    }
    ids.add(scenario.id);
  }
  return suite;
}

export async function runOfflineEvaluation({
  saveDb = null,
  suiteFile = null,
  reportFile = 'artifacts/offline-eval.json',
  injectContractRegression = false,
  agentDir = null,
} = {}) {
  const catalogue = agentDir ? loadVersionedCatalogue({ root:path.resolve(agentDir) }) : null;
  const suite = catalogue && !suiteFile ? catalogue.l1Cases :
    JSON.parse(await readFile(suiteFile || DEFAULT_SUITE_FILE, 'utf8'));
  const scenarios = validateSuite(suite?.target === 'regression' ? suite.cases : suite)
    .map(row => resolveFixtureReferences(row, !catalogue || catalogue.exampleOnly));
  const { createApplication } = await import('../server/application.mjs');
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-offline-'));
  const results = [];
  const observations = [];

  try {
    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[index];
      const sliceMeta = {
        ...(scenario.tier ? { tier: scenario.tier } : {}),
        ...(scenario.tags ? { tags: scenario.tags } : {}),
        ...(scenario.caseType ? { caseType: scenario.caseType } : {}),
      };
      const original = createReplayProvider(catalogue ? { catalogue } : {});
      const provider = injectContractRegression
        ? {
            ...original,
            async generate(input) {
              const generated = await original.generate(input);
              const mutation = catalogue || suiteFile
                ? {from:scenario.l1Assertions.mustInclude?.[0],to:''} : loadWalkthrough().fixture.mutation;
              if (!mutation.from) throw new Error('MUTATION_TARGET_UNAVAILABLE');
              return { ...generated, text: generated.text.replaceAll(mutation.from, mutation.to) };
            },
          }
        : original;

      let app;
      try {
        app = createApplication({ dataDir: path.join(rootDir, `case-${index}`), provider, evaluationJobs: null });
        await app.listen();

        const attachments = scenario.attachments ?? [];
        const trial = await executeTrial({
          baseUrl: app.baseUrl,
          scenario: {
            id: scenario.id,
            prompt: scenario.prompt,
            revision: scenario.revision || '',
            attachments,
            l1Assertions: scenario.l1Assertions,
          },
          username: demo.developer,
          password: demo.password,
          mode: 'fixture',
          timeoutMs: 15000,
          requestTimeoutMs: 5000,
          clientMessageIdPrefix: `offline-${scenario.id}`,
          failOnTaskError: false,
          requireBilling: false,
        });

        if (saveDb) observations.push({ ...trial, id:scenario.id, prompt:scenario.prompt, assertions:scenario.l1Assertions });
        results.push({
          id: scenario.id,
          ...sliceMeta,
          pass: trial.pass,
          failures: trial.failures,
          checks: trial.checks || [],
          status: trial.status,
          artifactCount: (trial.artifactHashes || []).length,
        });
      } catch (error) {
        if (saveDb) observations.push({ id:scenario.id, prompt:scenario.prompt, status:'failed',pass:false, failureCode:error.code ?? 'TRIAL_FAILED' });
        results.push({
          id: scenario.id,
          ...sliceMeta,
          pass: false,
          failures: [error.message],
          checks: [],
        });
      } finally {
        if (app) await app.close();
        else await original.close();
      }
    }
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }

  const summary = {
    source: 'handwritten-protocol-fixture',
    gate: 'L1 workflow contract',
    sampleCount: results.length,
    passed: results.filter((row) => row.pass).length,
    failed: results.filter((row) => !row.pass).length,
    modelApiCalls: 0,
    estimatedModelCostCny: 0,
    injectContractRegression,
    results,
  };

  if (saveDb) summary.savedRun = saveReport(saveDb,{name:'Offline L1',provider:'replay',cases:observations});
  if (reportFile) {
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(reportFile, JSON.stringify(summary, null, 2) + '\n');
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({
      options: {
        'suite-file': { type: 'string' },
        report: { type: 'string', default: 'artifacts/offline-eval.json' },
        'inject-contract-regression': { type: 'boolean', default: false },
        'agent-dir': { type: 'string' },
        'save-db': { type: 'string' },
      },
    });
    const summary = await runOfflineEvaluation({
      saveDb: values['save-db'],
      suiteFile: values['suite-file'],
      reportFile: values.report,
      injectContractRegression: values['inject-contract-regression'],
      agentDir: values['agent-dir'] || process.env.APP_AGENT_DIR || null,
    });
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failed || !summary.sampleCount) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
