import assert from 'node:assert/strict';
import { withApplication, login, request, startDemo, waitForTask } from './test-helpers.mjs';

await withApplication(async ({ baseUrl, provider }) => {
  const health = await request(baseUrl, '/health');
  assert.equal(health.mode, 'replay');
  const { token } = await login(baseUrl);
  const { threadId } = await startDemo(baseUrl, token, provider, 'smoke-task');
  await request(baseUrl, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId: 'smoke-task' }, status: 202 });
  await waitForTask(baseUrl, token, threadId, 'smoke-task', 'completed');
  const { entries } = await request(baseUrl, '/workspace?path=outputs', { token });
  assert.ok(entries.length > 0);
  console.log('SMOKE PASS: health -> login -> waiting -> confirm -> artifact');
});
