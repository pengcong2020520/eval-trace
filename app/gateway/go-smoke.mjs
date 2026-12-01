import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createGoProxy } from './go-proxy.mjs';

function fail(code) { throw Object.assign(new Error(code), { code }); }
function nonnegative(value, integer = false) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && (!integer || Number.isSafeInteger(value)); }
export function sanitizeGoReceipt(body, { model, secrets = [] } = {}) {
  if (body?.status !== 'completed' || body.model !== model || typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(body.id) || secrets.some((secret) => body.id.includes(secret))) fail('GO_LIVE_COMPLETION_INVALID');
  const usage = body.usage;
  if (!usage || !nonnegative(usage.input_tokens, true) || !nonnegative(usage.output_tokens, true) || !nonnegative(usage.total_tokens, true) || usage.total_tokens !== usage.input_tokens + usage.output_tokens) fail('GO_LIVE_USAGE_INVALID');
  if (usage.opencode?.billing_source !== 'go' || !nonnegative(usage.cost) || !nonnegative(usage.opencode.list_cost) || !nonnegative(usage.opencode.allowance)) fail('GO_LIVE_BILLING_INVALID');
  return { status: 'passed', apiId: body.id, model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens, billingSource: 'go', cashCostUsd: usage.cost, listCostUsd: usage.opencode.list_cost, reportedAllowance: usage.opencode.allowance, allowanceUnit: 'provider-defined', subscriptionAllocationUsd: null, providerRevision: null };
}
export async function runGoSmoke({ apiKey, model = 'deepseek-v4.1-flash', upstreamBaseUrl = 'https://opencode.ai/inference/go/openai/v1', fetchImpl = globalThis.fetch, allowLoopbackForTests = false } = {}) {
  const parentKey = randomBytes(32).toString('hex');
  const proxy = createGoProxy({ apiKey, parentKey, model, upstreamBaseUrl, fetchImpl, allowLoopbackForTests, timeoutMs: 60000 });
  try {
    await proxy.listen();
    const session = createHash('sha256').update(`go-coding-smoke:${randomUUID()}`).digest('hex');
    const response = await fetch(proxy.baseUrl + '/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${parentKey}`, 'x-opencode-session': session, 'content-type': 'application/json' },
      body: JSON.stringify({ model, instructions: 'You are a coding assistant verifying an Agent harness model gateway. Return only the requested minimal code.', input: 'Write a JavaScript function add(a, b) that returns a + b. No explanation.', max_output_tokens: 512, stream: false }), signal: AbortSignal.timeout(70000) });
    if (!response.ok) fail(`GO_LIVE_HTTP_${response.status}`);
    // The model's prompt/output and any error body are intentionally absent from the receipt.
    const body = await response.json();
    return sanitizeGoReceipt(body, { model, secrets: [apiKey, parentKey] });
  } finally { await proxy.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let receipt;
  try {
    receipt = await runGoSmoke({ apiKey: process.env.OPENCODE_API_KEY, model: process.env.CODEX_MODEL || 'deepseek-v4.1-flash', upstreamBaseUrl: process.env.OPENCODE_GO_URL || 'https://opencode.ai/inference/go/openai/v1' });
  } catch (error) {
    receipt = { status: 'failed', code: /^GO_[A-Z0-9_]{1,76}$/.test(error.code || '') ? error.code : 'GO_LIVE_PROBE_FAILED' };
    process.exitCode = 1;
  }
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/go-gateway-live.json', JSON.stringify({ source: 'live-go-coding-gateway-probe', checkedAt: new Date().toISOString(), ...receipt }, null, 2) + '\n');
  console.log(JSON.stringify(receipt));
}
