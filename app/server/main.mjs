import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadVersionedCatalogue } from '../agents/catalogue.mjs';
import { acquireApplicationLock } from './application-lock.mjs';
import { createLiveEvaluationRunner } from './live-evaluation.mjs';
import { liveEvaluationConfig } from './live-evaluation-config.mjs';
import { nativeToolSpecs, createParentToolHandler } from './native-tools.mjs';
import { createLangfuseV4Transport } from '../flywheel/langfuse-v4.mjs';
import { profileStore } from './tcm-profiles.mjs';
import { createStudio } from './tcm-studio.mjs';
import { openLibrary } from '../eval/acquisition/tcm/library.mjs';
import { createApplication } from './application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { createNativeProvider } from '../runtime/native-provider.mjs';
import { createExternalAdapter } from '../runtime/external-adapter.mjs';
import { createObservability } from '../observability/bridge.mjs';

const { values: cliArgs } = parseArgs({ options: { 'agent-dir': { type: 'string' } }, strict: true });
const agentDir = cliArgs['agent-dir'] || process.env.APP_AGENT_DIR || null;
const catalogue = agentDir ? loadVersionedCatalogue({ root: path.resolve(agentDir) }) : null;
const dataDir = process.env.APP_DATA_DIR || path.resolve('.data');
const gatewayReady = ['AGENT_GATEWAY_URL', 'AGENT_GATEWAY_KEY', 'CODEX_MODEL'].every((key) => Boolean(process.env[key]));
const mode = process.env.APP_PROVIDER || (gatewayReady ? 'native' : 'replay');
if (!['replay', 'native', 'external'].includes(mode)) throw new Error('APP_PROVIDER must be replay, native or external');
if (process.env.APP_STORAGE && process.env.APP_STORAGE !== 'sqlite') throw new Error('APP_STORAGE must be sqlite');
const host = process.env.APP_HOST || '127.0.0.1';
const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
const localLibrary=process.env.APP_TCM_LIBRARY;
if (localLibrary && !loopback) throw new Error('APP_TCM_LIBRARY requires a loopback host');
const adminPassword = process.env.APP_ADMIN_PASSWORD || null;
if (!loopback && (mode === 'native' || mode === 'external') && (!adminPassword || adminPassword.length < 16 || adminPassword.length > 512))
  throw new Error('Non-loopback APP_HOST requires APP_ADMIN_PASSWORD of 16..512 characters');
if (adminPassword && (adminPassword.length < 16 || adminPassword.length > 512 || adminPassword === 'local-demo'))
  throw new Error('APP_ADMIN_PASSWORD must contain 16..512 characters and differ from local-demo');
const reviewerPassword = process.env.APP_REVIEWER_PASSWORD || null;
if (reviewerPassword && (!adminPassword || reviewerPassword===adminPassword))
  throw new Error('Review access requires separate APP_ADMIN_PASSWORD and APP_REVIEWER_PASSWORD');
const accounts = adminPassword && (mode !== 'replay' || reviewerPassword || localLibrary) ? [{ username: 'admin', role: 'admin', password: adminPassword }] : null;
if (reviewerPassword) accounts.push({username:'reviewer',role:'reviewer',password:reviewerPassword});
const allowDemoAccounts = !accounts;
const applicationLock = acquireApplicationLock(dataDir);
let app, provider;
try {
  const otelToken = process.env.OTEL_INGEST_TOKEN || null;
  const observability = mode === 'replay' ? null : createObservability({ snapshotCapBytes: 12000,
    endpoint: process.env.OTEL_TRACES_URL || null, headers: otelToken ? { authorization: `Bearer ${otelToken}` } : {},
    secrets: [process.env.AGENT_GATEWAY_KEY, otelToken].filter(Boolean) });
  if (mode === 'native') {
    if (!gatewayReady) throw new Error('Native mode requires AGENT_GATEWAY_URL, AGENT_GATEWAY_KEY and CODEX_MODEL');
    const rates = ['MODEL_INPUT_COST_PER_MILLION', 'MODEL_CACHED_INPUT_COST_PER_MILLION', 'MODEL_OUTPUT_COST_PER_MILLION']
      .map((key) => process.env[key]?.trim() || null);
    let pricing = null;
    if (rates.some(Boolean)) {
      if (rates.some((value) => value === null || !Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error('All three model rates must be finite nonnegative numbers');
      pricing = { inputPerMillion: Number(rates[0]), cachedInputPerMillion: Number(rates[1]), outputPerMillion: Number(rates[2]),
        currency: process.env.MODEL_PRICING_CURRENCY || 'CNY' };
      if (!['CNY', 'USD'].includes(pricing.currency)) throw new Error('MODEL_PRICING_CURRENCY must be CNY or USD');
    }
    provider = createNativeProvider({ dataDir, gatewayApiKey: process.env.AGENT_GATEWAY_KEY,
      upstreamBaseUrl: process.env.AGENT_GATEWAY_URL, model: process.env.CODEX_MODEL,
      fastModel: process.env.CODEX_FAST_MODEL || null, pricing, observability, extraTools: nativeToolSpecs,
      onToolCall: createParentToolHandler(() => app), ...(catalogue ? { catalogue } : {}) });
  } else if (mode === 'external') {
    provider = createExternalAdapter({ url: process.env.EXTERNAL_AGENT_URL || null,
      command: process.env.EXTERNAL_AGENT_CMD || null, observability, ...(catalogue ? { catalogue } : {}) });
  } else provider = createReplayProvider(catalogue ? { catalogue, agentDir: path.resolve(agentDir) } : {});
  const transport = process.env.LANGFUSE_ANNOTATION_QUEUE_ID ? createLangfuseV4Transport({
    baseUrl: process.env.LANGFUSE_BASE_URL || 'http://127.0.0.1:3000',
    basicAuth: process.env.LANGFUSE_OTEL_BASIC_AUTH, observability: provider.observability,
    ingestUrl: process.env.OTEL_TRACES_URL, ingestToken: process.env.OTEL_INGEST_TOKEN,
    annotationQueueId: process.env.LANGFUSE_ANNOTATION_QUEUE_ID,
  }) : null;
  const liveRunner = mode === 'native' ? createLiveEvaluationRunner({ config: liveEvaluationConfig({ catalogue: provider.catalogue }) }) : null;
  app = createApplication({ studio:localLibrary ? createStudio(openLibrary(path.resolve(localLibrary)),undefined,profileStore(path.join(dataDir,'tcm-profiles.sqlite'))) : null, dataDir, applicationLock, provider, accounts, allowDemoAccounts, transport,
    annotationQueueId: process.env.LANGFUSE_ANNOTATION_QUEUE_ID || null, liveRunner,
    tokenLimit: Number(process.env.APP_TOKEN_LIMIT || 1000000) });
  const port = Number(process.env.APP_PORT || 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('APP_PORT must be an integer between 0 and 65535');
  await app.listen(port, host);
  console.log(`Eval Trace ${mode} workbench: ${app.baseUrl}`);
  if (allowDemoAccounts) console.log('Local demo accounts: alice / bob / admin; password: local-demo.');
  let stopping = false;
  async function stop() { if (stopping) return; stopping = true; await app.close(); }
  process.on('SIGINT', () => { void stop(); });
  process.on('SIGTERM', () => { void stop(); });
} catch (error) {
  const cleanup = app ? [() => app.close()] : [() => provider?.close?.()];
  try { await Promise.allSettled(cleanup.map((close) => Promise.resolve().then(close))); }
  finally { applicationLock.release(); }
  throw error;
}
