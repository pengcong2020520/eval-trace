import { mkdtempSync, realpathSync, mkdirSync, cpSync, symlinkSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_MODEL, FREE_MODEL } from './models.mjs';
import { createGoProxy } from './opencode-go.mjs';
import { createHarnessClient } from './harness-client.mjs';

const execute = promisify(execFile);
const port = async () => { const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening'); const value = server.address().port; await new Promise(resolve => server.close(resolve)); return value; };
const importAt = (root, relative) => import(pathToFileURL(path.join(root, relative)).href);

/** 只启动专用本机测试依赖；不连接已有数据库或部署，不读取其配置。 */
export async function startLocalDependencies() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'acquisition-data-')));
  const pgPort = await port(), redisPort = await port(); let started = false, redis;
  async function close() {
    if (redis && redis.exitCode === null) { const stopped = once(redis, 'close'); redis.kill('SIGTERM'); await stopped; }
    if (started) await execute('pg_ctl', ['-D', path.join(root, 'postgres'), '-m', 'fast', '-w', 'stop']);
    rmSync(root, { recursive: true, force: true });
  }
  try {
    await execute('initdb', ['-D', path.join(root, 'postgres'), '-U', 'acquisition_test', '--auth=trust', '--no-locale', '--encoding=UTF8']);
    // 与上游 test-data 的 PGOPTIONS 一致，仅此临时数据库使用运维模式；不把本次运行声明为集群任期验收。
    await execute('pg_ctl', ['-D', path.join(root, 'postgres'), '-l', path.join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${pgPort} -k ${root} -c app.maintenance=on`, '-w', 'start']); started = true;
    redis = spawn('redis-server', ['--bind', '127.0.0.1', '--port', String(redisPort), '--save', '', '--appendonly', 'no', '--dir', root], { stdio: 'ignore' });
    let startupError; redis.once('error', error => { startupError = error; });
    const deadline = Date.now() + 5000;
    while (true) {
      if (startupError || redis.exitCode !== null) throw new Error('ACQUISITION_REDIS_START_FAILED');
      try { const socket = net.connect(redisPort, '127.0.0.1'); await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); }).finally(() => socket.destroy()); break; } catch {}
      if (Date.now() > deadline) throw new Error('ACQUISITION_REDIS_START_TIMEOUT');
      await delay(50);
    }
    return { databaseUrl: `postgresql://acquisition_test@127.0.0.1:${pgPort}/postgres`, redisUrl: `redis://127.0.0.1:${redisPort}`, close };
  } catch (error) { await close(); throw error; }
}

/** 实际生产 startAgentServer + 实际账号/PG/Redis/锁定 Codex；开发模式不声明 Linux UID 验收。 */
export async function startLocalTarget({ harnessRoot, agentPackageRoot = path.join(harnessRoot, 'agents/lead-acquisition'), dependencies, apiKey, label, model = DEFAULT_MODEL }) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'acquisition-target-')));
  const alias = 'opencode/' + model;
  const parentKey = 'sk-bf-' + randomBytes(32).toString('hex'), sessionHash = createHash('sha256').update(root).digest('hex');
  const username = 'acquisition-eval', password = randomBytes(24).toString('hex');
  const timings = [];
  let app, proxy, client, metadata;
  async function close() {
    try { await client?.logout(); } catch {}
    try { await app?.close(); } finally { await proxy?.close(); rmSync(root, { recursive: true, force: true }); }
  }
  try {
    for (const name of ['server', 'shared', 'client', 'config', 'web']) cpSync(path.join(harnessRoot, name), path.join(root, name), { recursive: true });
    mkdirSync(path.join(root, 'agents'), { recursive: true });
    cpSync(agentPackageRoot, path.join(root, 'agents/lead-acquisition'), { recursive: true });
    symlinkSync(path.join(harnessRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    for (const name of ['inputs', 'outputs']) mkdirSync(path.join(root, 'workspace', name), { recursive: true });
    writeFileSync(path.join(root, 'config/runtime/project.json'), JSON.stringify({ agentDefinition: 'agents/lead-acquisition/agent.json' }));
    writeFileSync(path.join(root, 'config/models.json'), JSON.stringify({ schemaVersion: 1, routes: { chat: [alias] },
      providers: { opencode: { type: 'openai', keyEnv: 'OPENCODE_API_KEY' } },
      models: { [alias]: { purposes: ['chat'], displayName: model === FREE_MODEL ? 'OpenCode Go SubQ Savant 1.4 Free' : 'OpenCode Go DeepSeek V4.1 Flash', contextWindow: 128000, inputModalities: ['text'] } } }));
    // 仅在可信的出站边界把本地服务商/模型名转换为 Go 目录中的实际 ID，响应字节保持原样。
    proxy = createGoProxy({ apiKey, parentKey, onTiming: span => timings.push(span), model: alias, timeoutMs: 180000, maxConcurrent: 1,
      fetchImpl: (url, options) => {
        const body = JSON.parse(options.body);
        if (body.model !== alias || !url.startsWith('https://opencode.ai/inference/go/openai/v1/')) throw new Error('ACQUISITION_MODEL_ROUTE_INVALID');
        return fetch(url, { ...options, body: JSON.stringify({ ...body, model }) });
      } });
    await proxy.listen();
    const [{ loadServerConfig }, database, { AccountStore }, { initializeAccounts }, { startAgentServer }] = await Promise.all([
      importAt(harnessRoot, 'server/modules/config/index.mjs'), importAt(harnessRoot, 'server/modules/data/database.mjs'),
      importAt(harnessRoot, 'server/modules/accounts/store.mjs'), importAt(harnessRoot, 'server/modules/accounts/admin.mjs'), importAt(harnessRoot, 'server/main.mjs')]);
    const config = loadServerConfig(root, { PATH: process.env.PATH, LANG: 'C.UTF-8', AGENT_GATEWAY_KEY: parentKey, AGENT_GATEWAY_URL: proxy.baseUrl + '/v1', AGENT_ENABLED_PROVIDERS: 'opencode', CODEX_MODEL: alias,
      CODEX_MODEL_CATALOG_ENABLED: 'true', CODEX_MODEL_CONTEXT_WINDOW: '128000', AGENT_MEMORY_ENABLED: 'false', AGENT_WEB_SEARCH: 'off',
      DATABASE_URL: dependencies.databaseUrl, REDIS_URL: dependencies.redisUrl, AGENT_TURN_TIMEOUT_MS: '180000', DEMO_TIMEOUT_MS: '180000' });
    config.port = 0;
    config.launch.args.push('-c', `model_providers.project_api.http_headers={"x-opencode-session"="${sessionHash}","user-agent"="eval-trace/0.2.0"}`);
    const pool = await database.openDatabase(dependencies.databaseUrl, { maintenance: true });
    try {
      await database.migrate(pool); const scope = database.identity(root);
      await initializeAccounts(new AccountStore(pool, scope.instanceId), { ownerId: scope.ownerId, username, password, workspace: path.join(root, 'workspace') });
      metadata = { label, instanceId: scope.instanceId, agentVersion: JSON.parse(readFileSync(path.join(root, 'agents/lead-acquisition/agent.json'))).agent.version, nativeEngine: 'Codex 0.154.0', runtime: 'actual-learn-codex-harness', isolation: 'fresh-local-project-and-account; macOS development mode without Linux UID attestation', databaseMode: 'dedicated ephemeral PostgreSQL maintenance mode; not cluster/HA acceptance', declaredModel: alias, upstreamModel: model, providerSession: sessionHash };
    } finally { await pool.end(); }
    app = await startAgentServer({ config, log() {} });
    client = createHarnessClient({ baseUrl: app.url, username, password }); await client.login();
    return { client, metadata, timings, modelRequestCount: () => proxy.stats().requests, close };
  } catch (error) { await close(); throw error; }
}
