import { createConsoleViews } from './console-views.js';

const $ = (id) => document.getElementById(id);
const app = { token: localStorage.getItem('eval-trace-token'), user: null, threadId: null, taskId: null, task: null, turns: [], attachments: [], scenario: null, timer: null, requestSeq: 0, polling: false, action: false, artifact: null, queueItem: null, view: 'work', context: {}, stream: null, streamThread: null, lastEventId: 0, streamRetry: null, sessionsSeq: 0, artifactsSignature: '', pendingMessage: null, liveReply: '', liveTask: null, liveTurn: null };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}
function notice(text, error = false) {
  $('notice').textContent = text;
  $('notice').className = error ? 'notice error' : 'notice';
  $('notice').hidden = !text;
}
async function api(url, { method = 'GET', body, textBody, rawBody, mime, authenticated = true } = {}) {
  const tokenAtRequest = app.token;
  const headers = {};
  if (authenticated && app.token) headers.authorization = `Bearer ${app.token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (textBody !== undefined) headers['content-type'] = 'text/plain; charset=utf-8';
  if (rawBody !== undefined) headers['content-type'] = mime || 'application/octet-stream';
  const response = await fetch(url, { method, headers, body: rawBody ?? textBody ?? (body !== undefined ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(rawBody !== undefined ? 120000 : 20000) });
  const data = await response.json().catch(() => ({}));
  if (authenticated && tokenAtRequest !== app.token) throw new Error('Session changed; response discarded.');
  if (!response.ok) {
    if (response.status === 401 && authenticated) showLogin();
    throw Object.assign(new Error(`${data.code || `HTTP ${response.status}`}: ${data.error || data.message || response.statusText}`), { status: response.status });
  }
  return data;
}
function storageKey(kind) { return `eval-trace-${kind}-${app.user?.username || ''}`; }
const consoles = createConsoleViews({ $, app, api, element, notice, onContextUpdated: () => renderWorkflowSteps(app.task, app.turns.filter((turn) => !app.taskId || turn.taskId === app.taskId).at(-1)) });
let loginHealth = null;
function configureLoginFields() {
  const demo = loginHealth?.authMode === 'demo';
  const native = loginHealth?.mode === 'native';
  const external = loginHealth?.mode === 'external';
  $('login-workspace-mode').textContent = native ? 'NATIVE WORKSPACE' : external ? 'EXTERNAL AGENT' : demo ? 'LOCAL REPLAY' : 'WORKSPACE';
  if (!$('username').value) $('username').value = demo ? 'alice' : loginHealth?.authMode === 'preprovisioned' ? 'admin' : '';
  if (demo) {
    $('username').setAttribute('list', 'demo-accounts');
    if (!$('password').value) $('password').value = 'local-demo';
    $('login-mode-hint').replaceChildren(document.createTextNode('Local demo password: '), element('code', 'local-demo'), document.createTextNode('. Choose a suggested account or enter a username.'));
  } else {
    $('username').removeAttribute('list');
    if ($('password').value === 'local-demo') $('password').value = '';
    $('login-mode-hint').textContent = loginHealth?.authMode === 'preprovisioned' ? 'Enter the username provisioned by your operator and the password assigned to that account.' : 'The workspace mode could not be checked. Enter your assigned username and password.';
  }
}
async function initializeLogin() {
  try { loginHealth = await api('/health', { authenticated: false }); }
  catch { loginHealth = null; }
  app.health = loginHealth;
  configureLoginFields(); $('login-submit').disabled = false;
}
function stopEvents() { app.stream?.abort(); app.stream = null; app.streamThread = null; clearTimeout(app.streamRetry); app.streamRetry = null; }
function showLogin() {
  stopEvents(); consoles.reset();
  clearInterval(app.timer);
  app.timer = null;
  app.token = null;
  app.user = null;
  app.threadId = null;
  app.task = null;
  app.queueItem = null; app.queueDetail = null; app.context = {}; app.liveReply = ''; app.pendingMessage = null;
  for (const id of ['queue-context', 'review-queue', 'dataset-list', 'trace-inspector']) $(id).replaceChildren();
  for (const id of ['open-note', 'corrected-output', 'secondary-tags', 'must-include', 'must-exclude', 'must-read-skill', 'rubric-id', 'rubric-version', 'rubric-instruction']) $(id).value = '';
  for (const radio of document.querySelectorAll('input[name="verdict"],input[name="primary-failure"]')) radio.checked = false;
  app.requestSeq++;
  localStorage.removeItem('eval-trace-token');
  $('login-screen').hidden = false;
  $('workbench').hidden = true;
  $('login-error').textContent = '';
  $('password').value = ''; configureLoginFields();
}
function setView(name) {
  app.view = name;
  $('work-view').hidden = name !== 'work';
  $('review-view').hidden = name !== 'diagnostics';
  $('eval-view').hidden = name !== 'eval';
  $('work-tab').classList.toggle('active', name === 'work');
  $('diagnostics-tab').classList.toggle('active', name === 'diagnostics');
  $('eval-tab').classList.toggle('active', name === 'eval');
  if (name === 'diagnostics') { consoles.refreshTraces(); refreshReview().catch((error) => notice(error.message, true)); }
  if (name === 'eval') consoles.refreshEvaluation();
}
async function startSession(user) {
  app.user = user;
  stopEvents(); consoles.reset(); app.artifactsSignature = ''; app.lastEventId = 0;
  app.taskId = null;
  app.task = null;
  app.turns = [];
  app.artifact = null;
  $('artifact-list').replaceChildren();
  $('artifact-preview').hidden = true;
  $('session-list').replaceChildren();
  renderTask(null, []);
  app.threadId = localStorage.getItem(storageKey('thread'));
  app.attachments = [];
  app.queueItem = null;
  $('viewer-name').textContent = `${user.username}${user.role === 'admin' ? ' · admin' : ''}`;
  $('review-tab').hidden = user.role !== 'admin';
  $('eval-tab').hidden = user.role !== 'admin';
  $('admin-review-section').hidden = user.role !== 'admin';
  $('login-screen').hidden = true;
  $('workbench').hidden = false;
  $('feedback-result').textContent = '';
  notice('');
  setView('work');
  app.scenario = await api('/demo-scenario', { authenticated: false });
  await consoles.refreshContext();
  $('prompt').value = app.scenario.prompt || '';
  $('revision-text').value = app.scenario.revision || '';
  renderAttachments();
  await refreshSessions();
  clearInterval(app.timer);
  app.timer = setInterval(() => { if (!app.token) return; if (app.view === 'work') { refreshState().catch((error) => notice(error.message, true)); consoles.refreshContext().catch((error) => notice(error.message, true)); } if (app.view === 'eval') consoles.refreshEvaluation(); }, 2500);
}
async function refreshSessions() {
  const seq = ++app.sessionsSeq, query = $('session-search').value;
  const { sessions = [] } = await api(`/sessions?q=${encodeURIComponent(query)}`);
  if (seq !== app.sessionsSeq) return;
  $('session-list').replaceChildren();
  if (app.threadId && !query && !sessions.some((session) => session.id === app.threadId)) app.threadId = null;
  if (!app.threadId && sessions.length) app.threadId = sessions[0].id;
  for (const session of sessions) {
    const button = element('button', undefined, `session-item${session.id === app.threadId ? ' active' : ''}`);
    button.type = 'button'; button.dataset.taskAction = 'true'; button.disabled = app.action;
    button.setAttribute('aria-label', `Session ${session.name || 'Untitled session'}`);
    button.append(element('strong', session.name || 'Untitled session'), element('span', session.id.slice(0, 12)));
    button.addEventListener('click', async () => {
      app.threadId = session.id;
      app.artifactsSignature = ''; app.lastEventId = 0;
      app.taskId = localStorage.getItem(storageKey(`task-${session.id}`));
      app.attachments = [];
      renderAttachments();
      $('feedback-result').textContent = '';
      notice('');
      await refreshSessions().catch((error) => notice(error.message, true));
    });
    $('session-list').append(button);
  }
  if (!sessions.length) $('session-list').append(element('p', 'No sessions yet. Use + to start.', 'empty-message'));
  const selected = sessions.find((session) => session.id === app.threadId);
  if (selected || !app.threadId) $('session-title').textContent = selected?.name || 'Start with a session';
  if (selected || !app.threadId) { $('replica-alert').hidden = selected?.replica_missing !== true; $('replica-alert').textContent = selected?.replica_missing ? 'The replica reports missing tail data. Review the last consistent artifact before continuing.' : ''; }
  if (app.threadId) {
    localStorage.setItem(storageKey('thread'), app.threadId);
    app.taskId = localStorage.getItem(storageKey(`task-${app.threadId}`));
  }
  await refreshState(true);
  if (app.threadId && app.streamThread !== app.threadId) connectEvents();
}
function taskBody(extra = {}) { return { threadId: app.threadId, taskId: app.taskId, ...extra }; }
function taskIdentifier(task) { return task?.taskId || task?.id; }
async function refreshState(force = false) {
  if (app.polling && !force) return;
  if (!app.threadId) { renderTask(null, []); await refreshArtifacts(); return; }
  app.polling = true;
  const seq = ++app.requestSeq;
  const threadId = app.threadId;
  try {
    const state = await api(`/state?threadId=${encodeURIComponent(threadId)}`);
    if (seq !== app.requestSeq || threadId !== app.threadId || !app.token) return;
    applyState(state);
    await refreshArtifacts();
  } finally { app.polling = false; }
}
function applyState(state) {
  if (state.session?.id !== app.threadId) return;
  const jobs = state.queue?.jobs || [], work = jobs.filter((job) => job.status !== 'proposed');
  const time = (job) => { const value = job.createdAt ?? job.created_at ?? job.sequence ?? 0; return Number.isFinite(Number(value)) ? Number(value) : Date.parse(value) || 0; };
  const task = work.find((job) => taskIdentifier(job) === app.taskId) || [...work].sort((a, b) => time(b) - time(a)).at(0) || null;
  if (task) { app.taskId = taskIdentifier(task); localStorage.setItem(storageKey(`task-${app.threadId}`), app.taskId); }
  if (state.snapshot === true) { app.liveReply = ''; app.liveTask = null; app.liveTurn = null; }
  renderTask(task, state.session?.turns || []); renderProposals(jobs.filter((job) => job.status === 'proposed'));
}
async function connectEvents(attempt = 0) {
  const thread = app.threadId, token = app.token;
  if (!thread || !token) return;
  app.stream?.abort(); clearTimeout(app.streamRetry);
  const controller = new AbortController(); app.stream = controller; app.streamThread = thread;
  let watchdog, timedOut = false;
  const touch = () => { clearTimeout(watchdog); watchdog = setTimeout(() => { timedOut = true; controller.abort(); }, 30000); };
  $('connection-status').textContent = attempt ? 'Event stream · reconnecting' : 'Event stream · connecting';
  try {
    touch();
    const response = await fetch(`/events?threadId=${encodeURIComponent(thread)}`, { headers: { authorization: `Bearer ${token}`, ...(app.lastEventId ? { 'Last-Event-ID': String(app.lastEventId) } : {}) }, signal: controller.signal });
    if (token !== app.token || thread !== app.threadId) return;
    if (response.status === 401) { showLogin(); return; }
    if (!response.ok || !response.body) throw new Error(`Event stream unavailable (${response.status})`);
    const decoder = new TextDecoder(); let pending = '';
    for await (const bytes of response.body) {
      if (token !== app.token || thread !== app.threadId) return;
      touch();
      pending += decoder.decode(bytes, { stream: true }); pending = pending.replace(/\r\n/g, '\n');
      if (pending.length > 2097152) throw new Error('Event frame exceeds the display limit.');
      let boundary;
      while ((boundary = pending.indexOf('\n\n')) >= 0) {
        const frame = pending.slice(0, boundary); pending = pending.slice(boundary + 2);
        const lines = frame.split('\n'), text = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!text) continue;
        const type = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() || 'state';
        const id = Number(lines.find((line) => line.startsWith('id:'))?.slice(3).trim());
        const value = JSON.parse(text);
        if (!Number.isSafeInteger(id) || id < 0 || (id <= app.lastEventId && !value.snapshot)) continue;
        app.lastEventId = id;
        if (['state', 'snapshot'].includes(type)) { applyState(value); refreshArtifacts().catch((error) => notice(error.message, true)); }
        if (type === 'delta' && value.ownerId === app.user?.id && value.threadId === thread && thread === app.threadId && value.taskId === app.taskId && app.task?.threadId === thread && app.task?.status === 'running' && typeof value.turnId === 'string' && value.turnId && typeof value.text === 'string') {
          if (app.liveTask !== value.taskId) { app.liveReply = ''; app.liveTask = value.taskId; app.liveTurn = value.turnId; }
          if (app.liveTurn && app.liveTurn !== value.turnId) continue;
          app.liveTurn = value.turnId;
          if (app.liveReply.length + value.text.length > 2097152) throw new Error('Stream output exceeds the display limit.');
          app.liveReply += value.text;
          app.task.partialReply = app.liveReply; app.task.partialTurnId = value.turnId;
          $('current-reply').hidden = false; $('empty-state').hidden = true; $('current-reply').textContent = app.liveReply;
        }
        $('connection-status').textContent = `Event stream · connected · ${app.lastEventId}`;
      }
    }
    throw new Error('Event stream ended.');
  } catch (error) {
    if (controller.signal.aborted && !timedOut || token !== app.token || thread !== app.threadId) return;
    $('connection-status').textContent = 'Event stream interrupted · reconnecting; state polling remains active';
    app.streamRetry = setTimeout(() => connectEvents(Math.min(attempt + 1, 4)), Math.min(10000, 1000 * 2 ** attempt));
  } finally { clearTimeout(watchdog); }
}
function renderProposals(proposals) {
  $('proposal-list').replaceChildren();
  for (const proposal of proposals) {
    const card = element('article', undefined, 'proposal-card'); card.append(element('span', 'Permission required · model cannot approve', 'source-label'), element('h3', proposal.workflow || 'Proposed workflow'), element('p', proposal.reason || 'Review the requested resources before authorizing.'), element('pre', consoles.jsonText(proposal.params || {})));
    const controls = element('div', undefined, 'button-row');
    for (const [route, label] of [['confirm', 'Authorize proposal'], ['cancel', 'Decline proposal']]) { const button = element('button', label, `button ${route === 'confirm' ? 'secondary' : 'quiet'}`); button.type = 'button'; button.dataset.taskAction = 'true'; button.disabled = app.action; button.addEventListener('click', () => action(async () => { await api(`/tasks/${route}`, { method: 'POST', body: { threadId: app.threadId, taskId: taskIdentifier(proposal) } }); if (route === 'confirm') app.taskId = taskIdentifier(proposal); })); controls.append(button); }
    card.append(controls); $('proposal-list').append(card);
  }
}
const DEFAULT_WORKFLOW_STEPS = [
  { id: 'outline', label: 'Outline & review', confirm: true },
  { id: 'final', label: 'Final artifact', confirm: false },
];
function renderWorkflowSteps(task, latest) {
  const list = $('workflow-steps');
  if (!list) return;
  const steps = Array.isArray(app.context?.workflow?.steps) && app.context.workflow.steps.length
    ? app.context.workflow.steps
    : DEFAULT_WORKFLOW_STEPS;
  const rawIndex = Number(task?.stepIndex ?? latest?.stepIndex ?? 0);
  const activeIndex = Number.isInteger(rawIndex) ? Math.max(0, Math.min(steps.length - 1, rawIndex)) : 0;
  list.replaceChildren();
  steps.forEach((step, index) => {
    const item = element('li');
    if (step.id === 'outline') item.id = 'outline-step';
    else if (step.id === 'final') item.id = 'deliver-step';
    item.dataset.stepId = step.id;
    item.classList.toggle('current', index === activeIndex);
    item.append(element('span', String(index + 1).padStart(2, '0')), document.createTextNode(` ${step.label || step.id}`));
    list.append(item);
  });
  const currentStep = steps[activeIndex] || steps[0];
  const nextIsFinal = activeIndex + 1 >= steps.length - 1;
  $('confirm-task').textContent = nextIsFinal ? 'Confirm & finish' : 'Confirm & continue';
  $('revise-task').textContent = currentStep?.id === 'outline' ? 'Revise outline' : `Revise ${currentStep?.id || 'step'}`;
}
function renderTask(task, turns) {
  app.task = task;
  app.turns = turns;
  const labels = { running: 'Running', queued: 'Queued', waiting: 'Waiting for review', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed', unconfirmed: 'Needs confirmation', 'needs-review': 'Needs review' };
  $('task-status').textContent = labels[task?.status] || 'Ready';
  $('task-status').className = `pill ${task?.status || ''}`;
  const attempts = turns.filter((turn) => !app.taskId || turn.taskId === app.taskId);
  const latest = attempts.at(-1);
  const partial = typeof task?.partialReply === 'string' ? task.partialReply : '';
  const interrupted = ['failed', 'cancelled', 'unconfirmed', 'needs-review'].includes(task?.status);
  if (app.liveTask !== app.taskId || task?.partialTurnId && app.liveTurn !== task.partialTurnId) { app.liveReply = partial; app.liveTask = app.taskId; app.liveTurn = task?.partialTurnId || null; }
  else if (partial && (partial.length >= app.liveReply.length || !app.liveReply.startsWith(partial))) app.liveReply = partial;
  const streaming = ['queued', 'running'].includes(task?.status);
  const reply = (streaming || interrupted) && app.liveReply ? app.liveReply : task?.reply || latest?.reply || latest?.text || '';
  if (['waiting', 'completed'].includes(task?.status)) { app.liveReply = ''; app.liveTurn = null; }
  $('empty-state').hidden = !!task;
  $('current-reply').hidden = !reply && !task?.error;
  const error = task?.error ? `Execution stopped: ${typeof task.error === 'string' ? task.error : JSON.stringify(task.error)}` : '';
  $('current-reply').textContent = interrupted && app.liveReply ? `Incomplete output · ${labels[task.status]}\n\n${reply}${error ? `\n\n${error}` : ''}` : error || reply;
  renderWorkflowSteps(task, latest);
  $('review-controls').hidden = task?.status !== 'waiting';
  $('feedback-controls').hidden = !['waiting', 'completed', 'failed', 'needs-review'].includes(task?.status);
  $('recovery-controls').hidden = !['failed', 'needs-review', 'unconfirmed'].includes(task?.status);
  $('recovery-message').textContent = task?.status === 'unconfirmed' ? 'The server restarted during execution. Check the workspace before retrying; work is not silently dispatched again.' : 'The last step did not meet its contract. Review the reported failure before retrying.';
  $('revision-count').textContent = `${Number(task?.reviseCount || 0)} of 10 revisions used${app.context.mode === 'replay' ? ' · Only the included revision has a matching tape.' : ''}`;
  $('revise-task').disabled = app.action || Number(task?.reviseCount || 0) >= 10;
  $('confirm-task').disabled = app.action;
  $('cancel-task').disabled = app.action;
  for (const id of ['new-session', 'demo-reference', 'upload', 'feedback-up', 'feedback-down']) $(id).disabled = app.action;
  for (const button of document.querySelectorAll('[data-task-action]')) button.disabled = app.action;
  $('send-task').disabled = app.action || !app.threadId || app.context.budget?.exceeded === true || ['running', 'queued', 'waiting', 'unconfirmed'].includes(task?.status);
  $('retry-task').disabled = app.action; $('cancel-recovery-task').disabled = app.action;
  const checks = task?.checks || latest?.checks;
  $('checks').replaceChildren();
  if (checks && typeof checks === 'object') {
    const items = Array.isArray(checks) ? checks : Object.entries(checks).map(([name, result]) => ({ name, ...typeof result === 'object' ? result : { passed: result } }));
    for (const check of items) $('checks').append(element('div', `${check.passed === false || check.ok === false ? '×' : '✓'} ${check.name || check.type || check.id || 'Execution contract'}`));
  }
  $('tool-history').replaceChildren();
  for (const attempt of attempts) {
    const tools = Array.isArray(attempt.tools) ? attempt.tools : Object.values(attempt.tools || {});
    for (const tool of tools) {
      const row = element('div', undefined, 'tool-row');
      row.append(element('strong', tool.name || tool.toolName || 'tool'), element('span', tool.skillName || tool.path || tool.label || tool.status || 'Recorded fixture call'));
      $('tool-history').append(row);
    }
    if (attempt.traceId) {
      const row = element('div', undefined, 'tool-row');
      row.append(element('span', `Step ${Number(attempt.stepIndex || 0) + 1} trace `), element('code', attempt.traceId));
      $('tool-history').append(row);
    }
  }
  updateArtifactActions();
}
function updateArtifactActions() {
  const path = app.artifact?.path || '';
  $('signed-preview').disabled = app.action || app.context.capabilities?.previews !== true || !path.startsWith('outputs/');
  $('adopt-artifact').disabled = app.action || app.context.capabilities?.adoption !== true || app.task?.status !== 'completed' || !app.task?.artifacts?.some((file) => file.path === path);
}
function renderAttachments() {
  $('attachment-list').replaceChildren();
  for (const attachment of app.attachments) {
    const chip = element('span', undefined, 'attachment-chip');
    chip.append(element('span', attachment.path.split('/').at(-1)));
    const remove = element('button', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${attachment.path}`);
    remove.addEventListener('click', () => { app.attachments = app.attachments.filter((file) => file.path !== attachment.path); renderAttachments(); });
    chip.append(remove);
    $('attachment-list').append(chip);
  }
}
async function bytesHash(value) { const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value; return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join(''); }
async function uploadReference(path, content, mime = 'text/plain; charset=utf-8') {
  const expectedHash = await bytesHash(content);
  let result;
  try { result = await api(`/workspace/files?path=${encodeURIComponent(path)}`, { method: 'PUT', rawBody: typeof content === 'string' ? new TextEncoder().encode(content) : content, mime }); }
  catch (error) {
    if (!error.message.startsWith('FILE_EXISTS:') && !error.message.startsWith('HTTP 409:') && !error.message.includes('already exists')) throw error;
    const existing = await api(`/workspace/read?path=${encodeURIComponent(path)}`);
    if (existing.sha256 !== expectedHash) throw new Error('The existing reference differs. Upload a new filename.');
    result = existing;
  }
  if (result.sha256 !== expectedHash) throw new Error('The server receipt does not match the original reference bytes.');
  app.attachments = app.attachments.filter((file) => file.path !== path);
  app.attachments.push({ path, sha256: result.sha256 });
  renderAttachments();
  notice('Reference stored in your read-only input area; original byte hash verified.');
}
async function refreshArtifacts() {
  if (!app.token) return;
  const area = $('workspace-root').value;
  const { entries = [] } = await api(`/workspace?path=${encodeURIComponent(area)}`);
  if (!app.token) return;
  const signature = JSON.stringify([area, entries]);
  const unchanged = signature === app.artifactsSignature; app.artifactsSignature = signature;
  const files = entries.filter((entry) => entry.type !== 'directory' && entry.type !== 'dir');
  const preferred = app.task?.artifacts?.find((file) => file.path.startsWith(`${area}/`))?.path;
  if (unchanged) { if (preferred && app.artifact?.path !== preferred && files.some((file) => (file.path || `${area}/${file.name}`) === preferred)) await showArtifact(preferred); return; }
  $('artifact-list').replaceChildren();
  for (const file of files) {
    const path = file.path || `${area}/${file.name}`;
    const button = element('button', undefined, 'artifact-item');
    button.type = 'button';
    button.setAttribute('aria-label', `Open artifact ${file.name || path}`);
    button.append(element('span', 'FILE', 'file-icon'));
    const details = element('span');
    details.append(element('strong', file.name || path), element('small', `${file.size ?? 0} bytes · SHA-256 verified on read`));
    button.append(details);
    button.addEventListener('click', () => showArtifact(path).catch((error) => notice(error.message, true)));
    $('artifact-list').append(button);
  }
  if (!files.length) {
    $('artifact-list').append(element('p', 'The final file appears here after confirmation.', 'empty-message'));
    $('artifact-preview').hidden = true;
    app.artifact = null;
  } else if (preferred && files.some((file) => (file.path || `${area}/${file.name}`) === preferred)) {
    await showArtifact(preferred);
  } else if (!app.artifact || !files.some((file) => (file.path || `${area}/${file.name}`) === app.artifact.path)) {
    await showArtifact(files.at(-1).path || `${area}/${files.at(-1).name}`);
  }
}
async function showArtifact(path) {
  const artifact = await api(`/workspace/read?path=${encodeURIComponent(path)}`);
  if (!app.token) return;
  app.artifact = { ...artifact, path };
  $('artifact-name').textContent = path.split('/').at(-1);
  $('artifact-content').textContent = artifact.content.slice(0, 262144);
  $('artifact-sha').textContent = artifact.sha256 || '';
  $('artifact-preview').hidden = false;
  $('download-artifact').disabled = typeof artifact.content !== 'string';
  updateArtifactActions();
  $('adoption-result').textContent = '';
  $('signed-preview-panel').hidden = true; $('preview-frame').src = 'about:blank';
}
async function action(operation) {
  if (app.action) return;
  app.action = true;
  renderTask(app.task, app.turns);
  notice('');
  try { await operation(); await refreshState(true); }
  catch (error) { notice(app.pendingMessage ? `${error.message} · Delivery is not acknowledged; an unchanged retry reuses its message ID.` : error.message, true); }
  finally { app.action = false; renderTask(app.task, app.turns); }
}
async function refreshReview() {
  if (app.user?.role !== 'admin') return;
  const [{ items = [] }, { cases = [] }] = await Promise.all([api('/admin/queue'), api('/admin/dataset')]);
  $('queue-count').textContent = items.length;
  $('review-queue').replaceChildren();
  for (const item of items) {
    const id = item.queueId || item.id;
    const button = element('button', undefined, `queue-item${id === (app.queueItem?.queueId || app.queueItem?.id) ? ' active' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-label', `Review feedback ${id}`);
    button.append(element('strong', ['reviewed', 'annotated'].includes(item.status) ? 'Reviewed feedback' : 'Feedback needs a review'), element('span', `Task ${item.taskId || item.task_id || ''}`), element('span', Array.isArray(item.reasons) ? item.reasons.join(', ') : item.reason || item.triageReason || 'Negative feedback'));
    button.addEventListener('click', async () => {
      const previousId = app.queueItem?.queueId || app.queueItem?.id;
      if (previousId !== id) { for (const key of ['open-note', 'corrected-output', 'secondary-tags', 'must-include', 'must-exclude', 'must-read-skill']) $(key).value = ''; for (const radio of document.querySelectorAll('input[name="verdict"],input[name="primary-failure"]')) radio.checked = false; app.queueDetail = null; }
      app.queueItem = item;
      $('annotation-title').textContent = `Review ${String(id).slice(0, 12)}`;
      $('queue-context').textContent = item.text || consoles.jsonText({ taskId: item.taskId, traceId: item.traceId, reasons: item.reasons });
      $('save-annotation').disabled = false;
      $('annotation-result').textContent = '';
      updateReviewFields();
      try { const detail = await consoles.queueContext(item); if ((app.queueItem?.queueId || app.queueItem?.id) === id) { app.queueDetail = detail; renderQueueContext(); } } catch (error) { notice(`Detailed review context unavailable: ${error.message}`, true); }
      refreshReview().catch((error) => notice(error.message, true));
    });
    $('review-queue').append(button);
  }
  if (!items.length) $('review-queue').append(element('p', 'No feedback items yet. Report a problem from a completed task.', 'empty-message'));
  $('dataset-count').textContent = cases.length;
  $('export-dataset').disabled = cases.length === 0;
  $('dataset-list').replaceChildren();
  for (const item of cases) {
    const row = element('article', undefined, 'dataset-item');
    row.append(element('strong', item.id || item.name || 'Reviewed case'), element('span', item.targetDataset || 'Destination not recorded', 'source-label'), element('p', item.openNote || item.open_note || item.note || 'Reviewed case'), element('code', consoles.jsonText(item.assertionSpec || item.assertion_spec || item.assertions || {})));
    $('dataset-list').append(row);
  }
  if (!cases.length) $('dataset-list').append(element('p', 'Reviewed assertions will appear here.', 'empty-message'));
}
function renderQueueContext() {
  const value = app.queueDetail || app.queueItem || {};
  const blind = $('review-mode').value === 'blind';
  const context = JSON.parse(JSON.stringify(value, (key, item) => blind && ['primaryFailure', 'primary_failure', 'secondaryTags', 'secondary_tags', 'verdict', 'taxonomy'].includes(key) ? undefined : item));
  $('queue-context').textContent = consoles.jsonText(context);
}
function updateReviewFields() {
  const convergentFail = $('review-mode').value === 'convergent' && document.querySelector('input[name="verdict"]:checked')?.value === '0';
  $('failure-taxonomy').hidden = !convergentFail;
  for (const input of document.querySelectorAll('input[name="primary-failure"]')) { input.required = convergentFail; if (!convergentFail) input.checked = false; }
  const calibration = $('target-dataset').value === 'calibration';
  $('calibration-rubric').hidden = !calibration;
  $('regression-assertion').hidden = calibration;
  for (const id of ['rubric-id', 'rubric-version', 'rubric-instruction']) $(id).required = calibration;
  $('save-annotation').textContent = calibration ? 'Save calibration case' : 'Save regression case';
  renderQueueContext();
}
async function authenticatedDownload(url, filename, method = 'POST') {
  const token = app.token, response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
  if (!response.ok) throw new Error(`Download rejected (${response.status})`);
  const blob = await response.blob(); if (token !== app.token) throw new Error('Session changed; download discarded.');
  const objectUrl = URL.createObjectURL(blob), link = element('a'); link.href = objectUrl; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    const { token, user } = await api('/auth/login', { method: 'POST', authenticated: false, body: { username: $('username').value.trim(), password: $('password').value } });
    $('password').value = '';
    app.token = token;
    localStorage.setItem('eval-trace-token', token);
    await startSession(user);
  } catch (error) { $('login-error').textContent = error.message; }
  finally { button.disabled = false; }
});
$('logout').addEventListener('click', async () => { try { await api('/auth/logout', { method: 'POST', body: {} }); } catch {} showLogin(); });
$('work-tab').addEventListener('click', () => setView('work'));
$('diagnostics-tab').addEventListener('click', () => setView('diagnostics'));
$('eval-tab').addEventListener('click', () => setView('eval'));
$('review-tab').addEventListener('click', () => { setView('diagnostics'); $('admin-review-section').scrollIntoView({ block: 'start' }); });
$('refresh-review').addEventListener('click', () => refreshReview().catch((error) => notice(error.message, true)));
$('new-session').addEventListener('click', () => action(async () => {
  const { id } = await api('/sessions', { method: 'POST', body: { name: `${app.context.mode === 'replay' ? 'Replay' : 'Agent'} session ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` } });
  app.threadId = id;
  app.taskId = null;
  app.task = null;
  app.attachments = [];
  app.pendingMessage = null; app.liveReply = ''; app.liveTask = null; app.liveTurn = null; app.artifactsSignature = ''; $('session-search').value = '';
  $('feedback-result').textContent = '';
  localStorage.removeItem(storageKey(`task-${id}`));
  renderAttachments();
  await refreshSessions();
}));
$('message-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!app.threadId) return;
  action(async () => {
    const payload = { threadId: app.threadId, text: $('prompt').value, attachments: app.attachments.map((file) => file.path) };
    const fingerprint = await bytesHash(JSON.stringify([payload, app.attachments.map((file) => file.sha256)]));
    let previous;
    try { previous = JSON.parse(localStorage.getItem(storageKey(`pending-${app.threadId}`))); } catch {}
    const id = previous?.fingerprint === fingerprint ? previous.id : crypto.randomUUID();
    app.pendingMessage = { id, fingerprint }; localStorage.setItem(storageKey(`pending-${app.threadId}`), JSON.stringify(app.pendingMessage));
    app.taskId = id; app.liveReply = ''; app.liveTask = id; app.liveTurn = null;
    const result = await api('/messages', { method: 'POST', body: { ...payload, clientMessageId: id } });
    app.taskId = result.taskId;
    app.pendingMessage = null; localStorage.removeItem(storageKey(`pending-${app.threadId}`));
    localStorage.setItem(storageKey(`task-${app.threadId}`), app.taskId);
    $('feedback-result').textContent = '';
  });
});
$('confirm-task').addEventListener('click', () => action(() => api('/tasks/confirm', { method: 'POST', body: taskBody() })));
$('revise-task').addEventListener('click', () => action(async () => {
  if (!$('revision-text').value.trim()) throw new Error('Add revision instructions before revising.');
  app.liveReply = ''; app.liveTask = app.taskId; app.liveTurn = null;
  await api('/tasks/revise', { method: 'POST', body: taskBody({ text: $('revision-text').value }) });
}));
$('cancel-task').addEventListener('click', () => action(() => api('/tasks/cancel', { method: 'POST', body: taskBody() })));
$('retry-task').addEventListener('click', () => action(() => api('/tasks/retry', { method: 'POST', body: taskBody() })));
$('cancel-recovery-task').addEventListener('click', () => action(() => api('/tasks/cancel', { method: 'POST', body: taskBody() })));
for (const [id, rating] of [['feedback-up', 'up'], ['feedback-down', 'down']]) {
  $(id).addEventListener('click', () => action(async () => {
    const result = await api('/tasks/feedback', { method: 'POST', body: taskBody({ rating, text: $('feedback-text').value }) });
    $('feedback-result').textContent = result.queued ? 'Feedback saved. One review item is queued.' : 'Feedback saved.';
  }));
}
$('demo-reference').addEventListener('click', () => action(async () => {
  const reference = app.scenario?.attachments?.[0];
  if (!reference) throw new Error('This replay scenario has no example reference.');
  await uploadReference(reference.path, reference.content);
}));
$('upload').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  await action(async () => {
    if (file.size > 256 * 1024) throw new Error('Text reference exceeds 256 KiB.');
    if (!/\.(md|txt)$/i.test(file.name) || !/^[^\x00-\x1f/\\:]{1,128}$/u.test(file.name) || file.name === '.' || file.name === '..') throw new Error('Choose a text/Markdown reference with a simple filename.');
    if (app.attachments.length >= 4) throw new Error('At most four references per task.');
    await uploadReference(`inputs/uploads/${file.name}`, await file.arrayBuffer());
    notice(app.context.mode === 'replay' ? 'Reference uploaded. A replay request must exactly match an included tape.' : 'Reference uploaded; its original byte hash matches the server receipt.');
  });
  event.target.value = '';
});
$('download-artifact').addEventListener('click', () => {
  if (!app.artifact) return;
  const url = URL.createObjectURL(new Blob([app.artifact.content], { type: 'text/markdown;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = app.artifact.path.split('/').at(-1);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('workspace-root').addEventListener('change', () => { app.artifact = null; app.artifactsSignature = ''; refreshArtifacts().catch((error) => notice(error.message, true)); });
$('signed-preview').addEventListener('click', () => action(async () => {
  if (!app.artifact) return;
  const result = await api('/previews', { method: 'POST', body: { path: app.artifact.path } });
  const url = new URL(result.url, location.origin);
  if (url.origin !== location.origin || url.username || url.password || !url.pathname.startsWith('/preview/') || result.sha256 !== app.artifact.sha256) throw new Error('The preview capability is not bound to this artifact and origin.');
  $('preview-frame').src = url.href; $('preview-expiry').textContent = `Expires: ${String(result.expiresAt)} · SHA-256 bound`; $('signed-preview-panel').hidden = false;
}));
$('close-preview').addEventListener('click', () => { $('preview-frame').src = 'about:blank'; $('signed-preview-panel').hidden = true; });
$('adopt-artifact').addEventListener('click', () => action(async () => {
  if (!app.artifact) return;
  const result = await api('/tasks/adopt', { method: 'POST', body: taskBody({ path: app.artifact.path, sha256: app.artifact.sha256 }) });
  if (result.adopted !== true || result.sha256 !== app.artifact.sha256) throw new Error('The adoption receipt did not confirm this artifact hash.');
  $('adoption-result').textContent = `Artifact adopted. Edit distance: ${result.editDistance === null || result.editDistance === undefined ? 'Unavailable' : result.editDistance} · ${result.editDistanceMethod || 'method not supplied'}.`;
}));
$('export-dataset').addEventListener('click', async () => { $('export-dataset').disabled = true; try { await authenticatedDownload('/admin/dataset/export', 'eval-trace-reviewed-dataset.json'); $('export-result').textContent = 'Executable dataset downloaded with server provenance.'; } catch (error) { $('export-result').textContent = error.message; } finally { $('export-dataset').disabled = false; } });
for (const id of ['review-mode', 'target-dataset']) $(id).addEventListener('change', updateReviewFields);
for (const radio of document.querySelectorAll('input[name="verdict"]')) radio.addEventListener('change', updateReviewFields);
let searchTimer;
$('session-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => refreshSessions().catch((error) => notice(error.message, true)), 200); });
$('annotation-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!app.queueItem) return;
  const button = $('save-annotation');
  button.disabled = true;
  $('annotation-result').textContent = '';
  try {
    const calibration = $('target-dataset').value === 'calibration';
    let assertionSpec;
    if (calibration) {
      for (const id of ['rubric-id', 'rubric-version', 'rubric-instruction']) if (!$(id).value.trim()) throw new Error('A rubric ID, version and instruction are required.');
      assertionSpec = { layer: 'L2', rubric: { id: $('rubric-id').value.trim(), version: $('rubric-version').value.trim(), instruction: $('rubric-instruction').value.trim() } };
    } else {
      assertionSpec = { layer: 'L1', expectedStatus: 'completed' };
      if ($('must-include').value.trim()) assertionSpec.mustInclude = [$('must-include').value.trim()];
      if ($('must-exclude').value.trim()) assertionSpec.mustExclude = [$('must-exclude').value.trim()];
      if ($('must-read-skill').value.trim()) assertionSpec.mustReadSkill = $('must-read-skill').value.trim();
      if (!assertionSpec.mustInclude && !assertionSpec.mustExclude && !assertionSpec.mustReadSkill) throw new Error('Add a required phrase, excluded phrase, or required skill to make this regression specific.');
    }
    const verdict = document.querySelector('input[name="verdict"]:checked'); if (!verdict) throw new Error('Choose a binary verdict.');
    const body = { queueId: app.queueItem.queueId || app.queueItem.id, verdict: Number(verdict.value), mode: $('review-mode').value, targetDataset: $('target-dataset').value, secondaryTags: $('secondary-tags').value.split(',').map((tag) => tag.trim()).filter(Boolean), openNote: $('open-note').value, correctedOutput: $('corrected-output').value, assertionSpec };
    if (body.mode === 'convergent' && body.verdict === 0) { const failure = document.querySelector('input[name="primary-failure"]:checked'); if (!failure) throw new Error('Choose one first failure.'); body.primaryFailure = failure.value; }
    await api('/admin/annotations', { method: 'POST', body });
    $('annotation-result').textContent = calibration ? 'Calibration case saved with a human binary verdict and rubric.' : 'Regression case saved with an executable L1 assertion.';
    await refreshReview();
  } catch (error) { $('annotation-result').textContent = error.message; }
  finally { button.disabled = false; }
});
updateReviewFields();

initializeLogin().then(() => {
  if (app.token) api('/auth/me').then((result) => startSession(result.user || result)).catch(() => showLogin());
  else showLogin();
});
