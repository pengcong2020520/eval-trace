import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createRedactor } from '../../observability/redaction.mjs';

const terminal = new Set(['completed', 'failed', 'unconfirmed', 'interrupted', 'needs-review', 'cancelled', 'waiting', 'proposed']);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const fail = (code, details = {}) => { throw Object.assign(new Error(code), { code, ...details }); };
const digest = content => createHash('sha256').update(content).digest('hex');

/** 只适配脚手架的认证 HTTP 契约；不绕过账号、审批、资源权限或增加重置接口。 */
export function createHarnessClient({ baseUrl, username, password, fetchImpl = globalThis.fetch } = {}) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') fail('HARNESS_BASE_URL_INVALID');
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) fail('HARNESS_HTTPS_REQUIRED');
  if (typeof username !== 'string' || !username || typeof password !== 'string' || !password || password.length > 512) fail('HARNESS_CREDENTIALS_REQUIRED');
  const base = url.origin;
  let token = null;
  const redact = value => createRedactor({ secrets: [password, token].filter(Boolean) }).object(value);
  async function request(route, { method = 'GET', body, raw, mime, signal, anonymous = false } = {}) {
    if (!anonymous && !token) fail('HARNESS_LOGIN_REQUIRED');
    let response;
    try {
      response = await fetchImpl(base + route, { method, redirect: 'error', headers: {
        ...(!anonymous ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw !== undefined ? { 'content-type': mime } : {}) },
        body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
    } catch { fail('HARNESS_REQUEST_UNCERTAIN', { uncertain: method !== 'GET' }); }
    let data;
    try {
      if (!response.body) fail('HARNESS_RESPONSE_INVALID');
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.length; if (size > 1024 * 1024) { await response.body.cancel().catch(() => {}); fail('HARNESS_RESPONSE_TOO_LARGE'); } chunks.push(chunk); }
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch (error) { if (error.code === 'HARNESS_RESPONSE_TOO_LARGE') throw error; fail('HARNESS_RESPONSE_INVALID'); }
    if (!response.ok) fail('HARNESS_HTTP_REJECTED', { status: response.status });
    return data;
  }
  async function state(threadId, signal) {
    if (!id(threadId)) fail('HARNESS_THREAD_ID_INVALID');
    const data = await request(`/state?threadId=${encodeURIComponent(threadId)}`, { signal });
    if (data.session?.id !== threadId || !Array.isArray(data.session.turns) || !Array.isArray(data.queue?.jobs)) fail('HARNESS_STATE_INVALID');
    return data;
  }
  const waiting = new Map();
  async function submit({ threadId, text, attachments = [], clientMessageId = `acq-${randomUUID()}`, signal, timeoutMs = 180000 }, action) {
    if (!id(threadId) || !id(clientMessageId) || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 256 * 1024 ||
      !Array.isArray(attachments) || attachments.length > 4 || attachments.some(path => !/^inputs\/uploads\/[A-Za-z0-9_.-]+\.(md|txt)$/.test(path)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) fail('HARNESS_TURN_INVALID');
    const deadline = performance.now() + timeoutMs;
    const budget = AbortSignal.timeout(timeoutMs);
    const turnSignal = signal ? AbortSignal.any([signal, budget]) : budget;
    try {
      if (action === 'revise' || action === 'confirm') {
        waiting.delete(clientMessageId);
        await request('/tasks/' + action, { method:'POST', body:{ threadId,taskId:clientMessageId,text },signal:turnSignal });
      } else {
        await request('/messages', { method:'POST', body:{ threadId,clientMessageId,text,attachments,
          workflow:action === 'plan' ? 'simulate-campaign' : 'chat' }, signal:turnSignal });
      }
      while (performance.now() < deadline) {
        const snapshot = await state(threadId, turnSignal), task = snapshot.queue.jobs.find(row => row.id === clientMessageId);
        if (task && terminal.has(task.status)) {
          const turn = snapshot.session.turns.find(row => row.id === task.turnId);
          return redact({ threadId, taskId: clientMessageId, status: task.status, turnId: task.turnId || null,
            reply: turn ? Object.values(turn.answers || {}).join('\n\n') : '', tools: turn ? Object.values(turn.tools || {}) : [],
            artifacts: turn ? Object.values(turn.artifacts || {}) : [],
            reviewRequired: ['waiting', 'proposed', 'needs-review', 'unconfirmed'].includes(task.status),
            // 上游状态不提供完整任务账单；不把账号日用量相减后当成任务费用。
            usage: null, cost: null, accountingStatus: 'task-billing-unavailable' });
        }
        await delay(1000, undefined, { signal: turnSignal });
      }
      fail('HARNESS_TASK_TIMEOUT', { uncertain: true });
    } catch (error) {
      const code = signal?.aborted ? 'HARNESS_TURN_CANCELLED' : budget.aborted ? 'HARNESS_TASK_TIMEOUT' : error.code || 'HARNESS_TURN_FAILED';
      throw Object.assign(new Error(code), { code, taskId: clientMessageId, threadId, uncertain: true });
    }
  }
  return {
    async login({ signal } = {}) {
      if (token) fail('HARNESS_ALREADY_AUTHENTICATED');
      const data = await request('/auth/login', { method: 'POST', body: { username, password }, signal, anonymous: true });
      if (typeof data.token !== 'string' || !data.token || data.token.length > 8192) fail('HARNESS_LOGIN_INVALID');
      token = data.token;
      const ready = await request('/ready', { signal });
      if (ready.status !== 'ready') fail('HARNESS_NOT_READY');
      return { authenticated: true, ready: true };
    },
    async createSession(agent, { signal } = {}) {
      if (!/^[a-z0-9-]{2,32}$/.test(agent || '')) fail('HARNESS_AGENT_ID_INVALID');
      const session = await request('/sessions', { method: 'POST', body: { agent }, signal });
      if (!id(session.id)) fail('HARNESS_SESSION_INVALID');
      return { id: session.id };
    },
    async uploadText(filename, content, { signal } = {}) {
      if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}\.(md|txt)$/.test(filename || '') || typeof content !== 'string' || !content || Buffer.byteLength(content) > 256 * 1024) fail('HARNESS_UPLOAD_INVALID');
      const path = `inputs/uploads/${filename}`, mime = filename.endsWith('.md') ? 'text/markdown' : 'text/plain';
      const saved = await request(`/workspace/files?path=${encodeURIComponent(path)}`, { method: 'PUT', raw: content, mime, signal });
      if (saved.path !== path) fail('HARNESS_UPLOAD_RECEIPT_INVALID');
      const verified = await request(`/workspace/read?path=${encodeURIComponent(path)}`, { signal });
      if (verified.path !== path || verified.truncated !== false || verified.content !== content) fail('HARNESS_INPUT_CHANGED');
      return { path, sha256: digest(content) };
    },
    submitTurn: options => submit(options),
    async simulationStep({ threadId, text, action, taskId, attachments = [], signal }) {
      if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || !['plan','revise','confirm'].includes(action) ||
          (action === 'plan' ? taskId !== undefined : !id(taskId) || attachments.length))
        fail('HARNESS_CAMPAIGN_INVALID');
      const previous = waiting.get(taskId);
      if (action !== 'plan' && (!previous || previous.threadId !== threadId)) fail('HARNESS_CAMPAIGN_NOT_WAITING');
      const result = await submit({threadId,text,clientMessageId:taskId,attachments,signal},action);
      if (!result.turnId || previous?.turnId === result.turnId || result.status !== (action === 'confirm' ? 'completed' : 'waiting') ||
          !result.tools.some(t => t.name === 'write_file' && t.status === 'completed') || !result.artifacts.length)
        fail('HARNESS_CAMPAIGN_STEP_FAILED');
      const documents = [];
      for (const {locator,revision} of result.artifacts) {
        if (!/^outputs\/[A-Za-z0-9_-]+\.(md|txt|json)$/.test(locator)) fail('HARNESS_CAMPAIGN_FILE_INVALID');
        const file = await request('/workspace/read?path=' + encodeURIComponent(locator),{signal});
        if (file.path !== locator || file.truncated !== false || typeof file.content !== 'string' ||
          !file.content.trim() || digest(file.content) !== revision) fail('HARNESS_ARTIFACT_CHANGED');
        documents.push({locator,revision,content:redact(file.content)});
      }
      if (result.status === 'waiting') waiting.set(result.taskId,{threadId,turnId:result.turnId});
      return {taskId:result.taskId,threadId,turnId:result.turnId,status:result.status,reply:result.reply,documents};
    },
    async readDecision(result, locator, { signal } = {}) {
      if (!result || result.status !== 'completed' || !Array.isArray(result.artifacts) || !Array.isArray(result.tools)) fail('HARNESS_COMPLETION_REQUIRED');
      const artifact = result.artifacts.find(row => row.locator === locator);
      if (!/^outputs\/[A-Za-z0-9_/-]+\.json$/.test(locator || '') || !artifact || artifact.format !== 'json' || !/^[a-f0-9]{64}$/.test(artifact.revision || '') ||
        !result.tools.some(tool => tool.name === 'write_file' && tool.status === 'completed')) fail('HARNESS_ARTIFACT_REQUIRED');
      const file = await request(`/workspace/read?path=${encodeURIComponent(locator)}`, { signal });
      if (file.path !== locator || file.truncated !== false || typeof file.content !== 'string' || digest(file.content) !== artifact.revision) fail('HARNESS_ARTIFACT_CHANGED');
      let decision; try { decision = JSON.parse(file.content); } catch { fail('HARNESS_DECISION_INVALID'); }
      return { decision: redact(decision), sha256: artifact.revision, locator };
    },
    async logout({ signal } = {}) {
      waiting.clear();
      if (!token) return;
      try { await request('/auth/logout', { method: 'POST', body: {}, signal }); } finally { token = null; }
    },
  };
}
