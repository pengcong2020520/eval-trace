import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../app/server/application.mjs';
import {
  isKnownL1Error,
  triagePolicy,
  positiveSampleDecision,
  detectImplicitSignals,
  rankUnlabelledQueue,
  checkTheoreticalSaturation,
} from '../app/server/triage.mjs';
import { verifyCaseRedGreen } from '../app/eval/tdd-verify.mjs';

function makeProvider(generateImpl) {
  return {
    requiredSkills: ['spec-writer'],
    async generate(input) {
      if (generateImpl) return generateImpl(input);
      return {
        text: `# ${input.step === 'outline' ? 'Outline' : 'Final'}\n\n500 files; SHA-256 deduplication.\n${input.revision || ''}\n`,
        tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: { inputTokens: 20, outputTokens: 15, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
      };
    },
    async close() {},
  };
}

async function setup(t, provider = makeProvider(), triage = { positiveSampleRate: 0 }) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-triage-tdd-'));
  const app = createApplication({ dataDir, provider, triage });
  await app.listen();
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { app, dataDir };
}

async function api(app, route, { token, method = 'GET', body } = {}) {
  const response = await fetch(app.baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

async function login(app, username = 'alice') {
  const res = await api(app, '/auth/login', { method: 'POST', body: { username, password: 'local-demo' } });
  assert.equal(res.status, 200);
  return res.data;
}

async function createSession(app, token, name = 'Triage test') {
  const res = await api(app, '/sessions', { token, method: 'POST', body: { name } });
  assert.equal(res.status, 201);
  return res.data.id;
}

async function waitForStatus(app, token, threadId, taskId, wanted) {
  const deadline = Date.now() + 5000;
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

async function runCompletedTask(app, token, threadId, taskId, text = 'Draft a spec') {
  assert.equal((await api(app, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text } })).status, 202);
  await waitForStatus(app, token, threadId, taskId, 'waiting');
  assert.equal((await api(app, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId } })).status, 202);
  return waitForStatus(app, token, threadId, taskId, 'completed');
}

test('Tier 1 known deterministic L1 errors increment engineering counters and never enter human triage', async (t) => {
  assert.equal(isKnownL1Error('REPLAY_TAPE_MISSING'), true);
  assert.equal(isKnownL1Error('OUTPUT_FORMAT_INVALID'), true);
  assert.equal(isKnownL1Error('CHECK_FAILED'), true);
  assert.equal(isKnownL1Error('EXTERNAL_AGENT_HTTP_FAILED'), true);
  assert.equal(isKnownL1Error('EXTERNAL_AGENT_COMMAND_FAILED'), true);
  assert.equal(isKnownL1Error('EXTERNAL_AGENT_TIMEOUT'), true);

  const behaviors = [
    { taskId: 'err-tape', throwCode: 'REPLAY_TAPE_MISSING', expectedCode: 'REPLAY_TAPE_MISSING' },
    { taskId: 'err-format', rawText: 'No markdown heading at all', expectedCode: 'OUTPUT_FORMAT_INVALID' },
    { taskId: 'err-check', throwCode: 'CHECK_FAILED', expectedCode: 'CHECK_FAILED' },
    { taskId: 'err-ext-http', throwCode: 'EXTERNAL_AGENT_HTTP_FAILED', expectedCode: 'EXTERNAL_AGENT_HTTP_FAILED' },
    { taskId: 'err-ext-cmd', throwCode: 'EXTERNAL_AGENT_COMMAND_FAILED', expectedCode: 'EXTERNAL_AGENT_COMMAND_FAILED' },
    { taskId: 'err-ext-timeout', throwCode: 'EXTERNAL_AGENT_TIMEOUT', expectedCode: 'EXTERNAL_AGENT_TIMEOUT' },
  ];
  const byTask = new Map(behaviors.map((entry) => [entry.taskId, entry]));

  const provider = makeProvider(async (input) => {
    const spec = byTask.get(input.taskId);
    if (spec?.throwCode) {
      throw Object.assign(new Error(spec.throwCode), { code: spec.throwCode });
    }
    return {
      text: spec?.rawText || '# Valid\n\nContent.\n',
      tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
      usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
    };
  });

  const { app } = await setup(t, provider);
  const alice = await login(app, 'alice');
  const admin = await login(app, 'admin');
  const threadId = await createSession(app, alice.token, 'Tier 1 failures');

  // Auth checks on new admin endpoints
  assert.equal((await api(app, '/admin/triage/summary')).status, 401);
  assert.equal((await api(app, '/admin/triage/summary', { token: alice.token })).status, 403);
  assert.equal((await api(app, '/admin/triage/sample-green', { token: alice.token, method: 'POST', body: {} })).status, 403);
  assert.equal((await api(app, '/admin/cases/verify-tdd', { token: alice.token, method: 'POST', body: { caseId: 'x' } })).status, 403);

  for (const entry of behaviors) {
    assert.equal(
      (await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: entry.taskId, text: 'Trigger deterministic failure' } })).status,
      202,
    );
    const { job } = await waitForStatus(app, alice.token, threadId, entry.taskId, 'failed');
    assert.equal(job.error.code, entry.expectedCode);
  }

  const queue = await api(app, '/admin/queue', { token: admin.token });
  assert.equal(queue.status, 200);
  assert.equal(queue.data.items.length, 0, 'Tier 1 deterministic failures must never auto-enqueue into human triage');

  const summary = await api(app, '/admin/triage/summary', { token: admin.token });
  assert.equal(summary.status, 200);
  assert.equal(summary.data.knownL1Errors.total, behaviors.length);
  for (const entry of behaviors) {
    assert.equal(summary.data.knownL1Errors.byCode[entry.expectedCode], 1);
  }

  const flywheel = await api(app, '/admin/flywheel', { token: admin.token });
  assert.equal(flywheel.status, 200);
  assert.deepEqual(flywheel.data.knownL1Errors, summary.data.knownL1Errors);
});

test('Tier 2 implicit signals auto-enqueue and merge reasons cleanly per cluster without duplicates', async (t) => {
  let attempt = 0;
  const provider = makeProvider(async (input) => {
    attempt += 1;
    if (input.taskId === 'multi-signal-task' && input.reviseCount >= 2) {
      return {
        text: '# Revised Outline\n\nTruncated output.\n',
        finish_reason: 'length',
        tools: [
          { name: 'skill_read', skillName: 'spec-writer', status: 'completed' },
          { name: 'read_file', status: 'completed', output: 'A'.repeat(16385) },
        ],
        usage: { inputTokens: 100, outputTokens: 50, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
      };
    }
    return {
      text: `# ${input.step === 'outline' ? 'Outline' : 'Final'}\n\nShort stable text for edit distance check (${attempt}).\n`,
      tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
      usage: { inputTokens: 20, outputTokens: 15, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
    };
  });

  const { app } = await setup(t, provider);
  const alice = await login(app, 'alice');
  const admin = await login(app, 'admin');
  const threadId = await createSession(app, alice.token, 'Tier 2 implicit signals');

  // 1) Start task -> clean outline (no signal yet)
  await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: 'multi-signal-task', text: 'Draft spec' } });
  await waitForStatus(app, alice.token, threadId, 'multi-signal-task', 'waiting');
  assert.equal((await api(app, '/admin/queue', { token: admin.token })).data.items.length, 0);

  // 2) First revision (revise_count = 1) should NOT enqueue revise_gte_2
  assert.equal((await api(app, '/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId: 'multi-signal-task', text: 'First tweak' } })).status, 202);
  await waitForStatus(app, alice.token, threadId, 'multi-signal-task', 'waiting');
  assert.equal((await api(app, '/admin/queue', { token: admin.token })).data.items.length, 0);

  // 3) Second revision triggers revise_gte_2 AND provider returns length_truncated + context_bloat
  assert.equal((await api(app, '/tasks/revise', { token: alice.token, method: 'POST', body: { threadId, taskId: 'multi-signal-task', text: 'Second tweak' } })).status, 202);
  await waitForStatus(app, alice.token, threadId, 'multi-signal-task', 'waiting');

  // 4) Explicit negative feedback + user cancel on the same waiting step cluster
  assert.equal((await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId, taskId: 'multi-signal-task', rating: 'down', text: 'Still incomplete' } })).status, 200);
  assert.equal((await api(app, '/tasks/cancel', { token: alice.token, method: 'POST', body: { threadId, taskId: 'multi-signal-task' } })).status, 202);
  await waitForStatus(app, alice.token, threadId, 'multi-signal-task', 'cancelled');

  let queue = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, 1, 'All signals on the same cluster must merge into one row');
  assert.equal(queue[0].sourceBucket, 'anomaly_funnel');
  for (const reason of ['revise_gte_2', 'length_truncated', 'context_bloat', 'explicit_negative_feedback', 'user_cancelled']) {
    assert.ok(queue[0].reasons.includes(reason), `Expected merged reasons to include ${reason}, got ${JSON.stringify(queue[0].reasons)}`);
  }
  assert.equal(new Set(queue[0].reasons).size, queue[0].reasons.length, 'Reasons must be deduplicated');

  // 5) Adoption editDistance: low edit distance (< 0.30) does NOT enqueue; high edit distance (>= 0.30) DOES enqueue
  const lowEditThread = await createSession(app, alice.token, 'Low edit distance');
  const { job: lowJob } = await runCompletedTask(app, alice.token, lowEditThread, 'low-edit-task');
  const lowArtifact = lowJob.artifacts[0];
  const lowAdopt = await api(app, '/tasks/adopt', {
    token: alice.token,
    method: 'POST',
    body: { threadId: lowEditThread, taskId: 'low-edit-task', path: lowArtifact.path, sha256: lowArtifact.sha256, editedText: lowJob.reply },
  });
  assert.equal(lowAdopt.status, 200);
  assert.equal(lowAdopt.data.editDistance, 0);
  assert.equal((await api(app, '/admin/queue', { token: admin.token })).data.items.length, 1);

  const highEditThread = await createSession(app, alice.token, 'High edit distance');
  const { job: highJob } = await runCompletedTask(app, alice.token, highEditThread, 'high-edit-task');
  const highArtifact = highJob.artifacts[0];
  const highAdopt = await api(app, '/tasks/adopt', {
    token: alice.token,
    method: 'POST',
    body: {
      threadId: highEditThread,
      taskId: 'high-edit-task',
      path: highArtifact.path,
      sha256: highArtifact.sha256,
      editedText: '# Completely Rewritten Document\n\nEvery single line was replaced by the user.',
    },
  });
  assert.equal(highAdopt.status, 200);
  assert.ok(highAdopt.data.editDistance >= 0.30, `Expected editDistance >= 0.30, got ${highAdopt.data.editDistance}`);

  // Also add explicit_negative_feedback to high-edit-task and confirm merge without duplicate
  await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId: highEditThread, taskId: 'high-edit-task', rating: 'down', text: 'Had to rewrite' } });
  queue = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, 2);
  const highItem = queue.find((item) => item.taskId === 'high-edit-task');
  assert.deepEqual(highItem.reasons, ['high_edit_distance', 'explicit_negative_feedback']);

  // Verify priority sorting places the 5-signal cluster above the 2-signal cluster
  const rankedRes = await api(app, '/admin/queue?sort=priority', { token: admin.token });
  assert.equal(rankedRes.status, 200);
  assert.equal(rankedRes.data.items[0].taskId, 'multi-signal-task');
  assert.equal(rankedRes.data.items[1].taskId, 'high-edit-task');
});

test('rankUnlabelledQueue prioritizes multi-signal, novel, and high-uncertainty items and excludes annotated rows', () => {
  const ranked = rankUnlabelledQueue([
    { id: 'done', status: 'annotated', reasons: ['explicit_negative_feedback', 'revise_gte_2', 'context_bloat'], createdAt: 1 },
    { id: 'common-a', status: 'pending', reasons: ['revise_gte_2'], uncertainty: 0.1, createdAt: 2 },
    { id: 'common-b', status: 'pending', reasons: ['revise_gte_2'], uncertainty: 0.1, createdAt: 3 },
    { id: 'common-uncertain', status: 'pending', reasons: ['revise_gte_2'], uncertainty: 0.95, createdAt: 4 },
    { id: 'novel-single', status: 'pending', reasons: ['length_truncated'], uncertainty: 0.2, createdAt: 5 },
    { id: 'multi-signal', status: 'pending', reasons: ['explicit_negative_feedback', 'context_bloat', 'length_truncated'], uncertainty: 0.5, createdAt: 6 },
  ]);

  assert.equal(ranked.some((item) => item.id === 'done'), false);
  assert.equal(ranked[0].id, 'multi-signal');
  const uncertainIdx = ranked.findIndex((item) => item.id === 'common-uncertain');
  const commonIdx = ranked.findIndex((item) => item.id === 'common-a');
  const novelIdx = ranked.findIndex((item) => item.id === 'novel-single');
  assert.ok(uncertainIdx < commonIdx, 'High-uncertainty item should rank above low-uncertainty peer');
  assert.ok(novelIdx < commonIdx, 'Novel signal should rank above repeated common signal');
  assert.deepEqual(detectImplicitSignals({ finishReason: 'length', tools: [{ payloadBytes: 16385 }] }, { editDistance: 0.30, reviseCount: 2, cancelled: true }), [
    'revise_gte_2',
    'user_cancelled',
    'length_truncated',
    'context_bloat',
    'high_edit_distance',
  ]);
});

test('Tier 3 POST /admin/triage/sample-green deterministically samples clean green completions idempotently', async (t) => {
  const provider = makeProvider(async (input) => {
    if (input.taskId === 'failed-task') {
      throw Object.assign(new Error('deterministic failure'), { code: 'REPLAY_TAPE_MISSING' });
    }
    return {
      text: `# Spec for ${input.taskId}\n\nClean completion.\n`,
      tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
      usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
    };
  });

  const { app } = await setup(t, provider);
  const alice = await login(app, 'alice');
  const admin = await login(app, 'admin');

  // Create 4 clean completed tasks
  for (let i = 1; i <= 4; i++) {
    const threadId = await createSession(app, alice.token, `Clean ${i}`);
    await runCompletedTask(app, alice.token, threadId, `clean-${i}`);
  }
  // Create 1 failed task (must never be sampled)
  const failedThread = await createSession(app, alice.token, 'Failed');
  await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId: failedThread, clientMessageId: 'failed-task', text: 'Fail' } });
  await waitForStatus(app, alice.token, failedThread, 'failed-task', 'failed');

  // Create 1 already-queued task via negative feedback (must never be sampled)
  const flaggedThread = await createSession(app, alice.token, 'Flagged');
  await runCompletedTask(app, alice.token, flaggedThread, 'flagged-task');
  await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId: flaggedThread, taskId: 'flagged-task', rating: 'down', text: 'Bad' } });

  // Validation checks
  assert.equal((await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 0 } })).status, 400);
  assert.equal((await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 21 } })).status, 400);

  // First seeded sample of 2
  const first = await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 2, seed: 42 } });
  assert.equal(first.status, 200);
  assert.equal(first.data.sampledCount, 2);
  assert.equal(first.data.alreadyQueuedCount, 0);
  assert.equal(first.data.eligibleCount, 4);
  assert.equal(first.data.sourceBucket, 'weekly_green_audit');
  for (const item of first.data.sampled) {
    assert.equal(item.sourceBucket, 'weekly_green_audit');
    assert.deepEqual(item.reasons, ['green_baseline_audit']);
    assert.match(item.taskId, /^clean-[1-4]$/);
  }

  // Exact same seed + count is idempotent (0 newly inserted rows, same items returned)
  const repeat = await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 2, seed: 42 } });
  assert.equal(repeat.status, 200);
  assert.equal(repeat.data.sampledCount, 0);
  assert.equal(repeat.data.alreadyQueuedCount, 2);
  assert.deepEqual(
    repeat.data.items.map((item) => item.taskId),
    first.data.items.map((item) => item.taskId),
  );

  // Different seed samples only the remaining 2 unqueued clean tasks
  const secondBatch = await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 5, seed: 99 } });
  assert.equal(secondBatch.status, 200);
  assert.equal(secondBatch.data.sampledCount, 2);
  assert.equal(secondBatch.data.alreadyQueuedCount, 0);

  // Exhausted pool returns 0 new items cleanly
  const exhausted = await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: { count: 5, seed: 100 } });
  assert.equal(exhausted.status, 200);
  assert.equal(exhausted.data.sampledCount, 0);

  // Confirm total queue = 1 anomaly + 4 green audits = 5 (never the failed task)
  const queue = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  assert.equal(queue.length, 5);
  assert.equal(queue.some((item) => item.taskId === 'failed-task'), false);
  const summary = (await api(app, '/admin/triage/summary', { token: admin.token })).data;
  assert.equal(summary.queue.byBucket.weekly_green_audit, 4);
  assert.equal(summary.queue.byBucket.anomaly_funnel, 1);
});

test('checkTheoreticalSaturation enforces minBase and windowSize and resets consecutiveCleanReviews on taxonomy mutation', async (t) => {
  // Pure unit checks
  const clean = (n) => Array.from({ length: n }, () => ({ addedNewCategory: false, modifiedCategoryBoundary: false }));
  const belowBase = checkTheoreticalSaturation(clean(29), { minBase: 30, windowSize: 18 });
  assert.equal(belowBase.saturated, false);
  assert.equal(belowBase.totalConvergentReviews, 29);
  assert.equal(belowBase.consecutiveCleanReviews, 29);

  const exactSat = checkTheoreticalSaturation(clean(30), { minBase: 30, windowSize: 18 });
  assert.equal(exactSat.saturated, true);
  assert.equal(exactSat.totalConvergentReviews, 30);
  assert.equal(exactSat.consecutiveCleanReviews, 30);

  const mutatedAt20 = [
    ...clean(19),
    { addedNewCategory: false, modifiedCategoryBoundary: true },
    ...clean(17),
  ];
  const afterReset = checkTheoreticalSaturation(mutatedAt20, { minBase: 30, windowSize: 18 });
  assert.equal(afterReset.totalConvergentReviews, 37);
  assert.equal(afterReset.consecutiveCleanReviews, 17);
  assert.equal(afterReset.saturated, false);

  const recovered = checkTheoreticalSaturation([...mutatedAt20, { addedNewCategory: false, modifiedCategoryBoundary: false }], { minBase: 30, windowSize: 18 });
  assert.equal(recovered.totalConvergentReviews, 38);
  assert.equal(recovered.consecutiveCleanReviews, 18);
  assert.equal(recovered.saturated, true);

  const addedResets = checkTheoreticalSaturation([
    ...recovered ? [...mutatedAt20, { addedNewCategory: false, modifiedCategoryBoundary: false }] : [],
    { addedNewCategory: true, modifiedCategoryBoundary: false },
  ], { minBase: 30, windowSize: 18 });
  assert.equal(addedResets.consecutiveCleanReviews, 0);
  assert.equal(addedResets.saturated, false);

  // Blind reviews are excluded from convergent saturation count
  const withBlind = checkTheoreticalSaturation([
    { reviewMode: 'blind', addedNewCategory: false, modifiedCategoryBoundary: false },
    ...clean(5),
  ], { minBase: 5, windowSize: 5 });
  assert.equal(withBlind.totalConvergentReviews, 5);
  assert.equal(withBlind.saturated, true);

  // End-to-end persistence in eval-trace.sqlite via POST /admin/annotations
  const { app, dataDir } = await setup(t);
  const alice = await login(app, 'alice');
  const admin = await login(app, 'admin');

  const queueIds = [];
  for (let i = 0; i < 6; i++) {
    const threadId = await createSession(app, alice.token, `Sat ${i}`);
    await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: `sat-${i}`, text: 'Spec' } });
    await waitForStatus(app, alice.token, threadId, `sat-${i}`, 'waiting');
    await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId, taskId: `sat-${i}`, rating: 'down', text: `note ${i}` } });
  }
  const items = (await api(app, '/admin/queue', { token: admin.token })).data.items;
  assert.equal(items.length, 6);
  for (const item of items) queueIds.push(item.id);

  const spec = { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500'] };

  // 1 blind annotation -> should NOT append to saturation_log
  assert.equal(
    (await api(app, '/admin/annotations', {
      token: admin.token,
      method: 'POST',
      body: { queueId: queueIds[0], verdict: 0, mode: 'blind', openNote: 'Blind note', correctedOutput: '# Fix\n\n500 files.', assertionSpec: spec },
    })).status,
    201,
  );

  // 5 convergent annotations: clean, clean, modifiedCategoryBoundary=true, clean, clean
  const convergentFlags = [
    { addedNewCategory: true, modifiedCategoryBoundary: false },
    { addedNewCategory: false, modifiedCategoryBoundary: false },
    { addedNewCategory: false, modifiedCategoryBoundary: true },
    { addedNewCategory: false, modifiedCategoryBoundary: false },
    { addedNewCategory: false, modifiedCategoryBoundary: false },
  ];
  for (let i = 0; i < convergentFlags.length; i++) {
    const res = await api(app, '/admin/annotations', {
      token: admin.token,
      method: 'POST',
      body: {
        queueId: queueIds[i + 1],
        verdict: 0,
        mode: 'convergent',
        primaryFailure: 'F1',
        openNote: `Convergent ${i}`,
        correctedOutput: '# Fix\n\n500 files.',
        assertionSpec: spec,
        ...convergentFlags[i],
      },
    });
    assert.equal(res.status, 201);
  }

  // Non-boolean flags rejected with 400
  const invalidThread = await createSession(app, alice.token, 'Invalid flag');
  await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId: invalidThread, clientMessageId: 'sat-invalid', text: 'Spec' } });
  await waitForStatus(app, alice.token, invalidThread, 'sat-invalid', 'waiting');
  await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId: invalidThread, taskId: 'sat-invalid', rating: 'down' } });
  const latestQueueItem = (await api(app, '/admin/queue', { token: admin.token })).data.items.at(-1);
  assert.equal(
    (await api(app, '/admin/annotations', {
      token: admin.token,
      method: 'POST',
      body: {
        queueId: latestQueueItem.id,
        verdict: 0,
        mode: 'convergent',
        primaryFailure: 'F1',
        openNote: 'Bad flag',
        correctedOutput: '# Fix\n\n500 files.',
        assertionSpec: spec,
        addedNewCategory: 'yes',
      },
    })).status,
    400,
  );

  // Live summary with default thresholds (minBase=30, windowSize=18)
  const summary = (await api(app, '/admin/triage/summary', { token: admin.token })).data;
  assert.equal(summary.saturation.totalConvergentReviews, 5);
  assert.equal(summary.saturation.consecutiveCleanReviews, 2);
  assert.equal(summary.saturation.minBase, 30);
  assert.equal(summary.saturation.windowSize, 18);
  assert.equal(summary.saturation.saturated, false);

  // Custom thresholds showing saturation reached when minBase=5, windowSize=2
  const customSummary = (await api(app, '/admin/triage/summary?minBase=5&windowSize=2', { token: admin.token })).data;
  assert.equal(customSummary.saturation.saturated, true);

  // Flywheel summary also reports live saturation
  const flywheel = (await api(app, '/admin/flywheel', { token: admin.token })).data;
  assert.deepEqual(flywheel.saturation, summary.saturation);

  // Check saturation_log table directly in eval-trace.sqlite
  const db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'));
  try {
    const rows = db.prepare('SELECT review_mode, added_new_category, modified_category_boundary FROM saturation_log ORDER BY created_ms, rowid').all();
    assert.equal(rows.length, 5);
    assert.equal(rows[0].added_new_category, 1);
    assert.equal(rows[2].modified_category_boundary, 1);
  } finally {
    db.close();
  }
});

test('verifyCaseRedGreen and POST /admin/cases/verify-tdd catch weak assertions, reject broken fixes, and mark valid cases verified_red_green', async (t) => {
  // Pure unit checks including docChecks
  const badOutput = '# Draft Spec\n\nThis draft omits the rollback section and batch limit.\n';
  const goodOutput = '# Final Spec\n\n## Limits\n\nMaximum batch size is 500 files.\n\n## Rollback\n\nRevert commit on failure.\n';
  const tools = [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }];

  const weakResult = verifyCaseRedGreen(
    { assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer' } },
    { failedOutput: badOutput, failedTools: tools, correctedOutput: goodOutput },
  );
  assert.equal(weakResult.passed, false);
  assert.equal(weakResult.redLightCaughtFailure, false);
  assert.equal(weakResult.greenLightPassedFix, true);
  assert.equal(weakResult.reasonCode, 'ASSERTION_TOO_WEAK_PASSED_ON_BADCASE');

  const brokenFixResult = verifyCaseRedGreen(
    {
      assertionSpec: {
        layer: 'L1',
        expectedStatus: 'completed',
        mustReadSkill: 'spec-writer',
        mustInclude: ['500 files'],
        checks: [{ type: 'headings', requiredPatterns: ['Rollback'] }],
      },
    },
    { failedOutput: badOutput, failedTools: tools, correctedOutput: '# Broken Fix\n\nStill missing 500 files and rollback.\n' },
  );
  assert.equal(brokenFixResult.passed, false);
  assert.equal(brokenFixResult.redLightCaughtFailure, true);
  assert.equal(brokenFixResult.greenLightPassedFix, false);
  assert.equal(brokenFixResult.reasonCode, 'ASSERTION_REJECTED_CORRECTED_OUTPUT');

  const validResult = verifyCaseRedGreen(
    {
      assertionSpec: {
        layer: 'L1',
        expectedStatus: 'completed',
        mustReadSkill: 'spec-writer',
        mustInclude: ['500 files'],
        checks: [{ type: 'headings', requiredPatterns: ['Limits', 'Rollback'] }],
      },
    },
    { failedOutput: badOutput, failedTools: tools, correctedOutput: goodOutput },
  );
  assert.equal(validResult.passed, true);
  assert.equal(validResult.redLightCaughtFailure, true);
  assert.equal(validResult.greenLightPassedFix, true);
  assert.equal(validResult.reasonCode, null);

  // End-to-end HTTP + SQLite verification
  const provider = makeProvider(async () => ({
    text: badOutput,
    tools,
    usage: { inputTokens: 15, outputTokens: 15, estimatedCost: 0, currency: 'CNY', source: 'test-fixture' },
  }));
  const { app, dataDir } = await setup(t, provider);
  const alice = await login(app, 'alice');
  const admin = await login(app, 'admin');

  const makeFlaggedCase = async (taskId, annotationBody) => {
    const threadId = await createSession(app, alice.token, taskId);
    await api(app, '/messages', { token: alice.token, method: 'POST', body: { threadId, clientMessageId: taskId, text: 'Write spec' } });
    await waitForStatus(app, alice.token, threadId, taskId, 'waiting');
    await api(app, '/tasks/feedback', { token: alice.token, method: 'POST', body: { threadId, taskId, rating: 'down', text: 'Missing limit and rollback' } });
    const queueItem = (await api(app, '/admin/queue', { token: admin.token })).data.items.find((item) => item.taskId === taskId);
    const saved = await api(app, '/admin/annotations', { token: admin.token, method: 'POST', body: { queueId: queueItem.id, ...annotationBody } });
    assert.equal(saved.status, 201);
    return saved.data.case;
  };

  // 1) Overly weak assertion -> ASSERTION_TOO_WEAK_PASSED_ON_BADCASE + failed_tdd
  const weakCase = await makeFlaggedCase('tdd-weak', {
    verdict: 0,
    mode: 'convergent',
    primaryFailure: 'F2',
    openNote: 'Weak assertion only checks skill',
    correctedOutput: goodOutput,
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer' },
  });
  const weakVerify = await api(app, '/admin/cases/verify-tdd', { token: admin.token, method: 'POST', body: { caseId: weakCase.id } });
  assert.equal(weakVerify.status, 200);
  assert.equal(weakVerify.data.passed, false);
  assert.equal(weakVerify.data.redLightCaughtFailure, false);
  assert.equal(weakVerify.data.reasonCode, 'ASSERTION_TOO_WEAK_PASSED_ON_BADCASE');
  assert.equal(weakVerify.data.tddStatus, 'failed_tdd');

  // 2) Broken correctedOutput -> ASSERTION_REJECTED_CORRECTED_OUTPUT + failed_tdd, then candidateOutput passes -> verified_red_green
  const brokenFixCase = await makeFlaggedCase('tdd-broken-fix', {
    verdict: 0,
    mode: 'convergent',
    primaryFailure: 'F2',
    openNote: 'Requires 500 files limit',
    correctedOutput: '# Incomplete fix\n\nForgot to include the limit.\n',
    assertionSpec: { layer: 'L1', expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500 files'] },
  });
  const brokenVerify = await api(app, '/admin/cases/verify-tdd', { token: admin.token, method: 'POST', body: { caseId: brokenFixCase.id } });
  assert.equal(brokenVerify.status, 200);
  assert.equal(brokenVerify.data.passed, false);
  assert.equal(brokenVerify.data.redLightCaughtFailure, true);
  assert.equal(brokenVerify.data.greenLightPassedFix, false);
  assert.equal(brokenVerify.data.reasonCode, 'ASSERTION_REJECTED_CORRECTED_OUTPUT');
  assert.equal(brokenVerify.data.tddStatus, 'failed_tdd');

  const candidateVerify = await api(app, '/admin/cases/verify-tdd', {
    token: admin.token,
    method: 'POST',
    body: { caseId: brokenFixCase.id, candidateOutput: goodOutput },
  });
  assert.equal(candidateVerify.status, 200);
  assert.equal(candidateVerify.data.passed, true);
  assert.equal(candidateVerify.data.redLightCaughtFailure, true);
  assert.equal(candidateVerify.data.greenLightPassedFix, true);
  assert.equal(candidateVerify.data.tddStatus, 'verified_red_green');

  // 3) Valid assertion with docChecks -> verified_red_green
  const validCase = await makeFlaggedCase('tdd-valid', {
    verdict: 0,
    mode: 'convergent',
    primaryFailure: 'F2',
    openNote: 'Requires 500 files limit and Rollback heading',
    correctedOutput: goodOutput,
    assertionSpec: {
      layer: 'L1',
      expectedStatus: 'completed',
      mustReadSkill: 'spec-writer',
      mustInclude: ['500 files'],
      checks: [{ type: 'headings', requiredPatterns: ['Limits', 'Rollback'] }],
    },
  });
  const validVerify = await api(app, '/admin/cases/verify-tdd', { token: admin.token, method: 'POST', body: { caseId: validCase.id } });
  assert.equal(validVerify.status, 200);
  assert.equal(validVerify.data.passed, true);
  assert.equal(validVerify.data.redLightCaughtFailure, true);
  assert.equal(validVerify.data.greenLightPassedFix, true);
  assert.equal(validVerify.data.tddStatus, 'verified_red_green');

  // 4) Calibration (L2) case rejected with 409; missing case -> 404
  const calibrationCase = await makeFlaggedCase('tdd-calibration', {
    verdict: 0,
    mode: 'blind',
    targetDataset: 'calibration',
    openNote: 'Calibration rubric',
    correctedOutput: goodOutput,
    assertionSpec: { layer: 'L2', rubric: { id: 'rubric-1', version: '1', instruction: 'Check rollback clarity.' } },
  });
  assert.equal((await api(app, '/admin/cases/verify-tdd', { token: admin.token, method: 'POST', body: { caseId: calibrationCase.id } })).status, 409);
  assert.equal((await api(app, '/admin/cases/verify-tdd', { token: admin.token, method: 'POST', body: { caseId: 'missing-case' } })).status, 404);

  // Confirm persisted tdd_status column in eval-trace.sqlite and GET /admin/dataset
  const db = new DatabaseSync(path.join(dataDir, 'eval-trace.sqlite'));
  try {
    const statusById = Object.fromEntries(db.prepare('SELECT id, tdd_status FROM cases').all().map((row) => [row.id, row.tdd_status]));
    assert.equal(statusById[weakCase.id], 'failed_tdd');
    assert.equal(statusById[brokenFixCase.id], 'verified_red_green');
    assert.equal(statusById[validCase.id], 'verified_red_green');
    assert.equal(statusById[calibrationCase.id], 'unverified');
  } finally {
    db.close();
  }

  const dataset = (await api(app, '/admin/dataset', { token: admin.token })).data.cases;
  assert.equal(dataset.find((item) => item.id === validCase.id).tddStatus, 'verified_red_green');
  assert.equal(dataset.find((item) => item.id === weakCase.id).tddStatus, 'failed_tdd');
});

test('Triage validates its policy and reproducibly samples inside each stratum', () => {
  assert.deepEqual(triagePolicy({}, {}), { revisionThreshold: 2, editDistanceThreshold: 0.30, positiveSampleRate: 0.10 });
  const env = { EVAL_TRIAGE_REVISION_THRESHOLD: '3', EVAL_TRIAGE_EDIT_DISTANCE_THRESHOLD: '0.55', EVAL_POSITIVE_SAMPLE_RATE: '0.2' };
  assert.deepEqual(triagePolicy({}, env), { revisionThreshold: 3, editDistanceThreshold: 0.55, positiveSampleRate: 0.2 });
  assert.equal(triagePolicy({ positiveSampleRate: 0 }, env).positiveSampleRate, 0);
  for (const setting of [{ revisionThreshold: 0 }, { revisionThreshold: 11 }, { revisionThreshold: 2.5 },
    { editDistanceThreshold: 0 }, { editDistanceThreshold: 1.1 }, { positiveSampleRate: -1 },
    { positiveSampleRate: 1.01 }, { positiveSampleRate: ' ' }, { positiveSampleRate: true }]) {
    assert.throws(() => triagePolicy(setting), /EVAL_/);
  }
  const task = { id: 'one', owner_id: 'a', session_id: 'b', agent_variant: 'v1', step_index: 1, attachments_json: '[{}]', revise_count: 1 };
  assert.equal(positiveSampleDecision(task, 0), null);
  assert.equal(positiveSampleDecision(task, 1).stratum, 'v1:with-attachments:revised');
  const cohort = Array.from({ length: 100 }, (_, id) => ({ ...task, id }));
  const selected = cohort.filter(row => positiveSampleDecision(row, 0.25));
  assert.ok(selected.length > 10 && selected.length < 50);
  assert.deepEqual(cohort.toReversed().filter(row => positiveSampleDecision(row, 0.25)), selected.toReversed());
  assert.deepEqual(detectImplicitSignals(null, { editDistance: 0.07, editDistanceThreshold: 0.07 }), ['high_edit_distance']);
});

test('Unclassified failures reach review with safe codes and never become positive after retry', async (t) => {
  const tried = new Set();
  const provider = makeProvider(async input => {
    if (tried.has(input.taskId)) return makeProvider().generate(input);
    tried.add(input.taskId);
    throw Object.assign(new Error('private upstream details'), {
      code: input.taskId === 'failed' ? 'BUSINESS_RULE_REJECTED' : undefined,
      uncertain: input.taskId === 'unconfirmed',
    });
  });
  const { app } = await setup(t, provider, { positiveSampleRate: 1 });
  const { token } = await login(app);
  const admin = await login(app, 'admin');
  const threadId = await createSession(app, token);
  const post = (route, body) => api(app, route, { token, method: 'POST', body: { threadId, ...body } });
  for (const taskId of ['failed', 'unconfirmed']) {
    await post('/messages', { clientMessageId: taskId, text: 'Task' });
    await waitForStatus(app, token, threadId, taskId, taskId);
    const initial = (await api(app, '/admin/queue', admin)).data.items.at(-1);
    await post('/tasks/retry', { taskId });
    await waitForStatus(app, token, threadId, taskId, 'waiting');
    await post('/tasks/confirm', { taskId });
    await waitForStatus(app, token, threadId, taskId, 'completed');
    assert.equal((await api(app, '/admin/queue', admin)).data.items.at(-1).traceId, initial.traceId);
  }
  const { data: { items } } = await api(app, '/admin/queue', admin);
  assert.deepEqual(items.map(item => item.reasons), [['task_failed'], ['task_unconfirmed']]);
  assert.equal(items[0].text, 'BUSINESS_RULE_REJECTED');
  assert.ok(!JSON.stringify(items).includes('private upstream details'));
  assert.equal((await api(app, '/admin/triage/summary', admin)).data.knownL1Errors.total, 0);
});

test('Sample clean completions once, preserve provenance and reclassify later anomalies', async t => {
  const policy = { positiveSampleRate: 1, revisionThreshold: 1, editDistanceThreshold: 0.01 };
  const { app } = await setup(t, makeProvider(), policy);
  const { token } = await login(app);
  const admin = await login(app, 'admin');
  const threadId = await createSession(app, token);
  const post = (route, body) => api(app, route, { token, method: 'POST', body: { threadId, ...body } });
  const queue = async () => (await api(app, '/admin/queue', admin)).data.items;
  const { job } = await runCompletedTask(app, token, threadId, 'good');
  const [clean] = await queue();
  assert.equal(clean.sourceBucket, 'stratified_positive_sample');
  assert.equal(clean.status, 'pending');
  assert.match(clean.sampling.stratum, /:text-only:direct$/);
  assert.equal(clean.sampling.rate, 1);
  assert.ok(clean.traceId);
  assert.equal((await api(app, '/admin/triage/sample-green', { token: admin.token, method: 'POST', body: {} })).data.eligibleCount, 0);
  assert.deepEqual((await api(app, '/admin/dataset', admin)).data.cases, []);
  const adoption = { taskId: job.id, ...job.artifacts[0], editedText: job.reply + '!' };
  const receipt = (await post('/tasks/adopt', adoption)).data;
  assert.ok(receipt.editDistance > 0.01 && receipt.editDistance < 0.30);
  assert.equal((await post('/tasks/adopt', adoption)).data.duplicate, true);
  await post('/tasks/feedback', { taskId: job.id, rating: 'down' });
  const [changed] = await queue();
  assert.equal(changed.id, clean.id);
  assert.deepEqual(changed.reasons, ['high_edit_distance', 'explicit_negative_feedback']);
  assert.equal(changed.sourceBucket, 'anomaly_funnel');
  const detail = (await api(app, '/admin/queue/' + changed.id, admin)).data.item;
  assert.deepEqual(detail.sampling, clean.sampling);
  assert.equal(detail.adoption.editDistance, receipt.editDistance);
  const taskId = 'revised';
  await post('/messages', { clientMessageId: taskId, text: 'New task' });
  await waitForStatus(app, token, threadId, taskId, 'waiting');
  await post('/tasks/revise', { taskId, text: 'Revise' });
  await waitForStatus(app, token, threadId, taskId, 'waiting');
  await post('/tasks/confirm', { taskId });
  await waitForStatus(app, token, threadId, taskId, 'completed');
  assert.deepEqual((await queue()).map(item => item.reasons), [changed.reasons, ['high_revision_count']]);
  const summary = (await api(app, '/admin/triage/summary', admin)).data;
  assert.deepEqual(summary.policy, policy);
  assert.equal(summary.queue.byBucket.stratified_positive_sample, 0);
});

test('unconfigured business signals have the same weight regardless of spelling or inherited keys', () => {
  const signals = ['handoff-acknowledged', 'stopped-status-consistent', 'unknown-signal', 'toString', '__proto__'];
  const rows = rankUnlabelledQueue(signals.map((reason) => ({ id: reason, reasons: [reason] })));
  assert.equal(rows.length, signals.length);
  assert.ok(rows.every((row) => Number.isFinite(row.priorityScore)));
  assert.equal(new Set(rows.map((row) => row.priorityScore)).size, 1);
});
