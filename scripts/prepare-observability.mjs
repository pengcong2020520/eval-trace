import { constants } from 'node:fs';
import { open, readFile, writeFile, chmod, rename, rm, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const scoreName = 'Task verdict', queueName = 'Eval Trace local regression';
const fail = code => { throw Object.assign(new Error(code), { code }); };
function baseEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { fail('OBSERVABILITY_SETUP_URL_INVALID'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) fail('OBSERVABILITY_SETUP_URL_INVALID');
  return url.href.replace(/\/$/, '');
}
async function protectedRead(filename) {
  let handle;
  try {
    handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!(await handle.stat()).isFile()) fail('OBSERVABILITY_ENV_FILE_REQUIRED');
    await handle.chmod(0o600);
    return await handle.readFile('utf8');
  } catch (error) { if (error.code?.startsWith('OBSERVABILITY_')) throw error; fail('OBSERVABILITY_ENV_FILE_REQUIRED'); }
  finally { await handle?.close(); }
}

/** One operator at a time: the API has no create-if-absent operation. A local lock plus
 * full pagination and persisted IDs makes a rerun reuse the original resources. */
export async function prepareObservability({ envPath = '.env', baseUrl = null, fetchImpl = globalThis.fetch } = {}) {
  const filename = path.resolve(envPath), lockPath = `${filename}.observability.lock`;
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { fail('OBSERVABILITY_SETUP_ALREADY_RUNNING'); }
  try {
    const previous = await protectedRead(filename);
    let parsed;
    try { parsed = parseEnv(previous); } catch { fail('OBSERVABILITY_ENV_INVALID'); }
    const values = Object.fromEntries(Object.entries(parsed).filter(([name]) => name.startsWith('LANGFUSE_')));
    const basicAuth = values.LANGFUSE_OTEL_BASIC_AUTH || (values.LANGFUSE_PUBLIC_KEY && values.LANGFUSE_SECRET_KEY ? Buffer.from(`${values.LANGFUSE_PUBLIC_KEY}:${values.LANGFUSE_SECRET_KEY}`).toString('base64') : null);
    if (typeof basicAuth !== 'string' || !basicAuth || !/^[A-Za-z0-9+/]+=*$/.test(basicAuth)) fail('OBSERVABILITY_AUTH_REQUIRED');
    const base = baseEndpoint(baseUrl || values.LANGFUSE_SETUP_BASE_URL || `http://127.0.0.1:${values.LANGFUSE_PORT || 3030}`);
    async function request(route, options = {}) {
      let response;
      try { response = await fetchImpl(`${base}${route}`, { ...options, headers: { authorization: `Basic ${basicAuth}`, 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) }); }
      catch { fail('OBSERVABILITY_SETUP_TRANSPORT_FAILED'); }
      if (response.status !== 200) fail(`OBSERVABILITY_SETUP_HTTP_${response.status}`);
      try { return await response.json(); } catch { fail('OBSERVABILITY_SETUP_RESPONSE_INVALID'); }
    }
    async function list(route) {
      const rows = [];
      for (let page = 1; page <= 1000; page++) {
        const result = await request(`${route}?page=${page}&limit=100`), meta = result?.meta;
        if (!Array.isArray(result?.data) || meta?.page !== page || meta.limit !== 100 || !Number.isSafeInteger(meta.totalItems) || meta.totalItems < 0 || meta.totalPages !== Math.ceil(meta.totalItems / 100) || result.data.length !== Math.min(100, Math.max(0, meta.totalItems - (page - 1) * 100))) fail('OBSERVABILITY_SETUP_PAGINATION_UNVERIFIED');
        rows.push(...result.data);
        if (page >= meta.totalPages) return rows;
      }
      fail('OBSERVABILITY_SETUP_PAGINATION_LIMIT');
    }
    const queues = await list('/api/public/annotation-queues');
    if (values.LANGFUSE_ANNOTATION_QUEUE_ID && !queues.some(row => row.id === values.LANGFUSE_ANNOTATION_QUEUE_ID)) fail('OBSERVABILITY_CONFIGURED_QUEUE_MISSING');
    const configs = await list('/api/public/score-configs');
    let score, createdScore = false, createdQueue = false;
    if (values.LANGFUSE_SCORE_CONFIG_ID) {
      score = configs.find(row => row.id === values.LANGFUSE_SCORE_CONFIG_ID);
      if (!score) fail('OBSERVABILITY_CONFIGURED_SCORE_MISSING');
    } else {
      const matches = configs.filter(row => row.name === scoreName);
      if (matches.length > 1) fail('OBSERVABILITY_SCORE_AMBIGUOUS');
      score = matches[0];
      if (!score) { score = await request('/api/public/score-configs', { method: 'POST', body: JSON.stringify({ name: scoreName, dataType: 'BOOLEAN', description: 'Binary human verdict: 0 Fail, 1 Pass.' }) }); createdScore = true; }
    }
    if (typeof score?.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(score.id) || score.dataType !== 'BOOLEAN' || score.isArchived !== false || !Array.isArray(score.categories) || score.categories.length !== 2 || !score.categories.some(row => row.value === 0) || !score.categories.some(row => row.value === 1)) fail('OBSERVABILITY_SCORE_INCOMPATIBLE');
    let queue;
    if (values.LANGFUSE_ANNOTATION_QUEUE_ID) {
      queue = queues.find(row => row.id === values.LANGFUSE_ANNOTATION_QUEUE_ID);
      if (!queue) fail('OBSERVABILITY_CONFIGURED_QUEUE_MISSING');
    } else {
      const matches = queues.filter(row => row.name === queueName);
      if (matches.length > 1) fail('OBSERVABILITY_QUEUE_AMBIGUOUS');
      queue = matches[0];
      if (!queue) { queue = await request('/api/public/annotation-queues', { method: 'POST', body: JSON.stringify({ name: queueName, description: 'Local integration review queue; synthetic acceptance items are labeled.', scoreConfigIds: [score.id] }) }); createdQueue = true; }
    }
    if (typeof queue?.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(queue.id) || !Array.isArray(queue.scoreConfigIds) || !queue.scoreConfigIds.includes(score.id)) fail('OBSERVABILITY_QUEUE_INCOMPATIBLE');
    const additions = { LANGFUSE_SCORE_CONFIG_ID: score.id, LANGFUSE_ANNOTATION_QUEUE_ID: queue.id };
    let next = previous;
    for (const [key, value] of Object.entries(additions)) {
      if (parsed[key]) continue;
      // Replace an empty placeholder, preserving all unrelated configuration bytes.
      const pattern = new RegExp(`^(?:export\\s+)?${key}=.*$`, 'gm');
      if (pattern.test(next)) next = next.replace(pattern, `${key}=${value}`);
      else next += `${next.endsWith('\n') ? '' : '\n'}${key}=${value}\n`;
    }
    if (await protectedRead(filename) !== previous) fail('OBSERVABILITY_ENV_CHANGED_DURING_SETUP');
    const temporary = `${filename}.observability-${randomUUID()}.tmp`;
    try { await writeFile(temporary, next, { flag: 'wx', mode: 0o600 }); await rename(temporary, filename); await chmod(filename, 0o600); }
    finally { await rm(temporary, { force: true }); }
    return { source: 'verified-langfuse-public-api', queueId: queue.id, scoreConfigId: score.id, createdScore, createdQueue };
  } finally { await lock.close(); await rm(lockPath, { force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const receipt = await prepareObservability();
    await mkdir('artifacts', { recursive: true });
    await writeFile('artifacts/observability-setup.json', JSON.stringify({ ...receipt, status: 'passed' }, null, 2));
    console.log('OBSERVABILITY PREPARED: verified score configuration and review queue; IDs saved in protected .env');
  } catch (error) { console.error(/^[A-Z0-9_]{1,100}$/.test(error.code || '') ? error.code : 'OBSERVABILITY_SETUP_FAILED'); process.exitCode = 1; }
}
