import { test, expect } from '@playwright/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../app/server/application.mjs';
import { createEvaluationJobs } from '../app/server/evaluation-jobs.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

async function login(page, username) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
  await expect(page.getByLabel('Account', { exact: true })).toHaveValue('alice');
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('local-demo');
  await page.getByLabel('Account', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill('local-demo');
  await page.getByRole('button', { name: 'Open workbench' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByLabel('Task instructions', { exact: true })).not.toHaveValue('');
}
async function runTask(page) {
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run task' })).toBeEnabled();
  const submit = page.waitForResponse((response) => new URL(response.url()).pathname === '/messages' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Run task' }).click();
  const taskId = (await (await submit).json()).taskId;
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  return taskId;
}
async function token(page) { return page.evaluate(() => localStorage.getItem('eval-trace-token')); }

test('waterfall protocol fixture preserves hierarchy, timing gaps and payload inspection on every viewport', async ({ page }, testInfo) => {
  await login(page, 'alice'); await runTask(page);
  // This tests visualization of recorded-shaped spans, not live model quality.
  const root = { spanId: 'root', name: 'workflow', startMs: 1000, endMs: 2000, status: 'OK', attributes: { 'langfuse.observation.type': 'agent' } };
  const tool = { spanId: 'tool', parentSpanId: 'generation', name: 'skill_read', startMs: 1150, endMs: 1200, status: 'OK', attributes: { 'langfuse.observation.type': 'tool', 'langfuse.observation.output': 'safe <img src=x onerror="window.waterfallInjected=true">' } };
  const spans = [
    { spanId: 'later', parentSpanId: 'root', name: 'later-generation', startMs: 1400, endMs: 1800, status: 'ERROR' },
    { spanId: 'missing', parentSpanId: 'root', name: 'missing-time', startMs: null, endMs: null },
    { spanId: 'generation', parentSpanId: 'root', name: 'first-generation', startMs: 1100, endMs: 1300 }, root,
    { spanId: 'reversed', parentSpanId: 'root', name: 'reversed-time', startMs: 1700, endMs: 1600 }, tool,
    { spanId: 'orphan', parentSpanId: 'missing-parent', name: 'orphan', startMs: 1250, endMs: 1300 },
    { spanId: 'point', parentSpanId: 'root', name: 'instant', startMs: 1500, endMs: 1500 },
  ];
  await page.route('**/traces?threadId=*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'waterfall-protocol-fixture', traces: [{ traceId: 'timeline-fixture', stepIndex: 0, elapsedMs: 1000, source: 'waterfall-protocol-fixture', snapshot: { spans } }] }) }));
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).click();
  const waterfall = page.getByRole('region', { name: 'Execution waterfall', exact: true });
  await expect(waterfall).toBeVisible(); await expect(page.locator('#trace-source')).toContainText('waterfall-protocol-fixture');
  await expect(waterfall.locator('.waterfall-label strong')).toHaveText(['agent · workflow', 'span · first-generation', 'tool · skill_read', 'span · later-generation', 'span · instant', 'span · reversed-time', 'span · missing-time', 'span · orphan']);
  await expect(waterfall).toContainText('0–1000 ms');
  const first = waterfall.locator('button[data-span-index="2"]');
  await expect(first).toContainText('200 ms · starts +100 ms');
  const bar = await first.locator('.waterfall-bar').evaluate(node => ({ left: node.style.left, width: node.style.width }));
  expect(bar).toEqual({ left: '10%', width: '20%' });
  for (const name of ['missing-time', 'reversed-time']) {
    const row = waterfall.getByRole('button').filter({ hasText: name });
    await expect(row).toContainText('Duration unavailable'); await expect(row.locator('.waterfall-bar')).toHaveCount(0);
  }
  await expect(waterfall.getByRole('button').filter({ hasText: 'orphan' })).toContainText('Parent not retained');
  await expect(waterfall.getByRole('button').filter({ hasText: 'instant' })).toContainText('0 ms');
  await expect(waterfall.locator('.waterfall-bar.point')).toHaveCount(1);
  const selected = waterfall.getByRole('button').filter({ hasText: 'tool · skill_read' });
  await selected.focus(); await page.keyboard.press('Enter'); await expect(selected).toHaveAttribute('aria-pressed', 'true');
  const payload = page.locator('#trace-span-5'); await expect(payload).toHaveAttribute('open', '');
  await expect(payload.locator('summary').first()).toBeFocused(); await expect(payload).toContainText(tool.attributes['langfuse.observation.output']);
  await expect(payload.locator('img')).toHaveCount(0); expect(await page.evaluate(() => window.waterfallInjected)).toBeUndefined();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  const box = await waterfall.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
  await page.locator('#trace-inspector').screenshot({ path: testInfo.outputPath('execution-waterfall.png') });
});

test('evaluation run detail displays request count and cache evidence', async ({ page }) => {
  await login(page, 'admin');
  await page.route('**/admin/evals', route => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'synthetic-protocol-fixture',
      capabilities: {}, pareto: { available: false, reasonCodes: ['FIXTURE_ONLY'] }, runs: [{ id: 'telemetry-fixture', stage: 'L2', status: 'passed',
        source: 'synthetic-protocol-fixture', sampleCount: 1, passed: 1, failed: 0, modelApiCalls: 7, nativeModelApiCalls: 5, judgeApiCalls: 2,
        tokenEfficiency: { cacheHitRate: .25 }, costBasis: 'fixture' }] }) }) : route.continue());
  await page.getByRole('button', { name: 'Evaluation & rollout', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh evidence', exact: true }).click();
  const detail = page.locator('#eval-runs details').filter({ hasText: 'telemetry-fixture' });
  await expect(detail).toHaveCount(1);
  await detail.locator('summary').click();
  await expect(detail.locator('pre')).toContainText('"Model API calls": 7');
  await expect(detail.locator('pre')).toContainText('"Native API calls": 5');
  await expect(detail.locator('pre')).toContainText('"Cache hit rate": "25.0%"');
});

test('real console APIs provide traces, hash-bound preview/adoption, exports and zero-evidence release locks', async ({ page, context, baseURL }, testInfo) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await login(page, 'alice');
  const taskId = await runTask(page);
  await page.getByRole('button', { name: 'Confirm & finish', exact: true }).click();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.getByRole('button', { name: 'Secure preview', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Secure preview', exact: true }).click();
  await expect(page.locator('#preview-frame')).toBeVisible();
  expect(await page.locator('#preview-frame').getAttribute('sandbox')).toBe('');
  const previewUrl = await page.locator('#preview-frame').getAttribute('src');
  const preview = await context.request.get(previewUrl);
  expect(preview.status()).toBe(200);
  expect(preview.headers()['content-security-policy']).toMatch(/sandbox|script-src 'none'|default-src 'none'/);
  await page.getByRole('button', { name: 'Adopt artifact', exact: true }).click();
  await expect(page.locator('#adoption-result')).toContainText('Artifact adopted');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('Feedback saved');
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).click();
  await expect(page.locator('#trace-list .trace-button')).not.toHaveCount(0);
  await page.locator('#trace-list .trace-button').first().click();
  await expect(page.locator('#trace-inspector')).toContainText('Machine execution');
  await expect(page.locator('#trace-inspector')).toContainText('unavailable');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('diagnostics.png'), fullPage: true });

  const adminContext = await context.browser().newContext({ baseURL, viewport: page.viewportSize() }), admin = await adminContext.newPage();
  try {
    await login(admin, 'admin');
    await admin.getByRole('button', { name: 'Feedback & regression', exact: true }).click();
    const item = admin.locator('.queue-item').filter({ hasText: taskId }); await expect(item).toHaveCount(1); await item.click();
    await expect(admin.locator('#failure-taxonomy')).toBeHidden();
    await admin.getByLabel('Review mode', { exact: true }).selectOption('convergent');
    await admin.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await expect(admin.locator('#failure-taxonomy')).toBeVisible();
    await admin.getByRole('radio', { name: 'F2 · Tool/required-skill contract', exact: true }).check();
    await admin.getByLabel('Open review note', { exact: true }).fill('Require explicit SHA-256 deduplication.');
    await admin.getByLabel('Corrected output', { exact: true }).fill('Deduplicate the 500-file batch using SHA-256.');
    await admin.getByLabel('Output must include', { exact: true }).fill('SHA-256');
    await admin.getByRole('button', { name: 'Save regression case', exact: true }).click();
    await expect(admin.locator('#annotation-result')).toContainText('Regression case saved');
    const download = admin.waitForEvent('download');
    await admin.getByRole('button', { name: 'Export executable dataset', exact: true }).click();
    const file = await download, exported = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(exported.schemaVersion).toBe(1); expect(exported.cases.length).toBeGreaterThan(0);
    expect(exported.cases.every((entry) => entry.assertions && typeof entry.assertions === 'object' && Object.keys(entry.assertions).length > 0 || entry.assertionSpec)).toBeTruthy();
    await admin.getByRole('button', { name: 'Evaluation & rollout', exact: true }).click();
    await expect(admin.getByRole('button', { name: 'Run L1', exact: true })).toBeEnabled();
    await expect(admin.getByRole('button', { name: 'Run L2', exact: true })).toBeDisabled();
    await expect(admin.getByRole('button', { name: 'Run L3', exact: true })).toBeDisabled();
    await expect(admin.getByRole('button', { name: 'Promote to full', exact: true })).toBeDisabled();
    const launch = admin.waitForResponse((response) => new URL(response.url()).pathname === '/admin/evals' && response.request().method() === 'POST');
    await admin.getByRole('button', { name: 'Run L1', exact: true }).click();
    const run = (await (await launch).json()).run; expect(run.stage).toBe('L1');
    const auth = await token(admin);
    await expect.poll(async () => {
      const result = await adminContext.request.get('/admin/evals', { headers: { authorization: `Bearer ${auth}` } });
      return (await result.json()).runs.find((entry) => entry.id === run.id)?.status;
    }, { timeout: 30000 }).toBe('passed');
    const finished = (await (await adminContext.request.get('/admin/evals', { headers: { authorization: `Bearer ${auth}` } })).json()).runs.find(entry => entry.id === run.id);
    expect(finished.sampleCount).toBeGreaterThan(0); expect(finished.passed).toBe(finished.sampleCount); expect(finished.failed).toBe(0); expect(finished.source).toBe('handwritten-protocol-fixture');
    await admin.getByRole('button', { name: 'Refresh evidence', exact: true }).click();
    await expect(admin.locator('#eval-runs')).toContainText(run.id);
    await expect(admin.locator('#eval-runs')).toContainText('passed');
    const row = admin.locator('#eval-runs tbody tr').filter({ hasText: run.id });
    await expect(row.locator('td')).toHaveCount(5);
    await expect(admin.locator('#pareto-evidence')).toContainText('Pareto unavailable');
    await expect(admin.locator('#pareto-evidence')).toContainText('LIVE_PARETO_EVIDENCE_REQUIRED');
    if (admin.viewportSize().width < 650) await expect.poll(() => row.locator('td').evaluateAll(cells => ({
      count: cells.length,
      withinViewport: cells.every(cell => { const box = cell.getBoundingClientRect(); return cell.isConnected && box.width > 0 && box.x >= 0 && box.right <= innerWidth + 1; }),
    }))).toEqual({ count: 5, withinViewport: true });
    const denied = await adminContext.request.post('/admin/rollout/promote', { headers: { authorization: `Bearer ${auth}` }, data: {} }); expect(denied.status()).toBe(409);
    const paid = await adminContext.request.post('/admin/evals', { headers: { authorization: `Bearer ${auth}` }, data: { stage: 'L2' } }); expect(paid.status()).toBe(409);
    await expect(admin.locator('#promotion-reasons')).not.toHaveText('');
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await admin.screenshot({ path: testInfo.outputPath('evaluation-rollout.png'), fullPage: true });
  } finally { await adminContext.close(); }
  expect(errors).toEqual([]);
});

test('evaluation console renders admitted Pareto candidates as a table', async ({ page, context }, testInfo) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-pareto-browser-'));
  const candidates = [
    { id: 'stable', accuracy: .91, coverage: .8, p95LatencyMs: 100, costPerValid: .02, currency: 'CNY' },
    { id: 'candidate', accuracy: .89, coverage: .9, p95LatencyMs: 80, costPerValid: .015, currency: 'CNY' },
  ];
  const liveRunner = {
    preflight: () => ({ available: true, source: 'live-model', reasonCodes: [], configDigest: 'synthetic-pareto-browser-digest' }),
    async execute(stage, { onProgress }) {
      const result = { source: 'live-model', sampleCount: 2, passed: 2, failed: 0, modelApiCalls: null,
        qualityGate: { passed: true, reasonCodes: [] }, releaseGate: { passed: true, reasonCodes: [] },
        pareto: { available: true, source: 'live-model', candidates, reasonCodes: [] } };
      if (onProgress) onProgress(result);
      return result;
    },
  };
  const jobs = createEvaluationJobs({ dataDir: path.join(dataDir, 'jobs'), listCases: () => [], liveRunner });
  const app = createApplication({ dataDir: path.join(dataDir, 'primary'), provider: createReplayProvider(), evaluationJobs: jobs });
  try {
    await app.listen();
    const login = await context.request.post(app.baseUrl + '/auth/login', { data: { username: 'admin', password: 'local-demo' } });
    expect(login.status()).toBe(200);
    const auth = (await login.json()).token;
    const started = await (await context.request.post(app.baseUrl + '/admin/evals', { headers: { authorization: `Bearer ${auth}` }, data: { stage: 'L2' } })).json();
    await expect.poll(async () => {
      const listing = await (await context.request.get(app.baseUrl + '/admin/evals', { headers: { authorization: `Bearer ${auth}` } })).json();
      return listing.runs.find((entry) => entry.id === started.run.id)?.status;
    }, { timeout: 10000 }).toBe('passed');
    await page.goto(app.baseUrl);
    await page.getByLabel('Account', { exact: true }).fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('local-demo');
    await page.getByRole('button', { name: 'Open workbench' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.getByRole('button', { name: 'Evaluation & rollout', exact: true }).click();
    const evidence = page.locator('#pareto-evidence');
    await expect(evidence.locator('table')).toHaveCount(1);
    await expect(evidence.locator('thead th')).toHaveText(['Candidate', 'Accuracy', 'Coverage', 'P95', 'Cost basis']);
    const stable = evidence.locator('tbody tr').filter({ hasText: 'stable' });
    await expect(stable.locator('td')).toHaveText(['stable', '0.91', '0.8', '100 ms', '0.02']);
    const candidate = evidence.locator('tbody tr').filter({ hasText: 'candidate' });
    await expect(candidate.locator('td')).toHaveText(['candidate', '0.89', '0.9', '80 ms', '0.015']);
    await expect(evidence).not.toContainText('Pareto unavailable');
    await page.screenshot({ path: testInfo.outputPath('evaluation-pareto.png'), fullPage: true });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('feedback waits for the pending action refresh and sends one acknowledged request', async ({ page }) => {
  await login(page, 'alice');
  const taskId = await runTask(page);
  let releaseState, stateReached;
  const heldState = new Promise(resolve => { stateReached = resolve; });
  const resumeState = new Promise(resolve => { releaseState = resolve; });
  let holding = false, feedbackRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/tasks/feedback' && request.method() === 'POST') feedbackRequests++; });
  await page.route('**/state?**', async route => {
    if (!holding) { holding = true; stateReached(); await resumeState; }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Confirm & finish', exact: true }).click();
    await heldState;
    // SSE has delivered the completion while the confirmation's HTTP refresh
    // is still pending. Its visible result must not enable a swallowed action.
    await expect(page.getByTestId('task-status')).toHaveText('Completed');
    const feedback = page.getByRole('button', { name: 'Report a problem', exact: true });
    await expect(feedback).toBeVisible(); await expect(feedback).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Useful', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'New session', exact: true })).toBeDisabled();
    expect(feedbackRequests).toBe(0);
    const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/tasks/feedback' && response.request().method() === 'POST');
    releaseState();
    await feedback.click();
    const response = await receipt;
    expect(response.status()).toBe(200);
    expect(JSON.parse(response.request().postData()).taskId).toBe(taskId);
    await expect(page.locator('#feedback-result')).toContainText('Feedback saved');
    await expect(feedback).toBeEnabled();
    expect(feedbackRequests).toBe(1);
  } finally { releaseState(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('session search and waiting feedback use server state; replay image capability stays disabled', async ({ page, context }) => {
  await login(page, 'bob');
  await runTask(page);
  await expect(page.locator('#feedback-controls')).toBeVisible();
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('Feedback saved');
  const auth = await token(page), named = `Search fixture ${Date.now()}`;
  const created = await context.request.post('/sessions', { headers: { authorization: `Bearer ${auth}` }, data: { name: named } }); expect(created.status()).toBe(201);
  await page.getByLabel('Search sessions', { exact: true }).fill(named);
  await expect(page.locator('#session-list .session-item')).toHaveCount(1);
  await expect(page.locator('#session-list')).toContainText(named);
  await expect(page.locator('#upload')).toHaveAttribute('accept', '.md,.txt');
  const denied = await context.request.get('/admin/evals', { headers: { authorization: `Bearer ${auth}` } }); expect(denied.status()).toBe(403);
  await expect(page.getByRole('button', { name: 'Evaluation & rollout', exact: true })).toBeHidden();
  await expect(page.locator('#connection-status')).toContainText('connected');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
});

test('stream protocol fixture restores saved fragments, rejects foreign and duplicate deltas, and labels interrupted output', async ({ page, context }) => {
  await login(page, 'alice');
  const taskId = await runTask(page), auth = await token(page);
  const headers = { authorization: `Bearer ${auth}` };
  const me = await (await context.request.get('/auth/me', { headers })).json();
  const ownerId = (me.user || me).id;
  const threadId = await page.evaluate(() => localStorage.getItem('eval-trace-thread-alice'));
  const initial = await (await context.request.get(`/state?threadId=${threadId}`, { headers })).json();
  const task = initial.queue.jobs.find(job => (job.id || job.taskId) === taskId);
  const turnId = 'fixture-live-turn';
  const mutable = { ...initial, queue: { jobs: [{ ...task, threadId, status: 'running', partialReply: 'Saved ', partialTurnId: turnId, reply: null, error: null }] } };
  let interrupted = false;
  await page.route('**/state?**', route => route.fulfill({ json: mutable }));
  await page.route('**/events?**', route => {
    const state = `id: 5\nevent: state\ndata: ${JSON.stringify({ ...mutable, snapshot: true })}\n\n`;
    const event = (id, value) => `id: ${id}\nevent: delta\ndata: ${JSON.stringify(value)}\n\n`;
    const delta = { ownerId, threadId, taskId, turnId, text: 'stream <img src=x onerror="window.streamInjected=true">' };
    const body = interrupted ? state : state + event(6, delta) + event(6, { ...delta, text: ' DUPLICATE' }) + event(7, { ...delta, ownerId: 'foreign-owner', text: ' WRONG OWNER' }) + event(8, { ...delta, threadId: 'foreign-thread', text: ' WRONG THREAD' }) + event(9, { ...delta, taskId: 'foreign-task', text: ' WRONG TASK' }) + event(10, { ...delta, turnId: 'foreign-turn', text: ' WRONG TURN' });
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body });
  });
  await page.reload();
  await expect(page.locator('#current-reply')).toHaveText('Saved stream <img src=x onerror="window.streamInjected=true">');
  await expect(page.locator('#current-reply img')).toHaveCount(0);
  expect(await page.evaluate(() => window.streamInjected)).toBeUndefined();
  interrupted = true;
  mutable.queue.jobs[0] = { ...mutable.queue.jobs[0], status: 'cancelled', partialReply: 'Saved stream', error: { code: 'CANCELLED' } };
  await page.reload();
  await expect(page.locator('#current-reply')).toContainText('Incomplete output · Cancelled');
  await expect(page.locator('#current-reply')).toContainText('Saved stream');
  await expect(page.locator('#current-reply')).toContainText('Execution stopped');
  await expect(page.getByTestId('task-status')).toHaveText('Cancelled');
});

test('admin reviews cross-owner knowledge proposals with exact hashes; stale approval errors remain failures', async ({ page, context, baseURL }, testInfo) => {
  await login(page, 'alice'); const sourceTaskId = await runTask(page), aliceToken = await token(page);
  const threadId = await page.evaluate(() => localStorage.getItem('eval-trace-thread-alice'));
  const headers = { authorization: `Bearer ${aliceToken}` }, id = 'demo-import-review';
  const base = (await (await context.request.get(`/knowledgebase/${id}`, { headers })).json()).document;
  const injected = '<img src=x onerror="window.proposalInjected=true">';
  const content = base.content + `\n${injected}\nSynthetic browser-reviewed clarification.\n`;
  const contentHash = createHash('sha256').update(content).digest('hex');
  async function propose(text) {
    const response = await context.request.post('/tasks/propose', { headers, data: { threadId, sourceTaskId, workflow: 'kb-submit-revision', reason: `Synthetic browser approval ${injected}`, params: { id, expectedSha256: base.sha256, expectedRevision: base.revision, content: text } } });
    expect(response.status()).toBe(201); return (await response.json()).taskId;
  }
  const taskId = await propose(content), staleTaskId = await propose(base.content + '\nA competing browser-reviewed clarification.\n');
  expect((await (await context.request.get(`/knowledgebase/${id}`, { headers })).json()).document.sha256).toBe(base.sha256);
  await expect(page.locator('#knowledge-proposal-panel')).toBeHidden();
  const adminContext = await context.browser().newContext({ baseURL, viewport: page.viewportSize() }), admin = await adminContext.newPage();
  try {
    await login(admin, 'admin'); await admin.getByRole('button', { name: 'Evaluation & rollout', exact: true }).click();
    const card = admin.locator('.shared-proposal').filter({ hasText: taskId }), stale = admin.locator('.shared-proposal').filter({ hasText: staleTaskId });
    await expect(card).toHaveCount(1); await expect(stale).toHaveCount(1); await expect(card).toContainText(sourceTaskId); await expect(card).toContainText(base.sha256); await expect(card).toContainText(contentHash);
    await expect(card.getByLabel('Proposed knowledgebase content', { exact: true })).toHaveText(content);
    await expect(card.locator('img')).toHaveCount(0); expect(await admin.evaluate(() => window.proposalInjected)).toBeUndefined();
    await expect(card.getByRole('button', { name: 'Approve exact revision', exact: true })).toBeEnabled();
    await card.screenshot({ path: testInfo.outputPath('knowledge-proposal-review.png') });
    const approve = admin.waitForResponse(response => new URL(response.url()).pathname === '/admin/proposals/confirm' && response.request().method() === 'POST' && JSON.parse(response.request().postData()).taskId === taskId);
    await card.getByRole('button', { name: 'Approve exact revision', exact: true }).click(); expect((await approve).status()).toBe(200);
    await expect(admin.locator('#knowledge-proposal-result')).toContainText('Revision approved'); await expect(admin.locator('#knowledge-proposal-result')).toContainText(contentHash);
    await expect(card).toHaveCount(0);
    const actual = (await (await context.request.get(`/knowledgebase/${id}`, { headers })).json()).document;
    expect(actual.sha256).toBe(contentHash); expect(actual.content).toBe(content); expect(actual.revision).toBe(base.revision + 1);
    await expect(stale.getByRole('button', { name: 'Approve exact revision', exact: true })).toBeEnabled();
    const conflict = admin.waitForResponse(response => new URL(response.url()).pathname === '/admin/proposals/confirm' && response.request().method() === 'POST' && JSON.parse(response.request().postData()).taskId === staleTaskId);
    await stale.getByRole('button', { name: 'Approve exact revision', exact: true }).click(); expect((await conflict).status()).toBe(409);
    await expect(admin.locator('#knowledge-proposal-result')).toContainText('Approval was not confirmed'); await expect(admin.locator('#knowledge-proposal-result')).toContainText('KB_REVISION_CONFLICT');
    await expect(stale).toHaveCount(1);
    expect((await (await context.request.get(`/knowledgebase/${id}`, { headers })).json()).document.sha256).toBe(contentHash);
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    for (const value of await stale.locator('.fact-row dd').all()) { const box = await value.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(admin.viewportSize().width + 1); }
    expect((await context.request.post('/tasks/cancel', { headers, data: { threadId, taskId: staleTaskId } })).status()).toBe(202);
    await admin.getByRole('button', { name: 'Refresh evidence', exact: true }).click(); await expect(stale).toHaveCount(0);
  } finally { await adminContext.close(); }
});

test('native preprovisioned login accepts an actual runtime-user username without demo credentials', async ({ page, context }, testInfo) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-native-login-browser-'));
  const member = 'runtime_member_17', memberPassword = 'fixture-native-member-password-17';
  let generations = 0;
  const provider = { mode: 'native', evidenceMode: 'protocol-fixture', sandbox: 'protocol-fixture-auth-only', scenario: { prompt: 'Native login fixture only; no model request.', revision: '', attachments: [] }, async generate() { generations++; throw new Error('Authentication fixture must not dispatch a model'); }, async close() {} };
  const app = createApplication({ dataDir, provider, allowDemoAccounts: false, accounts: [{ username: 'admin', role: 'admin', password: 'fixture-native-admin-password-17' }], evaluationJobs: null });
  try {
    await app.listen();
    const health = await (await context.request.get(app.baseUrl + '/health')).json(); expect(health.mode).toBe('native'); expect(health.authMode).toBe('preprovisioned');
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/runtime-user.mjs', import.meta.url)), '--username', member, '--role', 'user', '--data-dir', dataDir], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
      let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; }); child.stdin.end(memberPassword + '\n');
      child.on('error', () => reject(new Error('Runtime-user fixture could not start')));
      child.on('exit', code => { if (output.includes(memberPassword)) return reject(new Error('Runtime-user fixture exposed its test password')); code === 0 ? resolve() : reject(new Error('Runtime-user fixture provisioning failed')); });
    });
    await page.goto(app.baseUrl);
    await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
    await expect(page.getByLabel('Account', { exact: true })).toHaveValue('admin'); await expect(page.getByLabel('Account', { exact: true })).toHaveAttribute('autocomplete', 'username');
    expect(await page.getByLabel('Account', { exact: true }).evaluate(node => node.tagName)).toBe('INPUT');
    await expect(page.getByLabel('Account', { exact: true })).not.toHaveAttribute('list', 'demo-accounts');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue(''); await expect(page.locator('#login-workspace-mode')).toHaveText('NATIVE WORKSPACE');
    await expect(page.locator('#login-mode-hint')).toContainText('provisioned by your operator'); await expect(page.locator('#login-mode-hint')).not.toContainText('local-demo');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('native-login.png'), fullPage: true });
    await page.getByLabel('Account', { exact: true }).fill(member); await page.getByLabel('Password', { exact: true }).fill(memberPassword);
    const submitted = page.waitForResponse(response => response.url() === app.baseUrl + '/auth/login' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Open workbench' }).click(); const loginResponse = await submitted; expect(loginResponse.status()).toBe(200); expect((await loginResponse.json()).user.username).toBe(member);
    await expect(page.locator('#viewer-name')).toContainText(member); await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Evaluation & rollout', exact: true })).toBeHidden(); await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    const auth = await token(page), me = await context.request.get(app.baseUrl + '/auth/me', { headers: { authorization: `Bearer ${auth}` } }); expect(me.status()).toBe(200); expect((await me.json()).user.username).toBe(member); expect(generations).toBe(0);
    await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page.getByLabel('Password', { exact: true })).toHaveValue(''); await expect(page.locator('#login-mode-hint')).not.toContainText('local-demo');
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
});
