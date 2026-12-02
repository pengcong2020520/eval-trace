import path from 'node:path';
import { createServices } from '../data/services.mjs';
import { openPostgres } from '../data/postgres.mjs';
import { createLiveEvaluationRunner } from './live-evaluation.mjs';
import { nativeToolSpecs,createParentToolHandler } from './native-tools.mjs';
import { createNativeShadowExecutor } from '../rollout/native-shadow.mjs';
import { createLangfuseV4Transport } from '../flywheel/langfuse-v4.mjs';
import { loadGoModelMetadata } from '../runtime/go-metadata.mjs';
import { createApplication } from './application.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { createNativeProvider } from '../runtime/native-provider.mjs';
import { createObservability } from '../observability/bridge.mjs';

const dataDir = process.env.APP_DATA_DIR || path.resolve('.data');
const mode = process.env.APP_PROVIDER || 'replay';
if (!['replay', 'native'].includes(mode)) throw new Error('APP_PROVIDER must be replay or native');
let app;
let provider;
let goCapabilities=null;
let accounts = null;
if (mode === 'native') {
  const adminPassword = process.env.APP_ADMIN_PASSWORD;
  if (!adminPassword || adminPassword.length < 16 || adminPassword.length > 512) throw new Error('Native mode requires APP_ADMIN_PASSWORD of16..512 characters');
  accounts = [{ username: 'admin', role: 'admin', password: adminPassword }];
  if (process.env.AGENT_EVAL_RESET_SECRET) {
    const evalPassword = process.env.APP_EVAL_PASSWORD;
    if (!evalPassword || evalPassword.length < 16 || evalPassword.length > 512 || evalPassword === adminPassword) throw new Error('Fixed evaluation slots require a distinct APP_EVAL_PASSWORD of16..512 characters');
    for (let index = 1; index <= 4; index++) accounts.push({ username: `eval_slot_0${index}`, role: 'user', password: evalPassword });
  }
  const gatewayApiKey = process.env.AGENT_GATEWAY_KEY;
  const upstreamBaseUrl = process.env.AGENT_GATEWAY_URL;
  const model = process.env.CODEX_MODEL;
  if (!gatewayApiKey || !upstreamBaseUrl || !model) throw new Error('Native mode requires AGENT_GATEWAY_KEY, AGENT_GATEWAY_URL and CODEX_MODEL');
  const rateValues = [process.env.MODEL_INPUT_COST_PER_MILLION, process.env.MODEL_CACHED_INPUT_COST_PER_MILLION, process.env.MODEL_OUTPUT_COST_PER_MILLION].map(value => value?.trim() ? value : undefined);
  let pricing = null;
  if (rateValues.some((value) => value !== undefined)) {
    if (rateValues.some((value) => value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error('All three model rates must be finite nonnegative numbers');
    pricing = { inputPerMillion: Number(rateValues[0]), cachedInputPerMillion: Number(rateValues[1]), outputPerMillion: Number(rateValues[2]), currency: process.env.MODEL_PRICING_CURRENCY || 'CNY' };
    if (!['CNY', 'USD'].includes(pricing.currency)) throw new Error('MODEL_PRICING_CURRENCY must be CNY or USD');
  }
  const otelToken = process.env.OTEL_INGEST_TOKEN || null;
  const observability = createObservability({snapshotCapBytes:12000, endpoint: process.env.OTEL_TRACES_URL || null, headers: otelToken ? { authorization: `Bearer ${otelToken}` } : {}, secrets: [gatewayApiKey, ...(otelToken ? [otelToken] : [])] });
  goCapabilities=process.env.MODEL_BILLING_PROVIDER==='opencode-go' ? await loadGoModelMetadata({baseUrl:upstreamBaseUrl,parentKey:gatewayApiKey,model}) : null;
  provider = createNativeProvider({extraTools:nativeToolSpecs,onToolCall:createParentToolHandler(()=>app),supportsImages:goCapabilities?.supportsImages || false,modelMetadata:goCapabilities?.metadata || null,shadowOwnerId:process.env.SHADOW_OWNER_ID || null,dataDir, gatewayApiKey, upstreamBaseUrl, model, fastModel: process.env.CODEX_FAST_MODEL || null, billingProvider: process.env.MODEL_BILLING_PROVIDER || null, pricing, observability });
} else provider = await createReplayProvider();
let services=null;let databasePool=null;
if(process.env.APP_STORAGE==='postgres'){
  const databaseUrl=process.env.DATABASE_URL;
  if(!databaseUrl || !process.env.APP_PLATFORM_INSTANCE_ID)throw new Error('PostgreSQL mode requires an explicit restricted connection and instance identity');
  services=createServices({dataDir,instanceId:process.env.APP_PLATFORM_INSTANCE_ID,postgres:{pool:(databasePool=openPostgres(databaseUrl)),nodeId:'node-a',shardEpoch:1,controlEpoch:1}});
}
services ||= createServices({dataDir});
if(mode==='native' && process.env.SHADOW_OWNER_ID)services.shadow=createNativeShadowExecutor({provider,services,shadowOwnerId:process.env.SHADOW_OWNER_ID});
if(process.env.LANGFUSE_ANNOTATION_QUEUE_ID){
  const transport=createLangfuseV4Transport({baseUrl:process.env.LANGFUSE_BASE_URL || 'http://langfuse-web:3000',basicAuth:process.env.LANGFUSE_OTEL_BASIC_AUTH,observability:provider.observability,ingestUrl:process.env.OTEL_TRACES_URL,ingestToken:process.env.OTEL_INGEST_TOKEN,annotationQueueId:process.env.LANGFUSE_ANNOTATION_QUEUE_ID});
  const {OutboxWorker}=await import('../flywheel/outbox-worker.mjs');services.worker=new OutboxWorker({store:services.store,transport});services.annotationQueueId=process.env.LANGFUSE_ANNOTATION_QUEUE_ID;
}
const liveRunner=mode==='native'?createLiveEvaluationRunner({config:{
  app:{baseUrl:process.env.EVAL_APP_URL || 'http://127.0.0.1:4317',slotPassword:process.env.APP_EVAL_PASSWORD,resetSecret:process.env.AGENT_EVAL_RESET_SECRET},
  judge:{baseUrl:process.env.EVAL_JUDGE_URL || process.env.AGENT_GATEWAY_URL,apiKey:process.env.EVAL_JUDGE_API_KEY || process.env.AGENT_GATEWAY_KEY,model:process.env.EVAL_JUDGE_MODEL || process.env.CODEX_MODEL,modelRevision:process.env.EVAL_JUDGE_MODEL_REVISION || goCapabilities?.entry?.canonical_id,revisionPolicy:process.env.EVAL_JUDGE_REVISION_POLICY || (goCapabilities?'catalog-attested':'response-revision'),catalogBaseUrl:goCapabilities?process.env.AGENT_GATEWAY_URL:process.env.EVAL_JUDGE_CATALOG_BASE_URL,trustedGatewayBaseUrl:process.env.AGENT_GATEWAY_URL,billingProvider:process.env.MODEL_BILLING_PROVIDER},
  calibrationPath:process.env.APP_CALIBRATION_FILE,rubricPath:process.env.APP_RUBRIC_FILE,datasetPath:process.env.APP_LIVE_DATASET_FILE,baselinePath:process.env.APP_BASELINE_FILE,
  timeoutMs:Number(process.env.APP_EVAL_TRIAL_TIMEOUT_MS || 480000),
  baselineVariant:process.env.EVAL_BASELINE_VARIANT || provider.catalogue?.stable,candidateVariant:process.env.EVAL_CANDIDATE_VARIANT || provider.catalogue?.candidate
}}):null;
app = createApplication({ dataDir, provider, accounts, services, liveRunner,tokenLimit: Number(process.env.APP_TOKEN_LIMIT || 1000000), evalResetSecret: process.env.AGENT_EVAL_RESET_SECRET || null });
const port = Number(process.env.APP_PORT || 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('APP_PORT must be an integer between 0 and 65535');
await app.listen(port, process.env.APP_HOST || '127.0.0.1');
console.log(`Eval Trace ${mode} workbench: ${app.baseUrl}`);
if (mode === 'replay') console.log('Local demo accounts: alice / bob / admin; password: local-demo. No production sandbox is enabled.');
let stopping = false;
async function stop() { if (stopping) return; stopping = true;try{await app.close();}finally{await databasePool?.end();} }
process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
