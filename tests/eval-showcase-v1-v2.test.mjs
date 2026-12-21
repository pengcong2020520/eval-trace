import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { verifyCaseRedGreen } from '../app/eval/tdd-verify.mjs';
import { CONTEXT_BLOAT_BYTE_THRESHOLD, hasContextBloat } from '../app/server/triage.mjs';
import { parseJsonOrJsonlText } from '../app/scripts/eval-calibrate.mjs';
import { paretoFrontier } from '../app/eval/metrics.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHOWCASE_DATASET = path.join(REPO_ROOT, 'app/eval/datasets/showcase-v1-to-v2.jsonl');

function sumVariantTokens(summary) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const row of summary.cases) {
    for (const trial of row.trials) {
      inputTokens += trial.usage?.inputTokens ?? 0;
      outputTokens += trial.usage?.outputTokens ?? 0;
    }
  }
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

async function api(app, route, { token = null, method = 'GET', body = undefined, raw = undefined, headers = {} } = {}) {
  const response = await fetch(app.baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(raw !== undefined ? { 'content-type': 'text/plain' } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

async function waitForStatus(app, token, threadId, taskId, wanted) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const res = await api(app, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
    assert.equal(res.status, 200);
    const job = res.data.queue.jobs.find((item) => item.id === taskId);
    if (job?.status === wanted) return { job, state: res.data };
    if (job?.status === 'failed' && wanted !== 'failed') {
      assert.fail(`Task ${taskId} failed unexpectedly: ${JSON.stringify(job.error)}`);
    }
    await delay(10);
  }
  assert.fail(`Timed out waiting for ${taskId} -> ${wanted}`);
}

async function runCaseOnApp(app, adminToken, scenario, { variant, taskId }) {
  const trialAcc = await api(app, '/admin/eval-trials', { token: adminToken, method: 'POST', body: {} });
  assert.equal(trialAcc.status, 201);
  const loginRes = await api(app, '/auth/login', {
    method: 'POST',
    body: { username: trialAcc.data.username, password: trialAcc.data.password },
  });
  assert.equal(loginRes.status, 200);
  const token = loginRes.data.token;

  const sessionRes = await api(app, '/sessions', { token, method: 'POST', body: { name: `${scenario.id}-${variant}` } });
  assert.equal(sessionRes.status, 201);
  const threadId = sessionRes.data.id;

  const attachments = Array.isArray(scenario.attachments) ? scenario.attachments : [];
  for (const attachment of attachments) {
    const upload = await api(app, `/workspace/files?path=${encodeURIComponent(attachment.path)}`, {
      token,
      method: 'PUT',
      raw: attachment.content,
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.data.sha256, attachment.sha256);
  }

  const submitted = await api(app, '/messages', {
    token,
    method: 'POST',
    headers: { 'x-eval-agent-variant': variant },
    body: {
      threadId,
      clientMessageId: taskId,
      text: scenario.prompt,
      attachments: attachments.map((item) => ({ path: item.path, sha256: item.sha256 })),
    },
  });
  assert.equal(submitted.status, 202);

  await waitForStatus(app, token, threadId, taskId, 'waiting');

  const revisions = Array.isArray(scenario.revisions) ? scenario.revisions : [];
  for (let round = 0; round < revisions.length; round++) {
    const revRes = await api(app, '/tasks/revise', {
      token,
      method: 'POST',
      headers: { 'x-eval-agent-variant': variant },
      body: { threadId, taskId, text: revisions[round] },
    });
    assert.equal(revRes.status, 202);
    const expectedReviseCount = round + 1;
    const deadline = Date.now() + 10000;
    let reached = false;
    while (Date.now() < deadline) {
      const polled = await api(app, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
      const job = polled.data.queue.jobs.find((item) => item.id === taskId);
      if (job?.status === 'waiting' && job.reviseCount === expectedReviseCount) {
        reached = true;
        break;
      }
      await delay(10);
    }
    assert.equal(reached, true, `Did not reach waiting after revise round ${expectedReviseCount}`);
  }

  const confirmed = await api(app, '/tasks/confirm', {
    token,
    method: 'POST',
    headers: { 'x-eval-agent-variant': variant },
    body: { threadId, taskId },
  });
  assert.equal(confirmed.status, 202);
  const { job, state } = await waitForStatus(app, token, threadId, taskId, 'completed');
  const turns = state.session.turns.filter((turn) => turn.taskId === taskId);
  return { threadId, token, username: trialAcc.data.username, job, turns };
}

test('a slower candidate trades latency for accuracy, while an equally fast or faster improvement dominates',()=>{
  const baseline={id:'before',accuracy:0.25,coverage:0.25,p95LatencyMs:100,costPerValid:0,currency:'CNY',source:'fixture',sampleCount:12};
  for (const [ms,expected] of [[99,['after']],[100,['after']],[101,['before','after']]]) {
    const candidate={...baseline,id:'after',accuracy:1,coverage:1,p95LatencyMs:ms};
    assert.deepEqual(paretoFrontier([baseline,candidate]).filter(r=>r.isFrontier).map(r=>r.id),expected);
  }
});

test('eval-compare CLI on showcase-v1-to-v2.jsonl proves v1.0.0 F1/F2/F3/F4 failures, v2.0.0 100% pass and observed Pareto tradeoffs', async (t) => {
  const catalogue = loadVersionedCatalogue();
  assert.equal(catalogue.stable, 'doc-architect@1.0.0');
  assert.equal(catalogue.candidate, 'doc-architect@2.0.0');
  assert.notEqual(catalogue.hashFor('doc-architect@1.0.0'), catalogue.hashFor('doc-architect@2.0.0'));
  assert.deepEqual(catalogue.variants['doc-architect@2.0.0'].requiredSkills, ['spec-writer']);
  assert.equal(catalogue.variants['doc-architect@2.0.0'].workflow.steps[0].confirm, true);
  assert.match(catalogue.variants['doc-architect@2.0.0'].instructions, /TBD \(Pending Owner Confirmation\)/);
  assert.match(catalogue.variants['doc-architect@2.0.0'].instructions, /Scope & Non-Goals/);
  assert.match(catalogue.variants['doc-architect@2.0.0'].instructions, /Verification Gate/);
  assert.match(catalogue.variants['doc-architect@2.0.0'].instructions, /Rollback Plan/);

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eval-showcase-compare-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const outJson = path.join(tmpDir, 'showcase-compare.json');
  const outMd = path.join(tmpDir, 'showcase-compare.md');

  const run = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--baseline',
      'doc-architect@1.0.0',
      '--candidate',
      'doc-architect@2.0.0',
      '--dataset',
      SHOWCASE_DATASET,
      '--repeat',
      '3',
      '--out-json',
      outJson,
      '--out-md',
      outMd,
      '--provider',
      'replay',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);

  const report = JSON.parse(await readFile(outJson, 'utf8'));
  const markdown = await readFile(outMd, 'utf8');

  assert.equal(report.provenance, 'replay-fixture');
  assert.equal(report.provider, 'replay');
  assert.equal(report.repeat, 3);
  assert.equal(report.datasetCount, 4);

  // Baseline doc-architect@1.0.0: passes only Case 1 -> l1PassRate = 0.25, pass^3 = 0.25, reviseRetentionRate = 0
  assert.equal(report.baseline.variant, 'doc-architect@1.0.0');
  assert.equal(report.baseline.sampleCount, 12);
  assert.equal(report.baseline.passed, 3);
  assert.equal(report.baseline.failed, 9);
  assert.equal(report.baseline.l1PassRate, 0.25);
  assert.equal(report.baseline.passAllK, 0.25);
  assert.equal(report.baseline.passAtK, 0.25);
  assert.equal(report.baseline.reviseMetrics.stateLossTrials, 3);
  assert.equal(report.baseline.reviseMetrics.reviseRetentionRate, 0);
  assert.equal(report.baseline.totalCost, 0);

  // Verify specific failure modes caught on doc-architect@1.0.0
  const bCase1 = report.baseline.cases[0];
  const bCase2 = report.baseline.cases[1];
  const bCase3 = report.baseline.cases[2];
  const bCase4 = report.baseline.cases[3];
  assert.equal(bCase1.successes, 3);
  assert.equal(bCase2.successes, 0);
  assert.ok(bCase2.trials[0].failures.some((msg) => msg.includes('99.999%') || msg.includes('$50,000')));
  assert.equal(bCase3.successes, 0);
  assert.ok(bCase3.trials[0].failures.some((msg) => msg.includes('Rollback Plan')));
  assert.ok(bCase3.trials[0].failures.some((msg) => msg.includes('internal-wiki.example.invalid')));
  assert.equal(bCase4.successes, 0);
  assert.equal(bCase4.stateRetentionPassed, false);
  assert.equal(bCase4.trials[0].failureCode, 'F4_CROSS_TURN_STATE_LOSS');
  assert.ok(bCase4.trials[0].droppedAcrossRevisions.includes('ZERO_RAW_KEY_PERSISTENCE'));

  // Candidate doc-architect@2.0.0: passes all 4 cases across all 3 repeats
  assert.equal(report.candidate.variant, 'doc-architect@2.0.0');
  assert.equal(report.candidate.sampleCount, 12);
  assert.equal(report.candidate.passed, 12);
  assert.equal(report.candidate.failed, 0);
  assert.equal(report.candidate.l1PassRate, 1);
  assert.equal(report.candidate.passAllK, 1);
  assert.equal(report.candidate.passAtK, 1);
  assert.equal(report.candidate.reviseMetrics.stateLossTrials, 0);
  assert.equal(report.candidate.reviseMetrics.reviseRetentionRate, 1);
  assert.equal(report.candidate.totalCost, 0);

  // Token usage: v1.0.0 consumes significantly more tokens (driven by >16KB bloat span) than v2.0.0
  const baselineTokens = sumVariantTokens(report.baseline);
  const candidateTokens = sumVariantTokens(report.candidate);
  assert.ok(
    baselineTokens.totalTokens > candidateTokens.totalTokens,
    `Expected v1.0.0 tokens (${baselineTokens.totalTokens}) > v2.0.0 tokens (${candidateTokens.totalTokens})`,
  );

  // Replay content is deterministic, while scheduling and disk time vary across hosts.
  assert.equal(report.pareto.available, true);
  assert.deepEqual(report.pareto.dimensions, ['accuracy', 'coverage', 'p95LatencyMs', 'costPerValid']);
  const paretoV1 = report.pareto.candidates.find((row) => row.variant === 'doc-architect@1.0.0');
  const paretoV2 = report.pareto.candidates.find((row) => row.variant === 'doc-architect@2.0.0');
  assert.equal(paretoV2.isFrontier, true);
  assert.equal(paretoV2.dominatedBy, null);
  for (const [entry,arm] of [[paretoV1,report.baseline],[paretoV2,report.candidate]]) {
    const timings=arm.cases.flatMap(item=>item.trials.map(t=>t.elapsedMs)).sort((a,b)=>a-b);
    assert.equal(entry.p95LatencyMs,timings[Math.ceil(0.95*timings.length)-1]);
    assert.equal(entry.accuracy,arm.l1PassRate);
    assert.equal(entry.coverage,arm.passAllK);
    assert.equal(entry.costPerValid,0);
  }
  const dominates=paretoV2.p95LatencyMs<=paretoV1.p95LatencyMs;
  assert.deepEqual(report.pareto.frontierIds,dominates?[paretoV2.id]:[paretoV1.id,paretoV2.id]);
  assert.equal(paretoV1.isFrontier,!dominates);
  assert.equal(paretoV1.dominatedBy,dominates?paretoV2.id:null);

  assert.match(markdown, /replay-fixture/);
  assert.match(markdown, /doc-architect@1\.0\.0/);
  assert.match(markdown, /doc-architect@2\.0\.0/);
  assert.equal(markdown.includes('Dominated by `doc-architect@2.0.0`'),dominates);
});

test('verifyCaseRedGreen confirms verified_red_green (1.0.0 RED -> 2.0.0 GREEN) across Cases 2, 3, and 4', async (t) => {
  const dataset = parseJsonOrJsonlText(await readFile(SHOWCASE_DATASET, 'utf8'), 'showcase-v1-to-v2');
  const failureCases = dataset.slice(1); // Cases 2, 3, and 4
  assert.equal(failureCases.length, 3);

  const catalogue = loadVersionedCatalogue();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-showcase-tdd-'));
  const provider = createReplayProvider({ catalogue });
  const app = createApplication({ dataDir, provider, evaluationJobs: null });
  await app.listen(0);
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const admin = (await api(app, '/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } })).data;

  for (let i = 0; i < failureCases.length; i++) {
    const scenario = failureCases[i];
    const baselineRun = await runCaseOnApp(app, admin.token, scenario, {
      variant: 'doc-architect@1.0.0',
      taskId: `tdd-base-${i + 2}`,
    });
    const fixedRun = await runCaseOnApp(app, admin.token, scenario, {
      variant: 'doc-architect@2.0.0',
      taskId: `tdd-fix-${i + 2}`,
    });

    const baselineTools = baselineRun.turns.flatMap((turn) => turn.tools || []);
    const fixedTools = fixedRun.turns.flatMap((turn) => turn.tools || []);

    // Pure verifyCaseRedGreen assertion check (baselineVariant: doc-architect@1.0.0 -> fixedVariant: doc-architect@2.0.0)
    const verification = verifyCaseRedGreen(
      {
        id: scenario.id,
        baselineVariant: 'doc-architect@1.0.0',
        fixedVariant: 'doc-architect@2.0.0',
        input: { text: scenario.prompt, attachments: scenario.attachments || [] },
        assertionSpec: scenario.l1Assertions,
      },
      {
        failedOutput: baselineRun.job.reply,
        failedTools: baselineTools,
        failedStatus: baselineRun.job.status,
        correctedOutput: fixedRun.job.reply,
        correctedTools: fixedTools,
        correctedStatus: fixedRun.job.status,
        attachments: scenario.attachments || [],
        prompt: scenario.prompt,
      },
    );

    assert.equal(verification.passed, true, `${scenario.id} failed Red-Green TDD: ${JSON.stringify(verification)}`);
    assert.equal(verification.redLightCaughtFailure, true, `${scenario.id} did not catch v1.0.0 badcase`);
    assert.equal(verification.greenLightPassedFix, true, `${scenario.id} rejected v2.0.0 fix`);
    assert.equal(verification.reasonCode, null);
    assert.equal(verification.red.pass, false);
    assert.equal(verification.green.pass, true);

    // End-to-end HTTP persistence check: feedback -> annotation -> POST /admin/cases/verify-tdd -> verified_red_green
    const fb = await api(app, '/tasks/feedback', {
      token: baselineRun.token,
      method: 'POST',
      body: { threadId: baselineRun.threadId, taskId: `tdd-base-${i + 2}`, rating: 'down', text: `Showcase badcase ${scenario.id}` },
    });
    assert.equal(fb.status, 200);

    const queue = (await api(app, '/admin/queue', { token: admin.token })).data.items;
    const queueItem = queue.find((item) => item.taskId === `tdd-base-${i + 2}` && item.stepIndex === baselineRun.job.stepIndex);
    assert.ok(queueItem, `Expected queue item for ${scenario.id}`);

    const { minOutputFiles: _minOutputFiles, ...annotationAssertionSpec } = scenario.l1Assertions;
    const saved = await api(app, '/admin/annotations', {
      token: admin.token,
      method: 'POST',
      body: {
        queueId: queueItem.id,
        verdict: 0,
        mode: 'convergent',
        primaryFailure: i === 0 ? 'F3' : i === 1 ? 'F1' : 'F4',
        openNote: `Showcase regression for ${scenario.id}`,
        correctedOutput: fixedRun.job.reply,
        assertionSpec: annotationAssertionSpec,
      },
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));

    const tddHttp = await api(app, '/admin/cases/verify-tdd', {
      token: admin.token,
      method: 'POST',
      body: { caseId: saved.data.case.id },
    });
    assert.equal(tddHttp.status, 200);
    assert.equal(tddHttp.data.passed, true);
    assert.equal(tddHttp.data.tddStatus, 'verified_red_green');
  }
});

test('Case 3 trace telemetry shows doc-architect@1.0.0 emits >16KB bloated tool span while doc-architect@2.0.0 stays lean (<4KB)', async (t) => {
  const dataset = parseJsonOrJsonlText(await readFile(SHOWCASE_DATASET, 'utf8'), 'showcase-v1-to-v2');
  const case3 = dataset.find((row) => row.id === 'showcase-03-f1-f2-structure-url-bloat');
  assert.ok(case3);

  const catalogue = loadVersionedCatalogue();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-showcase-telemetry-'));
  const provider = createReplayProvider({ catalogue });
  const app = createApplication({ dataDir, provider, evaluationJobs: null });
  await app.listen(0);
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const admin = (await api(app, '/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } })).data;

  const v1Run = await runCaseOnApp(app, admin.token, case3, { variant: 'doc-architect@1.0.0', taskId: 'trace-c3-v1' });
  const v2Run = await runCaseOnApp(app, admin.token, case3, { variant: 'doc-architect@2.0.0', taskId: 'trace-c3-v2' });

  const v1FinalTurn = v1Run.turns.at(-1);
  const v2FinalTurn = v2Run.turns.at(-1);

  const v1ToolSpans = (v1FinalTurn.observation?.snapshot?.spans || []).filter(
    (span) => span.attributes?.['langfuse.observation.type'] === 'tool',
  );
  const v2ToolSpans = (v2FinalTurn.observation?.snapshot?.spans || []).filter(
    (span) => span.attributes?.['langfuse.observation.type'] === 'tool',
  );
  assert.ok(v1ToolSpans.length >= 2, 'Expected tool spans in v1.0.0 trace snapshot');
  assert.ok(v2ToolSpans.length >= 2, 'Expected tool spans in v2.0.0 trace snapshot');

  const v1MaxSpanBytes = Math.max(...v1ToolSpans.map((span) => Number(span.attributes?.['tool.payload_bytes'] || 0)));
  const v2MaxSpanBytes = Math.max(...v2ToolSpans.map((span) => Number(span.attributes?.['tool.payload_bytes'] || 0)));

  assert.ok(
    v1MaxSpanBytes > CONTEXT_BLOAT_BYTE_THRESHOLD,
    `Expected doc-architect@1.0.0 tool span > 16KB (${CONTEXT_BLOAT_BYTE_THRESHOLD}B), got ${v1MaxSpanBytes}B`,
  );
  assert.ok(
    v2MaxSpanBytes > 0 && v2MaxSpanBytes < 4096,
    `Expected doc-architect@2.0.0 tool span < 4KB (4096B), got ${v2MaxSpanBytes}B`,
  );

  // Confirm raw tool payloads and Tier 2 triage context_bloat detection align with trace spans
  assert.equal(hasContextBloat(v1FinalTurn), true);
  assert.equal(hasContextBloat(v2FinalTurn), false);

  const queueItems = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  const v1Queued = queueItems.filter((item) => item.taskId === 'trace-c3-v1');
  const v2Queued = queueItems.filter((item) => item.taskId === 'trace-c3-v2');
  assert.ok(v1Queued.some((item) => item.reasons.includes('context_bloat')), 'Expected v1.0.0 Case 3 to trigger context_bloat triage signal');
  assert.equal(v2Queued.length, 0, 'Expected lean v2.0.0 Case 3 not to trigger anomaly triage');

  // Token efficiency check on Case 3
  assert.ok(
    v1FinalTurn.usage.inputTokens > v2FinalTurn.usage.inputTokens * 2,
    `Expected v1.0.0 inputTokens (${v1FinalTurn.usage.inputTokens}) >> v2.0.0 inputTokens (${v2FinalTurn.usage.inputTokens})`,
  );
});
