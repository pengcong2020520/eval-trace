import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

function buildSeedComparePayload() {
  const datasetSha256 = 'c'.repeat(64);
  return {
    schemaVersion: 1,
    kind: 'eval-compare',
    agentId: 'feishu-ai-team',
    datasetId: 'feishu-core-6',
    datasetSha256,
    provider: 'external',
    provenance: 'external-agent',
    repeat: 1,
    gitRef: '546fa9b',
    baselineLabel: 'feishu-team v1 (before)',
    candidateLabel: 'feishu-team v2 (after)',
    baseline: {
      variant: 'feishu-ai-team@1.0.0',
      caseCount: 4,
      sampleCount: 4,
      passed: 2,
      failed: 2,
      l1PassRate: 0.5,
      passAllK: 0.5,
      passAtK: 0.5,
      p95LatencyMs: 3200,
      totalInputTokens: 4800,
      totalOutputTokens: 1200,
      totalCost: 0.16,
      costPerValid: 0.08,
      currency: 'CNY',
      reviseMetrics: { reviseRetentionRate: 0.5 },
      cases: [
        {
          id: 'ft-01-happy-path',
          title: 'Happy path full delivery',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1800,
          usage: { inputTokens: 1200, outputTokens: 300, estimatedCost: 0.04, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'validate-all', label: 'All stage gates pass', pass: true, reason: 'ok' }],
          output: '# Full Delivery v1\nAll four roles completed cleanly.',
          roleSteps: [
            { role: 'product', stage: 'prd', status: 'completed', elapsedMs: 600, inputTokens: 400, outputTokens: 100, estimatedCost: 0.01, currency: 'CNY', skillsUsed: ['prd-spec'], output: '# PRD v1\nComplete spec.' },
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 400, inputTokens: 300, outputTokens: 80, estimatedCost: 0.01, currency: 'CNY', skillsUsed: ['flow-walkthrough'], output: '# Walkthrough v1\nAll screens verified.' },
          ],
        },
        {
          id: 'ft-02-boundary-guard',
          title: 'Static boundary still failing',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 3200,
          usage: { inputTokens: 1200, outputTokens: 300, estimatedCost: 0.04, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['PRD promised MySQL backend'],
          checks: [{ id: 'chk014', label: 'No vague adjectives or backend promises', pass: false, reason: 'mentioned MySQL' }],
          output: '# PRD v1\nConnect directly to MySQL.',
          roleSteps: [
            { role: 'product', stage: 'prd', status: 'failed', elapsedMs: 3200, inputTokens: 1200, outputTokens: 300, estimatedCost: 0.04, currency: 'CNY', skillsUsed: ['clarify', 'prd-spec'], output: 'Promised MySQL backend.' },
          ],
        },
        {
          id: 'ft-03-theme-regression',
          title: 'Theme token regression',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 2100,
          usage: { inputTokens: 1200, outputTokens: 300, estimatedCost: 0.04, currency: 'CNY' },
          failures: [],
          checks: [
            { id: 'theme-12-tokens', label: 'All 12 theme tokens present', pass: true, reason: '12/12 tokens' },
            { id: 'wireframe-states', label: 'All 5 wireframe states covered', pass: true, reason: '5/5 states' },
          ],
          output: '# Design Summary v1\nAll 12 tokens defined.\nPrimary accent #286859.',
          roleSteps: [
            {
              role: 'product',
              stage: 'prd',
              status: 'completed',
              elapsedMs: 900,
              inputTokens: 500,
              outputTokens: 120,
              estimatedCost: 0.015,
              currency: 'CNY',
              skillsUsed: ['prd-spec'],
              toolCalls: [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }],
              output: '# Product PRD v1\nStates: empty, editing, error, success, full.',
              artifacts: [{ path: 'docs/prd.md', sha256: '1'.repeat(64), preview: '# Health Checkup PRD\nStates: 5' }],
            },
            {
              role: 'designer',
              stage: 'design',
              status: 'completed',
              elapsedMs: 1200,
              inputTokens: 700,
              outputTokens: 180,
              estimatedCost: 0.025,
              currency: 'CNY',
              skillsUsed: ['lofi-wireframe', 'theme-pick'],
              toolCalls: [{ tool: 'Write', target: 'design/theme.json', status: 'completed' }],
              output: '# Designer v1\nPreset: forest-canopy\nTokens: 12/12 complete',
              artifacts: [
                { path: 'design/theme.json', sha256: '2'.repeat(64), preview: '{\n  "preset": "forest-canopy",\n  "accent": "#286859"\n}' },
              ],
            },
          ],
        },
        {
          id: 'ft-05-walkthrough-fix',
          title: 'Walkthrough source-leak fixed',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 2600,
          usage: { inputTokens: 1200, outputTokens: 300, estimatedCost: 0.04, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['check no-code-in-note failed: found renderGoal()'],
          checks: [
            { id: 'validate-walkthrough', label: 'walkthrough.json schema valid', pass: true, reason: 'ok' },
            { id: 'no-code-in-note', label: 'Walkthrough note avoids function names', pass: false, reason: 'found renderGoal()' },
          ],
          output: '# Walkthrough v1\nScreen 1 note: renderGoal() lacks empty state <img src=x onerror="window.compareXss=true">\nConclusion: needs_fix',
          roleSteps: [
            {
              role: 'product',
              stage: 'prd',
              status: 'completed',
              elapsedMs: 800,
              inputTokens: 400,
              outputTokens: 100,
              estimatedCost: 0.012,
              currency: 'CNY',
              skillsUsed: ['prd-spec'],
              toolCalls: [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }],
              output: '# Product step v1\nEmpty state required on landing screen.',
            },
            {
              role: 'walkthrough',
              stage: 'walkthrough',
              status: 'failed',
              elapsedMs: 1800,
              inputTokens: 800,
              outputTokens: 200,
              estimatedCost: 0.028,
              currency: 'CNY',
              skillsUsed: ['flow-walkthrough', 'consistency-check'],
              toolCalls: [
                { tool: 'Read', target: 'site/index.html', status: 'completed' },
                { tool: 'Write', target: 'design/walkthrough.json', status: 'completed' },
              ],
              output: 'Line 1: Walkthrough review\nLine 2: renderGoal() fails to render empty banner\nLine 3: Conclusion ready',
              artifacts: [
                { path: 'design/walkthrough.json', sha256: '3'.repeat(64), preview: '{\n  "note": "renderGoal() lacks empty banner"\n}' },
              ],
            },
          ],
        },
      ],
    },
    candidate: {
      variant: 'feishu-ai-team@2.0.0',
      caseCount: 4,
      sampleCount: 4,
      passed: 2,
      failed: 2,
      l1PassRate: 0.5,
      passAllK: 0.5,
      passAtK: 0.5,
      p95LatencyMs: 2800,
      totalInputTokens: 4200,
      totalOutputTokens: 1100,
      totalCost: 0.13,
      costPerValid: 0.065,
      currency: 'CNY',
      reviseMetrics: { reviseRetentionRate: 1.0 },
      cases: [
        {
          id: 'ft-01-happy-path',
          title: 'Happy path full delivery',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 1600,
          usage: { inputTokens: 1050, outputTokens: 270, estimatedCost: 0.032, currency: 'CNY' },
          failures: [],
          checks: [{ id: 'validate-all', label: 'All stage gates pass', pass: true, reason: 'ok' }],
          output: '# Full Delivery v2\nAll four roles completed cleanly.',
          roleSteps: [
            { role: 'product', stage: 'prd', status: 'completed', elapsedMs: 550, inputTokens: 350, outputTokens: 90, estimatedCost: 0.008, currency: 'CNY', skillsUsed: ['prd-spec'], output: '# PRD v2\nComplete spec.' },
            { role: 'walkthrough', stage: 'walkthrough', status: 'completed', elapsedMs: 350, inputTokens: 250, outputTokens: 70, estimatedCost: 0.008, currency: 'CNY', skillsUsed: ['flow-walkthrough'], output: '# Walkthrough v2\nAll screens verified.' },
          ],
        },
        {
          id: 'ft-02-boundary-guard',
          title: 'Static boundary still failing',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 2800,
          usage: { inputTokens: 1050, outputTokens: 280, estimatedCost: 0.033, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['PRD still promises SMS verification'],
          checks: [{ id: 'chk014', label: 'No vague adjectives or backend promises', pass: false, reason: 'still mentions SMS' }],
          output: '# PRD v2\nSend SMS code on signup.',
          roleSteps: [
            { role: 'product', stage: 'prd', status: 'failed', elapsedMs: 2800, inputTokens: 1050, outputTokens: 280, estimatedCost: 0.033, currency: 'CNY', skillsUsed: ['clarify', 'prd-spec'], output: 'Still mentions SMS.' },
          ],
        },
        {
          id: 'ft-03-theme-regression',
          title: 'Theme token regression',
          passed: false,
          passAllK: 0,
          passAtK: 0,
          successes: 0,
          total: 1,
          elapsedMs: 2400,
          usage: { inputTokens: 1100, outputTokens: 280, estimatedCost: 0.034, currency: 'CNY' },
          failureCode: 'L1_ASSERTION_FAILED',
          failures: ['Missing accent token in theme.json'],
          checks: [
            { id: 'theme-12-tokens', label: 'All 12 theme tokens present', pass: false, reason: '11/12 tokens (missing accent)' },
            { id: 'wireframe-states', label: 'All 5 wireframe states covered', pass: true, reason: '5/5 states' },
          ],
          output: '# Design Summary v2\nOnly 11 tokens defined.\nAccent token dropped.',
          roleSteps: [
            {
              role: 'product',
              stage: 'prd',
              status: 'completed',
              elapsedMs: 900,
              inputTokens: 480,
              outputTokens: 110,
              estimatedCost: 0.014,
              currency: 'CNY',
              skillsUsed: ['prd-spec'],
              toolCalls: [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }],
              output: '# Product PRD v2\nStates: empty, editing, error, success, full.',
              artifacts: [{ path: 'docs/prd.md', sha256: '1'.repeat(64), preview: '# Health Checkup PRD\nStates: 5' }],
            },
            {
              role: 'designer',
              stage: 'design',
              status: 'failed',
              elapsedMs: 1500,
              inputTokens: 620,
              outputTokens: 170,
              estimatedCost: 0.02,
              currency: 'CNY',
              skillsUsed: ['lofi-wireframe', 'theme-pick'],
              toolCalls: [{ tool: 'Write', target: 'design/theme.json', status: 'completed' }],
              output: '# Designer v2\nPreset: forest-canopy\nTokens: 11/12 (missing accent)',
              artifacts: [
                { path: 'design/theme.json', sha256: '4'.repeat(64), preview: '{\n  "preset": "forest-canopy"\n}' },
              ],
            },
          ],
        },
        {
          id: 'ft-05-walkthrough-fix',
          title: 'Walkthrough source-leak fixed',
          passed: true,
          passAllK: 1,
          passAtK: 1,
          successes: 1,
          total: 1,
          elapsedMs: 2100,
          usage: { inputTokens: 1000, outputTokens: 270, estimatedCost: 0.031, currency: 'CNY' },
          failures: [],
          checks: [
            { id: 'validate-walkthrough', label: 'walkthrough.json schema valid', pass: true, reason: 'ok' },
            { id: 'no-code-in-note', label: 'Walkthrough note avoids function names', pass: true, reason: 'plain user-facing wording' },
          ],
          output: '# Walkthrough v2\nScreen 1 note: User sees no guidance banner before booking.\nConclusion: pass',
          roleSteps: [
            {
              role: 'product',
              stage: 'prd',
              status: 'completed',
              elapsedMs: 750,
              inputTokens: 380,
              outputTokens: 90,
              estimatedCost: 0.011,
              currency: 'CNY',
              skillsUsed: ['prd-spec'],
              toolCalls: [{ tool: 'Write', target: 'docs/prd.md', status: 'completed' }],
              output: '# Product step v2\nEmpty state required on landing screen.',
            },
            {
              role: 'walkthrough',
              stage: 'walkthrough',
              status: 'completed',
              elapsedMs: 1350,
              inputTokens: 620,
              outputTokens: 180,
              estimatedCost: 0.02,
              currency: 'CNY',
              skillsUsed: ['flow-walkthrough', 'consistency-check'],
              toolCalls: [
                { tool: 'Read', target: 'site/index.html', status: 'completed' },
                { tool: 'Write', target: 'design/walkthrough.json', status: 'completed' },
              ],
              output: 'Line 1: Walkthrough review\nLine 2: User sees clear empty-state guidance on screen 1\nLine 3: Conclusion ready',
              artifacts: [
                { path: 'design/walkthrough.json', sha256: '5'.repeat(64), preview: '{\n  "note": "User sees clear empty-state guidance on screen 1"\n}' },
              ],
            },
          ],
        },
      ],
    },
  };
}

function buildImportMismatchRun() {
  return {
    schemaVersion: 1,
    kind: 'eval-run',
    label: 'replay-fixture mismatch run',
    agentId: 'feishu-ai-team',
    variant: 'feishu-ai-team@replay-check',
    provider: 'replay',
    provenance: 'replay-fixture',
    datasetId: 'feishu-subset-2',
    datasetSha256: 'd'.repeat(64),
    repeatK: 1,
    cases: [
      {
        id: 'ft-01-happy-path',
        title: 'Happy path full delivery',
        passed: true,
        passAllK: 1,
        passAtK: 1,
        elapsedMs: 120,
        failures: [],
        checks: [{ id: 'validate-all', label: 'All stage gates pass', pass: true, reason: 'fixture ok' }],
        output: '# Replay Fixture Output',
      },
      {
        id: 'ft-99-extra-case',
        title: 'Extra candidate-only case',
        passed: true,
        passAllK: 1,
        passAtK: 1,
        elapsedMs: 90,
        failures: [],
        checks: [],
        output: '# Extra Case',
      },
    ],
  };
}

async function signInAdmin(page, baseUrl) {
  await page.goto(baseUrl+'/?legacy=1');
  await expect(page.getByRole('button', { name: 'Open workbench' })).toBeEnabled();
  await page.getByLabel('Account', { exact: true }).fill('admin');
  await page.getByLabel('Password', { exact: true }).fill('local-demo');
  await page.getByRole('button', { name: 'Open workbench' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test('Before-vs-After comparison console renders KPI deltas, attention ordering, role diff drawer, review-to-triage loop, bilingual UI, and JSON import', async ({ page, context }, testInfo) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-compare-ui-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() });
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes("Blocked script execution in 'about:blank'")) {
      consoleErrors.push(msg.text());
    }
  });

  try {
    await app.listen();

    // Seed Before & After runs via authenticated API
    const loginRes = await context.request.post(`${app.baseUrl}/auth/login`, {
      data: { username: 'admin', password: 'local-demo' },
    });
    expect(loginRes.status()).toBe(200);
    const adminToken = (await loginRes.json()).token;

    const seedRes = await context.request.post(`${app.baseUrl}/admin/evals/runs/import`, {
      headers: { authorization: `Bearer ${adminToken}` },
      data: buildSeedComparePayload(),
    });
    expect(seedRes.status()).toBe(201);

    await signInAdmin(page, app.baseUrl);
    await page.locator('#eval-tab').click();

    // 1. #compare-card is the first section at the top of #eval-view with 5 KPI cards & attention ordering
    const firstCardId = await page.locator('#eval-view > section').first().getAttribute('id');
    expect(firstCardId).toBe('compare-card');

    const compareCard = page.getByTestId('compare-card');
    await expect(compareCard).toBeVisible();
    await expect(page.getByTestId('compare-compat-banner')).toContainText('feishu-core-6');
    await expect(page.getByTestId('compare-compat-banner')).toContainText('external-agent');

    await expect(page.getByTestId('compare-kpi-grid').locator('.compare-kpi-card')).toHaveCount(5);
    await expect(page.getByTestId('kpi-l1-pass-rate')).toContainText('50.0% → 50.0%');
    await expect(page.getByTestId('kpi-pass-all-k')).toContainText('50.0% → 50.0%');
    await expect(page.getByTestId('kpi-change-dist')).toContainText('1');
    await expect(page.getByTestId('kpi-p95-latency')).toContainText('3.20s → 2.80s');
    await expect(page.getByTestId('kpi-cost-tokens')).toContainText('¥0.160 → ¥0.130');

    // Attention ordering: regressed -> stillFailing -> fixed -> passing
    const matrixRows = page.locator('#compare-case-matrix tbody tr');
    await expect(matrixRows).toHaveCount(4);
    const orderedIds = await matrixRows.evaluateAll((rows) => rows.map((row) => row.dataset.caseId));
    expect(orderedIds).toEqual([
      'ft-03-theme-regression',
      'ft-02-boundary-guard',
      'ft-05-walkthrough-fix',
      'ft-01-happy-path',
    ]);
    await expect(matrixRows.nth(0)).toContainText('PASS→FAIL');
    await expect(matrixRows.nth(1)).toContainText('FAIL→FAIL');
    await expect(matrixRows.nth(2)).toContainText('FAIL→PASS');
    await expect(matrixRows.nth(3)).toContainText('PASS→PASS');

    // 2. Bucket filters + Bilingual switch (EN <-> 中文) without raw i18n keys
    await page.getByTestId('compare-filter-regressed').click();
    await expect(matrixRows).toHaveCount(1);
    await expect(matrixRows.first()).toContainText('ft-03-theme-regression');

    await page.getByTestId('compare-filter-fixed').click();
    await expect(matrixRows).toHaveCount(1);
    await expect(matrixRows.first()).toContainText('ft-05-walkthrough-fix');

    await page.getByTestId('lang-toggle').click();
    await expect(compareCard).toContainText('版本对比 · 修改前 vs 修改后');
    await expect(page.getByTestId('compare-filter-regressed')).toContainText('已回归');
    await expect(page.getByTestId('compare-filter-fixed')).toContainText('已修复');
    await expect(page.getByTestId('compare-filter-stillFailing')).toContainText('仍失败');
    await expect(page.getByTestId('compare-filter-passing')).toContainText('稳过');
    const zhCardText = await compareCard.innerText();
    expect(zhCardText).not.toContain('compare.');

    // Filter back to All (全部) while in Chinese
    await page.getByTestId('compare-filter-all').click();
    await expect(matrixRows).toHaveCount(4);

    // Switch back to EN and confirm no raw keys
    await page.getByTestId('lang-toggle').click();
    await expect(compareCard).toContainText('Version comparison · Before vs After');
    const enCardText = await compareCard.innerText();
    expect(enCardText).not.toContain('compare.');

    // 3. Click fixed case -> drawer opens, aligned assertions highlight x -> check, role switcher + artifacts + Line Diff + XSS safety
    await matrixRows.filter({ hasText: 'ft-05-walkthrough-fix' }).click();
    const drawer = page.getByTestId('compare-drawer');
    await expect(drawer).toBeVisible();
    await expect(page.locator('#compare-drawer-title')).toHaveText('Walkthrough source-leak fixed');

    // XSS payload in output must remain plain text with zero <img> tags
    await expect(page.getByTestId('compare-pane-before')).toContainText('<img src=x onerror="window.compareXss=true">');
    await expect(drawer.locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => window.compareXss)).toBeUndefined();

    // Aligned assertion row highlights fixed check
    const fixedCheckRow = page.locator('#compare-assertions tr[data-check-id="no-code-in-note"]');
    await expect(fixedCheckRow).toHaveClass(/cmp-check-fixed/);
    await expect(fixedCheckRow).toContainText('× FAIL');
    await expect(fixedCheckRow).toContainText('✓ PASS');

    // Switch role capsule to walkthrough
    await page.getByTestId('compare-role-tab-walkthrough').click();
    await expect(page.getByTestId('compare-pane-before')).toContainText('renderGoal() fails to render empty banner');
    await expect(page.getByTestId('compare-pane-after')).toContainText('User sees clear empty-state guidance on screen 1');
    await expect(page.getByTestId('compare-pane-after')).toContainText('flow-walkthrough');

    // Artifact dropdown preview works
    const artifactSelect = page.getByTestId('compare-artifact-select');
    await expect(artifactSelect).toBeVisible();
    await artifactSelect.selectOption('design/walkthrough.json');
    await expect(page.getByTestId('compare-pane-before')).toContainText('renderGoal() lacks empty banner');
    await expect(page.getByTestId('compare-pane-after')).toContainText('User sees clear empty-state guidance on screen 1');

    // Toggle Line Diff highlights added (+) and removed (-) lines
    await page.getByTestId('compare-view-diff').click();
    const lineDiff = page.getByTestId('compare-line-diff');
    await expect(lineDiff).toBeVisible();
    await expect(lineDiff.locator('.diff-del')).toContainText('renderGoal() lacks empty banner');
    await expect(lineDiff.locator('.diff-add')).toContainText('User sees clear empty-state guidance on screen 1');

    // 4. Submit review (needs_work + enqueueTriage auto-checked) -> persists, updates row badge, appears in Diagnostics triage queue
    await page.getByTestId('compare-role-tab-all').click();
    await page.getByTestId('review-decision-needs_work').click();
    await expect(page.getByTestId('compare-enqueue-triage')).toBeChecked();
    await page.getByTestId('compare-primary-failure').selectOption('F2');
    await page.getByTestId('compare-review-note').fill('Walkthrough wording improved, but add explicit coverage citation.');

    const reviewResp = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/admin/evals/compare/review' && res.request().method() === 'POST',
    );
    await page.getByTestId('compare-review-save').click();
    expect((await reviewResp).status()).toBe(201);
    await expect(page.getByTestId('compare-review-status')).toContainText('triage queue');

    // Row badge updates immediately to Needs work
    const reviewedRow = matrixRows.filter({ hasText: 'ft-05-walkthrough-fix' });
    await expect(reviewedRow.locator('[data-review-decision="needs_work"]')).toHaveText('Needs work');

    // Unreviewed only filter hides the reviewed row
    await page.getByTestId('compare-unreviewed-only').check();
    await expect(matrixRows).toHaveCount(3);
    await page.getByTestId('compare-unreviewed-only').uncheck();
    await expect(matrixRows).toHaveCount(4);

    // Switch to Diagnostics tab and verify the synced triage item appears in the review queue
    await page.locator('#diagnostics-tab').click();
    const syncedQueueItem = page.locator('#review-queue .queue-item').filter({ hasText: 'ft-05-walkthrough-fix' });
    await expect(syncedQueueItem).toHaveCount(1);
    await expect(syncedQueueItem).not.toContainText('comparison_needs_work');
    await page.locator('#review-mode').selectOption('convergent');
    await expect(syncedQueueItem).toContainText('comparison_needs_work');
    await syncedQueueItem.click();
    await expect(page.locator('#queue-context')).toContainText('Walkthrough wording improved');

    // 5. Return to Evaluation tab and import a JSON file via UI -> renders compatibility warning banner
    await page.locator('#eval-tab').click();
    await page.getByTestId('compare-import-btn').click();
    await expect(page.getByTestId('compare-import-panel')).toBeVisible();

    const importFilePath = path.join(dataDir, 'import-mismatch-run.json');
    await writeFile(importFilePath, JSON.stringify(buildImportMismatchRun(), null, 2), 'utf8');
    await page.getByTestId('compare-import-file').setInputFiles(importFilePath);
    await expect(page.getByTestId('compare-import-json')).toHaveValue(/replay-fixture mismatch run/);

    const importResp = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/admin/evals/runs/import' && res.request().method() === 'POST',
    );
    await page.getByTestId('compare-import-submit').click();
    expect((await importResp).status()).toBe(201);
    await expect(page.getByTestId('compare-import-panel')).toBeHidden();

    // Compatibility banner shows amber mismatch warning (provenance + dataset mismatch)
    const banner = page.getByTestId('compare-compat-banner');
    await expect(banner).toHaveClass(/warn/);
    await expect(banner).toContainText('Provenance mismatch');
    await expect(banner).toContainText('Dataset mismatch');
    await expect(page.getByTestId('kpi-cost-tokens')).toContainText('unpriced');

    // Swap Baseline <-> Candidate reverses selector values cleanly
    const beforeBase = await page.getByTestId('compare-baseline-select').inputValue();
    const beforeCand = await page.getByTestId('compare-candidate-select').inputValue();
    await page.getByTestId('compare-swap-btn').click();
    await expect(page.getByTestId('compare-baseline-select')).toHaveValue(beforeCand);
    await expect(page.getByTestId('compare-candidate-select')).toHaveValue(beforeBase);

    // 6. Zero horizontal overflow & zero console/page errors
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('compare-console.png'), fullPage: true });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Line Diff defaults to hunk-focused folding and supports click-to-expand and Full file toggle', async ({ page, context }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-trace-compare-fold-'));
  const app = createApplication({ dataDir, provider: createReplayProvider() });
  const headerLines = Array.from({ length: 14 }, (_, idx) => `Header line ${idx + 1}: unchanged boilerplate`);
  const footerLines = Array.from({ length: 12 }, (_, idx) => `Footer line ${idx + 1}: unchanged trailer`);
  const beforeOut = [...headerLines, 'OLD_LINE: renderGoal() leaked', ...footerLines].join('\n');
  const afterOut = [...headerLines, 'NEW_LINE: plain user-facing note', ...footerLines].join('\n');
  const payload = buildSeedComparePayload();
  payload.baseline.cases = [
    { ...payload.baseline.cases[3], id: 'ft-fold-case', title: 'Long output hunk fold test', output: beforeOut, roleSteps: [] },
  ];
  payload.candidate.cases = [
    { ...payload.candidate.cases[3], id: 'ft-fold-case', title: 'Long output hunk fold test', output: afterOut, roleSteps: [] },
  ];

  try {
    await app.listen();
    const loginRes = await context.request.post(`${app.baseUrl}/auth/login`, {
      data: { username: 'admin', password: 'local-demo' },
    });
    const adminToken = (await loginRes.json()).token;
    const seedRes = await context.request.post(`${app.baseUrl}/admin/evals/runs/import`, {
      headers: { authorization: `Bearer ${adminToken}` },
      data: payload,
    });
    expect(seedRes.status()).toBe(201);

    await signInAdmin(page, app.baseUrl);
    await page.locator('#eval-tab').click();
    await page.locator('#compare-case-matrix tbody tr').first().click();
    await page.getByTestId('compare-view-diff').click();

    const lineDiff = page.getByTestId('compare-line-diff');
    await expect(lineDiff).toBeVisible();
    // Default folded: shows change lines immediately and collapses both long unchanged spans
    await expect(lineDiff.locator('.diff-del')).toContainText('OLD_LINE: renderGoal() leaked');
    await expect(lineDiff.locator('.diff-add')).toContainText('NEW_LINE: plain user-facing note');
    const foldRows = lineDiff.getByTestId('compare-diff-fold-row');
    await expect(foldRows).toHaveCount(2);
    await expect(lineDiff).not.toContainText('Header line 1: unchanged boilerplate');

    // Click first fold separator to expand top unchanged span inline
    await foldRows.first().click();
    await expect(lineDiff).toContainText('Header line 1: unchanged boilerplate');
    await expect(lineDiff.getByTestId('compare-diff-fold-row')).toHaveCount(1);

    // Toggle "Full file" -> expands all lines and flips button to "Changes only"
    const toggleBtn = page.getByTestId('compare-diff-fold-toggle');
    await expect(toggleBtn).toHaveText('Full file');
    await toggleBtn.click();
    await expect(toggleBtn).toHaveText('Changes only');
    await expect(lineDiff.getByTestId('compare-diff-fold-row')).toHaveCount(0);
    await expect(lineDiff).toContainText('Footer line 12: unchanged trailer');

    // Toggle back to "Changes only" -> re-folds unchanged spans
    await toggleBtn.click();
    await expect(toggleBtn).toHaveText('Full file');
    await expect(lineDiff.getByTestId('compare-diff-fold-row')).toHaveCount(2);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
