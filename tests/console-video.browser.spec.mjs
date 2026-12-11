import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ids = ['cut-a', 'cut-b', 'cut-c'];

async function mediaFixture(dir, index) {
  const mp4Path = path.join(dir, `testsrc-${index}.mp4`);
  const coverPath = path.join(dir, `testsrc-${index}.png`);
  const video = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=128x224:rate=15:duration=2', '-vf', `hue=h=${index * 37}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', mp4Path], { encoding: 'utf8' });
  expect(video.status, video.stderr || video.error?.message).toBe(0);
  const cover = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', mp4Path,
    '-frames:v', '1', '-y', coverPath], { encoding: 'utf8' });
  expect(cover.status, cover.stderr || cover.error?.message).toBe(0);
  return { mp4: await readFile(mp4Path), cover: await readFile(coverPath) };
}

function manifest(runId, media, after) {
  return {
    schemaVersion: 'real-video-run/v1', runId, caseId: 'testsrc-case', provenance: 'protocol-fixture',
    agent: { id: 'test-agent', version: after ? 'v2' : 'v1' }, pack: { id: 'test-pack', version: after ? 'v2' : 'v1' },
    models: [{ role: 'editor', id: 'fixture/testsrc', revision: 'v1' }],
    sources: [{ sha256: 'a'.repeat(64), rightsDecision: 'approved', privacyDecision: 'not-required' }],
    variants: ids.map((variantId, i) => {
      const { mp4, cover } = media[i];
      return {
        variantId,
        edlSummary: { durationSec: 2, clipCount: i + 1, summary: `Synthetic testsrc cut ${i + 1}.` },
        artifacts: {
          mp4: { id: `artifacts/${variantId}.mp4`, sha256: sha(mp4), bytes: mp4.length,
            mime: 'video/mp4', durationSec: 2, width: 128, height: 224 },
          cover: { id: `artifacts/${variantId}.png`, sha256: sha(cover), bytes: cover.length,
            mime: 'image/png', width: 128, height: 224 },
        },
        qc: [{ id: 'duration', rawValue: 2, unit: 'seconds', verdict: after && i === 1 ? 'BLOCK' : 'PASS' }],
        cost: { amount: 0.01 * (i + 1), currency: 'USD', cost_source: 'configured_rate' },
      };
    }),
  };
}

test('six imported testsrc MP4s play, seek, score blind, and reload with labels revealed', async ({ page, context }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-video-console-'));
  const app = createApplication({ dataDir, provider: createReplayProvider(), evaluationJobs: null });
  const pageErrors = [];
  const rangeRequests = [];
  const blindResponses = [];
  const labelledRequestsDuringBlind = [];
  let watchingBlind = false;
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (request.url().includes('/admin/evals/video-play/') && request.headers().range) rangeRequests.push(request.headers().range);
    if (watchingBlind && /\/admin\/evals\/(?:runs|compare(?:\/case)?)(?:\?|$)/.test(request.url())) labelledRequestsDuringBlind.push(request.url());
  });
  page.on('response', (response) => {
    if (watchingBlind && /\/admin\/evals(?:\/|\?|$)/.test(response.url()) &&
        response.headers()['content-type']?.includes('application/json')) blindResponses.push(response.text());
  });
  try {
    await app.listen();
    const login = await context.request.post(`${app.baseUrl}/auth/login`, {
      data: { username: 'admin', password: 'local-demo' },
    });
    expect(login.status()).toBe(200);
    const token = (await login.json()).token;
    const auth = { authorization: `Bearer ${token}` };
    const beforeMedia = [], afterMedia = [];
    for (let i = 0; i < 3; i++) beforeMedia.push(await mediaFixture(dataDir, i + 1));
    for (let i = 0; i < 3; i++) afterMedia.push(await mediaFixture(dataDir, i + 4));
    for (const { mp4, cover } of [...beforeMedia, ...afterMedia]) {
      for (const [bytes, mime] of [[mp4, 'video/mp4'], [cover, 'image/png']]) {
        const uploaded = await context.request.put(`${app.baseUrl}/admin/evals/video-media/staging/${sha(bytes)}`, {
          data: bytes, headers: { ...auth, 'content-type': mime },
        });
        expect(uploaded.status(), await uploaded.text()).toBe(201);
      }
    }
    for (const body of [manifest('testsrc-before', beforeMedia, false), manifest('testsrc-after', afterMedia, true)]) {
      const imported = await context.request.post(`${app.baseUrl}/admin/evals/video-runs/import`, { data: body, headers: auth });
      expect(imported.status(), await imported.text()).toBe(201);
    }

    await page.goto(app.baseUrl);
    await page.getByLabel('Account', { exact: true }).fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('local-demo');
    await page.getByRole('button', { name: 'Open workbench' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.locator('#eval-tab').click();
    await page.getByTestId('compare-baseline-select').selectOption('testsrc-before');
    await page.getByTestId('compare-candidate-select').selectOption('testsrc-after');
    await expect(page.locator('#compare-case-matrix tbody tr')).toHaveCount(1);
    await page.getByTestId('compare-blind-next').check();
    watchingBlind = true;
    await page.locator('#compare-case-matrix tbody tr').click();
    await expect(page.getByTestId('compare-blind-shell')).toBeVisible();
    await expect(page.getByTestId('blind-variant-cut-a')).toBeVisible();
    await expect(page.getByTestId('compare-blind-shell')).toContainText('0/6');
    await expect(page.getByTestId('blind-reveal')).toBeDisabled();
    expect(await page.locator('#compare-baseline-select, #compare-candidate-select, #compare-review-form, #compare-case-matrix, #compare-drawer-badge').count()).toBe(0);
    await page.getByTestId('lang-toggle').click();
    await expect(page.getByTestId('compare-blind-shell')).toContainText('视频盲评');
    await page.getByTestId('lang-toggle').click();
    await expect(page.getByTestId('compare-blind-shell')).toContainText('Blind video review');
    const blindMarkup = await page.locator('#eval-view').evaluate((node) => node.outerHTML.replaceAll(/\/admin\/evals\/video-play\/[A-Za-z0-9_-]+/g, 'MEDIA'));
    expect(blindMarkup).not.toMatch(/testsrc-before|testsrc-after|baseline|candidate|before|after|runId|cmp-row-|review-decision-/i);

    const player = page.getByTestId('blind-player-A-cut-a');
    await expect(player).toHaveAttribute('src', /\/admin\/evals\/video-play\//);
    await player.evaluate(async (video) => {
      if (video.readyState < 1) await new Promise((resolve, reject) => {
        video.addEventListener('loadedmetadata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('Video failed to load')), { once: true });
      });
      video.muted = true;
      await video.play();
      await new Promise((resolve) => setTimeout(resolve, 200));
      video.pause();
      video.currentTime = 1.2;
      await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
    });
    expect(await player.evaluate((video) => video.currentTime)).toBeGreaterThan(1);
    expect(rangeRequests.length).toBeGreaterThan(0);

    for (const side of ['A', 'B']) for (const variantId of ids) {
      await page.getByTestId(`blind-score-value-${side}-${variantId}`).selectOption('4');
      await page.getByTestId(`blind-comment-${side}-${variantId}`).fill(
        side === 'A' && variantId === 'cut-a' ? '<img src=x onerror="window.scoreXss=true"> clear hook' : `${side} ${variantId} cut`,
      );
      await page.getByTestId(`blind-save-${side}-${variantId}`).click();
      await expect(page.getByTestId(`blind-receipt-${side}-${variantId}`)).toContainText('Saved by admin');
      if (side !== 'B' || variantId !== 'cut-c') await expect(page.getByTestId('blind-reveal')).toBeDisabled();
      if (side === 'A' && variantId === 'cut-b') {
        await page.reload();
        await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
        await page.locator('#eval-tab').click();
        await expect(page.getByTestId('compare-blind-shell')).toContainText('2/6');
        await expect(page.getByTestId('blind-receipt-A-cut-a')).toContainText('Saved by admin');
        expect(await page.locator('#compare-baseline-select, #compare-candidate-select, #compare-case-matrix').count()).toBe(0);
      }
    }
    await expect(page.getByTestId('compare-blind-shell')).toContainText('6/6');
    await expect(page.getByTestId('blind-reveal')).toBeEnabled();
    const completedBlindMarkup = await page.locator('#eval-view').evaluate((node) => node.outerHTML.replaceAll(/\/admin\/evals\/video-play\/[A-Za-z0-9_-]+/g, 'MEDIA'));
    expect(completedBlindMarkup).not.toMatch(/testsrc-before|testsrc-after|baseline|candidate|before|after|runId|cmp-row-|review-decision-/i);
    const responses = await Promise.all(blindResponses);
    expect(responses.length).toBeGreaterThan(7);
    for (const response of responses) expect(response).not.toMatch(/testsrc-before|testsrc-after|baselineRun|candidateRun|before|after|artifactSha256|runId|cost_source|verdict|bucket/i);
    expect(labelledRequestsDuringBlind).toEqual([]);
    expect(await page.evaluate(() => window.scoreXss)).toBeUndefined();
    watchingBlind = false;
    await page.getByTestId('blind-reveal').click();
    await expect(page.getByTestId('compare-baseline-select')).toBeVisible();
    await expect(page.locator('#eval-runs')).not.toBeEmpty();
    await expect(page.getByTestId('compare-video-summary-before')).toContainText('scored 3/3');
    await expect(page.getByTestId('compare-video-summary-after')).toContainText('scored 3/3');
    await expect(page.getByTestId('compare-video-summary-after')).toContainText('QC BLOCK 1');
    await expect(page.getByTestId('compare-video-pane-before-cut-a')).toContainText('Synthetic testsrc cut 1.');
    await expect(page.getByTestId('compare-video-pane-before-cut-a')).toContainText('configured_rate');
    const detail = await context.request.get(`${app.baseUrl}/admin/evals/compare/case?baselineRunId=testsrc-before&candidateRunId=testsrc-after&caseId=testsrc-case`, { headers: auth });
    expect(detail.status()).toBe(200);
    expect((await detail.json()).videoScores.map((item) => item.blind)).toEqual(Array(6).fill(true));

    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.locator('#eval-tab').click();
    await page.getByTestId('compare-baseline-select').selectOption('testsrc-before');
    await page.getByTestId('compare-candidate-select').selectOption('testsrc-after');
    await expect(page.locator('#compare-case-matrix tbody tr')).toHaveCount(1);
    await page.locator('#compare-case-matrix tbody tr').click();
    await expect(page.getByTestId('compare-video-receipt-before-cut-a')).toContainText('Saved by admin');
    const savedComments = await Promise.all(['before', 'after'].map((side) =>
      page.getByTestId(`compare-video-comment-${side}-cut-a`).inputValue()));
    expect(savedComments.some((comment) => comment.includes('clear hook'))).toBe(true);
    await expect(page.getByTestId('compare-video-summary-before')).toContainText('Before');
    await expect(page.getByTestId('compare-video-summary-after')).toContainText('After');
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
