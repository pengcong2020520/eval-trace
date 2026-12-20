import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { test, expect } from '@playwright/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
  await page.getByRole('button', { name: 'Evaluation', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh evidence', exact: true }).click();
  const detail = page.locator('#eval-runs details').filter({ hasText: 'telemetry-fixture' });
  await expect(detail).toHaveCount(1);
  await detail.locator('summary').click();
  await expect(detail.locator('pre')).toContainText('"Model API calls": 7');
  await expect(detail.locator('pre')).toContainText('"Native API calls": 5');
  await expect(detail.locator('pre')).toContainText('"Cache hit rate": "25.0%"');
});

test('real console APIs provide traces, hash-bound preview/adoption, exports and evaluation evidence', async ({ page, context, baseURL }, testInfo) => {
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
  await page.locator('#adoption-edit summary').click();
  await expect(page.locator('#adoption-text')).not.toHaveValue('');
  await page.locator('#adoption-text').fill('Rewritten version');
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
    await expect(admin.locator('#queue-context')).not.toBeEmpty();
    await expect(item).not.toContainText('high_edit_distance');
    await expect(admin.locator('#queue-context')).not.toContainText('normalized-levenshtein');
    await expect(admin.locator('#trace-attribution')).toBeHidden();
    await expect(admin.locator('#failure-taxonomy')).toBeHidden();
    await admin.getByLabel('Review mode', { exact: true }).selectOption('convergent');
    await expect(item).toContainText('high_edit_distance');
    await expect(admin.locator('#queue-context')).toContainText('normalized-levenshtein');
    await expect(admin.locator('#trace-attribution')).toContainText('high_edit_distance');
    await admin.locator('#review-mode').selectOption('blind');
    await expect(admin.locator('#queue-context')).not.toBeEmpty();
    await expect(admin.locator('#trace-attribution')).toBeEmpty();
    await expect(item).not.toContainText('high_edit_distance');
    await admin.locator('#review-mode').selectOption('convergent');
    await admin.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await expect(admin.locator('#failure-taxonomy')).toBeVisible();
    await admin.getByRole('radio', { name: 'F2 · Tool/required-skill contract', exact: true }).check();
    await admin.getByLabel('Open review note', { exact: true }).fill('Require explicit SHA-256 deduplication.');
    await admin.getByLabel('Corrected output', { exact: true }).fill('Deduplicate the 500-file batch using SHA-256.');
    await admin.getByLabel('Output must include', { exact: true }).fill('SHA-256');
    await admin.locator('.dataset-slices summary').click();
    await admin.locator('#case-tier').selectOption('medium');
    await admin.locator('#case-type').selectOption('redline');
    await admin.locator('#slice-tags').fill('limits, dedup');
    await admin.getByRole('button', { name: 'Save regression case', exact: true }).click();
    await expect(admin.locator('#annotation-result')).toContainText('Regression case saved');
    const download = admin.waitForEvent('download');
    await admin.getByRole('button', { name: 'Export reviewed dataset', exact: true }).click();
    const file = await download, exported = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(exported.schemaVersion).toBe(1); expect(exported.cases.length).toBeGreaterThan(0);
    expect(exported.cases.every((entry) => entry.assertions && typeof entry.assertions === 'object' && Object.keys(entry.assertions).length > 0 || entry.assertionSpec)).toBeTruthy();
    await admin.locator('#export-target').selectOption('regression');
    await admin.locator('#export-version').fill('1.2.3');
    const targeted = admin.waitForEvent('download');
    await admin.locator('#export-dataset').click();
    const regression = JSON.parse(await readFile(await (await targeted).path(), 'utf8'));
    expect(regression.manifest.datasetVersion).toBe('1.2.3');
    expect(regression.manifest.slices.byTag.dedup).toBeGreaterThan(0);
    expect(regression.cases.every(row => row.l1Assertions.layer === 'L1')).toBeTruthy();
    await admin.getByRole('button', { name: 'Evaluation', exact: true }).click();
    await expect(admin.getByRole('button', { name: 'Run L1', exact: true })).toBeEnabled();
    await expect(admin.getByRole('button', { name: 'Run L2', exact: true })).toBeDisabled();
    await expect(admin.getByRole('button', { name: 'Run L3', exact: true })).toBeDisabled();
    await expect(admin.getByRole('heading', { name: 'Pareto evidence' })).toBeVisible();
    await expect(admin.getByRole('heading', { name: 'Flywheel & outbox' })).toBeVisible();
    await expect(admin.getByRole('heading', { name: 'Release policy' })).toHaveCount(0);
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
    const paid = await adminContext.request.post('/admin/evals', { headers: { authorization: `Bearer ${auth}` }, data: { stage: 'L2' } }); expect(paid.status()).toBe(409);
    await expect(admin.locator('#flywheel-facts')).toContainText('signals');
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await admin.screenshot({ path: testInfo.outputPath('evaluation.png'), fullPage: true });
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
    await page.getByRole('button', { name: 'Evaluation', exact: true }).click();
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

test('session search and waiting feedback use server state', async ({ page, context }) => {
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
  await expect(page.getByRole('button', { name: 'Evaluation', exact: true })).toBeHidden();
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

test('native preprovisioned login accepts an operator account without demo credentials', async ({ page, context }, testInfo) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-native-login-browser-'));
  const member = 'runtime_member_17', memberPassword = 'fixture-native-member-password-17';
  let generations = 0;
  const provider = { mode: 'native', evidenceMode: 'protocol-fixture', sandbox: 'protocol-fixture-auth-only', scenario: { prompt: 'Native login fixture only; no model request.', revision: '', attachments: [] }, async generate() { generations++; throw new Error('Authentication fixture must not dispatch a model'); }, async close() {} };
  const app = createApplication({ dataDir, provider, allowDemoAccounts: false, accounts: [{ username: 'admin', role: 'admin', password: 'fixture-native-admin-password-17' }, { username: member, role: 'user', password: memberPassword }], evaluationJobs: null });
  try {
    await app.listen();
    const health = await (await context.request.get(app.baseUrl + '/health')).json(); expect(health.mode).toBe('native'); expect(health.authMode).toBe('preprovisioned');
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
    await expect(page.getByRole('button', { name: 'Evaluation', exact: true })).toBeHidden(); await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    const auth = await token(page), me = await context.request.get(app.baseUrl + '/auth/me', { headers: { authorization: `Bearer ${auth}` } }); expect(me.status()).toBe(200); expect((await me.json()).user.username).toBe(member); expect(generations).toBe(0);
    await expect(page.getByTestId('demo-user-switcher')).toBeHidden();
    await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page.getByLabel('Password', { exact: true })).toHaveValue(''); await expect(page.locator('#login-mode-hint')).not.toContainText('local-demo');
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('bilingual toggle translates tabs, headings and console cards between English and Simplified Chinese', async ({ page }) => {
  const pageErrors = [], consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes("Blocked script execution in 'about:blank'")) consoleErrors.push(msg.text()); });

  await login(page, 'admin');
  await expect(page.locator('#work-tab')).toHaveText('Workbench');
  await expect(page.locator('#diagnostics-tab')).toHaveText('Diagnostics');
  await expect(page.locator('#eval-tab')).toHaveText('Evaluation');
  await expect(page.locator('#mode-label')).toContainText(/deterministic replay/i);

  await page.getByTestId('lang-toggle').click();
  expect(await page.evaluate(() => localStorage.getItem('eval_trace_lang'))).toBe('zh');
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('zh-CN');
  await expect(page.locator('#work-tab')).toHaveText('工作台');
  await expect(page.locator('#diagnostics-tab')).toHaveText('诊断与标注');
  await expect(page.locator('#eval-tab')).toHaveText('评测与灰度');
  await expect(page.locator('#mode-label')).toContainText(/deterministic replay/i);

  await page.locator('#diagnostics-tab').click();
  await expect(page.getByTestId('triage-summary-card')).toContainText('理论饱和度进度');
  await expect(page.getByTestId('sample-green-btn')).toHaveText('抽检成功会话');
  await expect(page.locator('.queue-panel h2')).toHaveText('待审队列');

  await page.locator('#eval-tab').click();
  await expect(page.getByTestId('rollout-ab-card')).toContainText('灰度发布与 A/B 采纳');
  await expect(page.getByTestId('rollout-halt-btn')).toHaveText('紧急回滚');
  await expect(page.getByTestId('ab-simulate-btn')).toHaveText('模拟 A/B 队列');
  await expect(page.locator('#eval-view')).toContainText('Pareto 前沿证据');

  await page.reload();
  await expect(page.locator('#work-tab')).toHaveText('工作台');
  await expect(page.locator('#diagnostics-tab')).toHaveText('诊断与标注');
  await expect(page.locator('#eval-tab')).toHaveText('评测与灰度');

  await page.getByTestId('lang-toggle').click();
  expect(await page.evaluate(() => localStorage.getItem('eval_trace_lang'))).toBe('en');
  await expect(page.locator('#work-tab')).toHaveText('Workbench');
  await expect(page.locator('#diagnostics-tab')).toHaveText('Diagnostics');
  await expect(page.locator('#eval-tab')).toHaveText('Evaluation');
  await page.locator('#eval-tab').click();
  await expect(page.getByTestId('rollout-ab-card')).toContainText('Rollout & A/B adoption');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('1-click alice <-> admin switcher swaps authenticated role seamlessly in Replay mode', async ({ page, context }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await login(page, 'alice');
  await expect(page.getByTestId('demo-user-switcher')).toBeVisible();
  await expect(page.getByTestId('switch-user-alice')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('switch-user-admin')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#eval-tab')).toBeHidden();

  const toAdmin = page.waitForResponse((res) => new URL(res.url()).pathname === '/auth/login' && res.request().method() === 'POST');
  await page.getByTestId('switch-user-admin').click();
  expect((await toAdmin).status()).toBe(200);
  await expect(page.locator('#viewer-name')).toContainText('admin');
  await expect(page.getByTestId('switch-user-admin')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#eval-tab')).toBeVisible();
  await expect(page.locator('#review-tab')).toBeVisible();

  await page.locator('#eval-tab').click();
  await expect(page.getByTestId('rollout-ab-card')).toBeVisible();

  const toAlice = page.waitForResponse((res) => new URL(res.url()).pathname === '/auth/login' && res.request().method() === 'POST');
  await page.getByTestId('switch-user-alice').click();
  expect((await toAlice).status()).toBe(200);
  await expect(page.locator('#viewer-name')).toHaveText('alice');
  await expect(page.getByTestId('switch-user-alice')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#eval-tab')).toBeHidden();
  await expect(page.locator('#work-view')).toBeVisible();

  const auth = await token(page);
  const me = await (await context.request.get('/auth/me', { headers: { authorization: `Bearer ${auth}` } })).json();
  expect((me.user || me).username).toBe('alice');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  expect(pageErrors).toEqual([]);
});

test('Diagnostics displays context bloat badges, saturation funnel, and 1-click Red->Green TDD verification', async ({ page }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-tdd-browser-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() });
  const pageErrors = [], consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes("Blocked script execution in 'about:blank'")) consoleErrors.push(msg.text()); });

  try {
    await app.listen();
    await page.goto(app.baseUrl);
    await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
    await page.getByLabel('Account', { exact: true }).fill('alice');
    await page.getByLabel('Password', { exact: true }).fill('local-demo');
    await page.getByRole('button', { name: 'Open workbench' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByLabel('Task instructions', { exact: true })).not.toHaveValue('');

    const taskId = await runTask(page);
    await expect(page.locator('#runtime-facts')).not.toContainText('Runtime uid');
    await expect(page.locator('#runtime-facts')).not.toContainText('OS isolation verified');
    await expect(page.locator('#runtime-facts')).toContainText('Active owners / limit');
    await expect(page.locator('#runtime-facts')).toContainText('Isolation');
    await page.getByRole('button', { name: 'Confirm & finish', exact: true }).click();
    await expect(page.getByTestId('task-status')).toHaveText('Completed');
    await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
    await expect(page.locator('#feedback-result')).toContainText('One review item is queued');

    const bloatedPayload = 'B'.repeat(17000);
    const spans = [
      { spanId: 'root', name: 'workflow', startMs: 1000, endMs: 2500, status: 'OK', attributes: { 'langfuse.observation.type': 'agent' } },
      { spanId: 'gen1', parentSpanId: 'root', name: 'generation', startMs: 1100, endMs: 1900, status: 'OK', attributes: { 'langfuse.observation.type': 'generation', 'latency.ttft_ms': 120, 'gen_ai.usage.input_tokens': 420, 'gen_ai.usage.cached_input_tokens': 100, 'gen_ai.usage.output_tokens': 210, 'gen_ai.response.finish_reasons': ['length'], 'langfuse.observation.output': 'Partial truncated reply' } },
      { spanId: 'tool1', parentSpanId: 'gen1', name: 'read_doc', startMs: 1200, endMs: 1400, status: 'OK', attributes: { 'langfuse.observation.type': 'tool', 'tool.payload_bytes': 20480, 'tool.fed_bytes': 16384, 'langfuse.observation.output': bloatedPayload } },
    ];
    await page.route('**/traces?threadId=*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: 'context-health-fixture',
        traces: [{ traceId: 'bloat-trace-1', stepIndex: 0, elapsedMs: 1500, queueWaitMs: 35, source: 'context-health-fixture', snapshot: { spans } }],
      }),
    }));

    await page.locator('#diagnostics-tab').click();
    await expect(page.locator('#trace-inspector')).toContainText('>16KB Context Bloat');
    await expect(page.locator('#trace-inspector')).toContainText('Truncated output');
    await expect(page.locator('#trace-inspector')).toContainText('TTFT: 120 ms');

    await page.getByTestId('lang-toggle').click();
    await expect(page.locator('#trace-inspector')).toContainText('上下文膨胀 >16KB');
    await expect(page.locator('#trace-inspector')).toContainText('输出已截断');
    await page.getByTestId('lang-toggle').click();

    await page.getByTestId('switch-user-admin').click();
    await expect(page.locator('#viewer-name')).toContainText('admin');

    await expect(page.getByTestId('triage-summary-card')).toBeVisible();
    await expect(page.locator('#saturation-progress-text')).toContainText('Convergent streak:');
    await expect(page.getByTestId('saturation-badge')).toBeVisible();

    // Verify queue sort defaults to priority (?sort=priority) and toggling to fifo requests /admin/queue without sort=priority.
    await expect(page.getByTestId('queue-sort')).toHaveValue('priority');
    const fifoReq = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/queue' && !new URL(res.url()).searchParams.has('sort'));
    await page.getByTestId('queue-sort').selectOption('fifo');
    expect((await fifoReq).status()).toBe(200);
    const priorityReq = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/queue' && new URL(res.url()).searchParams.get('sort') === 'priority');
    await page.getByTestId('queue-sort').selectOption('priority');
    expect((await priorityReq).status()).toBe(200);

    await expect(page.locator('#sampling-policy')).toContainText('10% per stratum');
    const sampleResp = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/triage/sample-green' && res.request().method() === 'POST');
    await page.getByTestId('sample-green-btn').click();
    expect((await sampleResp).status()).toBe(200);
    await expect(page.locator('#sample-green-result')).toContainText('Sampled');

    const queued = page.locator('.queue-item').filter({ hasText: taskId });
    await expect(queued).toHaveCount(1);
    await queued.click();
    await expect(page.getByTestId('ann-added-category')).toBeHidden();
    await expect(page.getByTestId('ann-modified-boundary')).toBeHidden();
    await page.getByLabel('Review mode', { exact: true }).selectOption('convergent');
    await expect(page.getByTestId('ann-added-category')).toBeVisible();
    await expect(page.getByTestId('ann-modified-boundary')).toBeVisible();
    await page.getByTestId('ann-added-category').check();
    await page.getByTestId('ann-modified-boundary').check();
    await page.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await page.getByRole('radio', { name: 'F2 · Tool/required-skill contract', exact: true }).check();
    await page.getByLabel('Open review note', { exact: true }).fill('Missing explicit acceptance token.');
    await page.getByLabel('Corrected output', { exact: true }).fill('# Final Brief\n\nIncludes UNIQUE_TDD_TOKEN_2026 and SHA-256 checks.');
    await page.getByLabel('Output must include', { exact: true }).fill('UNIQUE_TDD_TOKEN_2026');

    const saveResp = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/annotations' && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save regression case', exact: true }).click();
    const saved = await saveResp;
    expect(saved.status()).toBe(201);
    const submittedBody = JSON.parse(saved.request().postData());
    expect(submittedBody.addedNewCategory).toBe(true);
    expect(submittedBody.modifiedCategoryBoundary).toBe(true);
    const savedCaseId = (await saved.json()).case.id;
    await expect(page.locator('#saturation-progress-text')).toContainText('Convergent streak: 0 / 18');

    const verifyBtn = page.getByTestId('verify-tdd-btn');
    await expect(verifyBtn).toBeVisible();
    const tddResp = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/cases/verify-tdd' && res.request().method() === 'POST');
    await verifyBtn.click();
    const tddResult = await (await tddResp).json();
    expect(tddResult.caseId).toBe(savedCaseId);
    expect(tddResult.tddStatus).toBe('verified_red_green');
    await expect(page.locator('#last-tdd-result')).toContainText('verified_red_green');
    await expect(page.locator('#dataset-list')).toContainText('verified_red_green');
    await expect(page.locator(`[data-verify-case-id="${savedCaseId}"]`)).toHaveCount(2);

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Evaluation rollout card configures canary, halts in <1ms rollback, and runs fixture-only A/B simulation', async ({ page }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-rollout-browser-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() });
  const pageErrors = [], consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes("Blocked script execution in 'about:blank'")) consoleErrors.push(msg.text()); });

  try {
    await app.listen();
    await page.goto(app.baseUrl);
    await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
    await page.getByLabel('Account', { exact: true }).fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('local-demo');
    await page.getByRole('button', { name: 'Open workbench' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

    await page.locator('#eval-tab').click();
    const card = page.getByTestId('rollout-ab-card');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('pareto-source')).toContainText('fixture-demo');

    await page.locator('#rollout-mode').selectOption('canary');
    await page.locator('#rollout-weight').fill('25');
    await page.locator('#rollout-experiment').fill('exp-browser-canary');
    await page.locator('#rollout-stable').fill('doc-architect@1.0.0');
    await page.locator('#rollout-canary').fill('doc-architect@2.0.0');
    const saveRollout = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/rollout' && res.request().method() === 'POST');
    await page.getByTestId('rollout-save-btn').click();
    expect((await saveRollout).status()).toBe(200);
    await expect(page.getByTestId('rollout-mode-badge')).toHaveText('canary');
    await expect(page.locator('#rollout-facts')).toContainText('25%');

    const haltResp = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/rollout/rollback' && res.request().method() === 'POST');
    await page.getByTestId('rollout-halt-btn').click();
    const haltJson = await (await haltResp).json();
    expect(haltJson.rollbackEpoch).toBe(1);
    expect(haltJson.mode).toBe('off');
    await expect(page.getByTestId('rollout-mode-badge')).toHaveText('off');
    await expect(page.locator('#rollout-result')).toContainText('rollbackEpoch 1');
    await expect(page.locator('#rollout-result')).toContainText('ms');

    const simResp = page.waitForResponse((res) => new URL(res.url()).pathname === '/admin/ab-metrics/simulate' && res.request().method() === 'POST');
    await page.getByTestId('ab-simulate-btn').click();
    const simJson = await (await simResp).json();
    expect(simJson.evidence.provenance).toBe('fixture-analysis-only');
    expect(simJson.evidence.canPromote).toBe(false);

    const simBox = page.getByTestId('ab-sim-result');
    await expect(simBox).toContainText('fixture-analysis-only (canPromote: false)');
    await expect(simBox).toContainText('pValue');
    await expect(simBox).toContainText('Wilson 95% CI');
    await expect(simBox).toContainText('True Token ROI');

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('standalone blind review can resume a private draft and requires explicit confirmation',async({page})=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'blind-page-'));
  const provider=await createReplayProvider();
  const app=createApplication({dataDir,provider});
  try {
    await app.listen(0);
    const helpers=await import('../scripts/test-helpers.mjs');
    const a=await helpers.login(app.baseUrl);
    const taskId='blind-browser';
    const {threadId}=await helpers.startDemo(app.baseUrl,a.token,provider,taskId);
    await helpers.request(app.baseUrl,'/tasks/feedback',{token:a.token,method:'POST',body:{taskId,threadId,rating:'down',text:'PRIVATE-REASON'}});
    const requests=[];
    page.on('request',req=>requests.push(new URL(req.url()).pathname));
    await page.goto(app.baseUrl+'/review');
    await page.locator('#demo').click();
    await expect(page.locator('#conversation')).toContainText('500');
    await expect(page.locator('body')).not.toContainText('PRIVATE-REASON');
    expect(requests.some(p=>p.startsWith('/admin/'))).toBeFalsy();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
    await expect(page.locator('input:checked')).toHaveCount(0);
    await page.getByText('×　不通过',{exact:true}).click();
    await page.locator('#openNote').fill('Review this example');
    await page.locator('#primaryFailure').selectOption('F3');
    await page.locator('#correctedOutput').fill('Corrected example for the protocol check');
    await page.locator('#phrase').fill('500');
    await page.locator('#save').click();
    await expect(page.locator('#state')).toHaveText('草稿已保存');
    await page.reload();
    await expect(page.locator('#openNote')).toHaveValue('Review this example');
    await page.locator('#preview').click();
    await expect(page.locator('#summary')).toContainText('500');
    await page.locator('#edit').click();
    expect(requests).not.toContain('/reviews/confirm');
    await page.locator('#preview').click();
    await page.locator('#confirm').click();
    await expect(page.locator('#notice')).toContainText('已生成回归用例');
    await expect(page.locator('#empty')).toContainText('本轮审核已完成');
    await page.locator('#assetsTab').click();
    await expect(page.locator('#groups')).toContainText('待复核 1');
    await expect(page.locator('#groups button').last()).toBeDisabled();
    for (const id of ['regressions','candidates']) {
      const file=page.waitForEvent('download');
      await page.locator('#'+id).click();
      const payload=JSON.parse(await readFile(await (await file).path(),'utf8'));
      expect(payload.target).toBe(id==='candidates'?'calibration':'regression');
      expect(payload.eligibleForLive).toBeFalsy();
    }
  } finally { await app.close(); await provider.close?.(); await rm(dataDir,{recursive:true,force:true}); }
});

test('operations separates simulation from release, records rollback and blocks unsupported recovery', async ({ page }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-ops-browser-'));
  const app = createApplication({ dataDir, provider: createReplayProvider({ catalogue: loadVersionedCatalogue() }) });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  try {
    await app.listen();
    await page.goto(app.baseUrl + '/ops#release');
    await page.getByRole('button', { name: '进入本地演示' }).click();
    await page.getByRole('button', { name: '查看模拟计算' }).click();
    await expect(page.getByText('以下仅为合成样本，不参与放量。')).toBeVisible();
    await page.getByRole('button', { name: '进入影子试跑' }).click();
    await page.locator('#reason').fill('browser test');
    await page.locator('#confirm').click();
    await expect(page.getByRole('button', { name: '进入5% 灰度' })).toBeDisabled();
    await page.getByRole('button', { name: '紧急回滚' }).click();
    await page.locator('#reason').fill('browser test rollback');
    await page.locator('#confirm').click();
    await expect(page.getByText('该候选版本已被回滚锁定，请换用新版本。')).toBeVisible();
    await page.locator('a[href="#incidents"]').click();
    await page.getByRole('button', { name: '认领处置' }).click();
    await page.locator('#confirm').click();
    await expect(page.getByRole('button', { name: '确认恢复' })).toBeDisabled();
    await expect(page.getByText(/责任人 admin/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: '确认恢复' })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#logout').click();
    await expect(page.locator('#board')).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('acquisition pilots link simulation arms to chat, grounded judge evidence and trace events', async ({page}) => {
  const dataDir = await mkdtemp(path.join(tmpdir(),'eval-trace-pilot-'));
  const app = createApplication({dataDir, provider:createReplayProvider({catalogue:loadVersionedCatalogue()})});
  const errors = [];
  page.on('pageerror',err => errors.push(err.message));
  try {
    await app.listen();
    const run = {id:'test-run',stage:'ab_50_50',batch:3}, lead = {arm:'candidate',version:'0.4.2',
      platform:'douyin',traceId:'test',turns:1,intents:{},regressions:[],scenario:'student',attempts:1};
    const tally = {users:1,journeys:1,l1:1,decisions:1,passedTurns:1,warnings:0,judged:1,unavailable:0,pending:0,
      disagreements:0,comparable:0,joined:0,delivered:0,stopped:0,handedOff:0,timed:1,replied:1};
    await page.route('**/admin/ops/overview*',route => route.fulfill({json:{
      incidents:[],runs:[run],campaign:{id:run.id,version:lead.version,leads:[lead]},
      pilot:{experiment:'simulation-test',model:'fixture',stable:'0.4.1',candidate:'0.4.2',summary:tally, traffic:tally,
        batches:[{...run,runId:run.id,candidate:1,stable:0}],ab:{design:{baselineRate:0.45,mde:0.1},arms:[],required:392},
        stability:[],issues:[]}}}));
    await page.route('**/admin/ops/trace*',route => route.fulfill({json:{...lead,
      events:[{id:'event-2',kind:'agent.decided'}], messages:[{role:'user',text:'我想了解课程'},{role:'ai',text:'欢迎试听'}],
      steps:[],diagnostics:[{model:'fixture',criteria:[{id:'grounded-communication',score:1,reason:'相关',
        evidenceQuotes:['欢迎试听'],uncertainties:[],refs:['event-2']}]}]}}));
    await page.goto(app.baseUrl+'/ops#pilot');
    await page.locator('#demo').click();
    await expect(page.getByText('获客版本实验')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button',{name:/第 3 批/}).click();
    await page.getByRole('button',{name:'A 组'}).click();
    await expect(page.getByText('这个筛选条件下没有线索。')).toBeVisible();
    await page.getByRole('button',{name:'B 组'}).click();
    await page.getByRole('button',{name:/查看对话/}).click();
    await expect(page.locator('.chat.user')).toContainText('我想了解课程');
    await expect(page.locator('.chat.ai')).toContainText('欢迎试听');
    await page.locator('#traceNav').getByText('L2 初评').click();
    await expect(page.locator('blockquote')).toContainText('欢迎试听');
    await page.getByRole('button',{name:'定位 event-2'}).click();
    await expect(page.locator('.timeline li.active')).toContainText('完成决策');
    expect(errors).toEqual([]);
  } finally { await app.close(); await rm(dataDir,{recursive:true,force:true}); }
});

test('paired conversations preserve the selected trace, filters and both speakers',async ({page})=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'eval-trace-pair-'));
  const app=createApplication({dataDir,provider:createReplayProvider({catalogue:loadVersionedCatalogue()})});
  try {
    await app.listen();
    const pairs=['student','entrant'].map((scenario,i)=>({scenario,platform:'douyin',
      before:{trace:'old'+i,version:'0.4.1',opening:true,elapsed:[7100],l1:true,l2:true},
      after:{trace:'new'+i,version:'0.4.2',opening:false,elapsed:[3100],l1:!i,l2:null}}));
    await page.route('**/admin/ops/comparisons',route=>route.fulfill({json:{groups:[{before:'0.4.1',after:'0.4.2',pairs}]}}));
    await page.route('**/admin/ops/trace?*',route=>route.fulfill({json:{
      steps:[],messages:[{role:'user',text:'我想试听'},{role:'ai',text:new URL(route.request().url()).searchParams.get('id')}]
    }}));
    await page.goto(app.baseUrl+'/ops?pair=new1#compare');
    await page.locator('#demo').click();
    await expect(page.locator('.paired .chat.ai p')).toHaveText(['old1','new1']);
    await expect(page.locator('.paired .chat.user p')).toHaveText(['我想试听','我想试听']);
    await page.getByRole('button',{name:'上一位'}).click();
    await expect(page.locator('.paired .chat.ai p')).toHaveText(['old0','new0']);
    await page.getByLabel('筛选对话').selectOption({label:'L1 失败'});
    await expect(page.locator('.paired .chat.ai p')).toHaveText(['old1','new1']);
    await expect(page.getByRole('button',{name:'下一位'})).toBeDisabled();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  } finally {await app.close();await rm(dataDir,{recursive:true,force:true});}
});
