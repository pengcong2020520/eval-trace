import { test, expect } from '@playwright/test';

async function signIn(page, username) {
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
async function newSession(page) {
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run task' })).toBeEnabled();
}
async function submit(page) {
  const response = page.waitForResponse((response) => new URL(response.url()).pathname === '/messages' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Run task' }).click();
  const result = await response;
  expect(result.ok()).toBeTruthy();
  return (await result.json()).taskId;
}

test('browser closes the replay → review → artifact → feedback → regression loop', async ({ page, context, baseURL }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signIn(page, 'alice');
  await newSession(page);
  await page.getByRole('button', { name: 'Example reference', exact: true }).click();
  await expect(page.locator('#attachment-list')).toContainText('review.md');
  const taskId = await submit(page);
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  await expect(page.locator('#current-reply')).toContainText('500');
  await expect(page.locator('#tool-history')).toContainText('spec-writer');
  await page.getByRole('button', { name: 'Revise outline', exact: true }).click();
  await expect(page.locator('#revision-count')).toContainText('1 of 10');
  await expect(page.getByTestId('task-status')).toHaveText('Waiting for review');
  await page.getByRole('button', { name: 'Confirm & finish', exact: true }).click();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.locator('#artifact-content')).toContainText('SHA-256');
  await expect(page.locator('#artifact-content')).toContainText('20MB');
  await expect(page.locator('#artifact-sha')).toHaveText(/^[a-f0-9]{64}$/);
  const originalHash = await page.locator('#artifact-sha').textContent();
  await page.reload();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.locator('#artifact-sha')).toHaveText(originalHash);
  await expect(page.locator('#artifact-content')).toContainText('500');
  await page.screenshot({ path: testInfo.outputPath('completed-workbench.png'), fullPage: true });
  await page.getByLabel('Feedback details', { exact: true }).fill('This example needs a clearer acceptance check.');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('One review item is queued');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  await expect(page.locator('#feedback-result')).toContainText('Feedback saved');

  const adminContext = await context.browser().newContext({ baseURL, viewport: page.viewportSize() });
  const admin = await adminContext.newPage();
  try {
    await signIn(admin, 'admin');
    await admin.getByRole('button', { name: 'Feedback & regression', exact: true }).click();
    const queued = admin.locator('.queue-item').filter({ hasText: taskId });
    await expect(queued).toHaveCount(1);
    await queued.click();
    const reviewNote = `<img src=x onerror="window.badcaseExecuted=true"> Require SHA-256 acceptance.`;
    await admin.getByLabel('Open review note', { exact: true }).fill(reviewNote);
    await admin.getByRole('radio', { name: 'Fail — needs a correction', exact: true }).check();
    await admin.getByLabel('Corrected output', { exact: true }).fill('Accept 500 files; deduplicate with SHA-256; leave the date policy unconfirmed.');
    await admin.getByLabel('Output must include', { exact: true }).fill('SHA-256');
    await admin.getByLabel('Required skill', { exact: true }).fill('spec-writer');
    await admin.getByRole('button', { name: 'Save regression case', exact: true }).click();
    await expect(admin.locator('#annotation-result')).toContainText('Regression case saved');
    await expect(admin.locator('#dataset-list')).toContainText(reviewNote);
    await expect(admin.locator('#dataset-list')).toContainText('mustInclude');
    expect(await admin.evaluate(() => window.badcaseExecuted)).toBeUndefined();
    await expect(admin.locator('#dataset-list img')).toHaveCount(0);
  } finally { await adminContext.close(); }
  expect(pageErrors).toEqual([]);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(fits).toBeTruthy();
});

test('unknown requests fail honestly and another account cannot access a session or artifact', async ({ page, request }) => {
  await signIn(page, 'bob');
  await newSession(page);
  await page.getByLabel('Task instructions', { exact: true }).fill('An unknown scenario with no matching protocol fixture.');
  await submit(page);
  await expect(page.getByTestId('task-status')).toHaveText('Failed');
  await expect(page.locator('#current-reply')).toContainText('REPLAY_TAPE_MISSING');
  await expect(page.locator('#artifact-list .artifact-item')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Feedback & regression', exact: true })).toBeHidden();

  const aliceLogin = await request.post('/auth/login', { data: { username: 'alice', password: 'local-demo' } });
  const aliceToken = (await aliceLogin.json()).token;
  const sessionResponse = await request.post('/sessions', { headers: { authorization: `Bearer ${aliceToken}` }, data: { name: 'Alice private session' } });
  const privateSession = (await sessionResponse.json()).id;
  const denied = await page.evaluate(async (threadId) => {
    const token = localStorage.getItem('eval-trace-token');
    const state = await fetch(`/state?threadId=${encodeURIComponent(threadId)}`, { headers: { authorization: `Bearer ${token}` } });
    const admin = await fetch('/admin/queue', { headers: { authorization: `Bearer ${token}` } });
    return { state: state.status, admin: admin.status };
  }, privateSession);
  expect(denied).toEqual({ state: 404, admin: 403 });
  await expect(page.locator('#session-list')).not.toContainText('Alice private session');
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(fits).toBeTruthy();
});
