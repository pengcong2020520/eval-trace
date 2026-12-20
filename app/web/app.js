import { createConsoleViews, createI18n } from './console-views.js';

const $ = (id) => document.getElementById(id);
const i18n = createI18n('eval_trace_lang');
const t = (key, vars) => i18n.t(key, vars);
const isZh = () => i18n.getLang() === 'zh';

const app = {
  token: localStorage.getItem('eval-trace-token'),
  user: null,
  threadId: null,
  taskId: null,
  task: null,
  turns: [],
  attachments: [],
  scenario: null,
  timer: null,
  requestSeq: 0,
  polling: false,
  lastStatePollMs: 0,
  action: false,
  artifact: null,
  queueItem: null,
  queueDetail: null,
  reviewSeq: 0,
  detailSeq: 0,
  queueItems: [],
  datasetCases: [],
  datasetTotal: 0,
  ownReview: null,
  triageSummary: null,
  lastSavedCaseId: null,
  tddReceipts: new Map(),
  view: 'work',
  context: {},
  stream: null,
  streamThread: null,
  lastEventId: 0,
  streamRetry: null,
  sessionsSeq: 0,
  artifactsSignature: '',
  pendingMessage: null,
  liveReply: '',
  liveTask: null,
  liveTurn: null,
  switchingUser: false,
};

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
const consoles = createConsoleViews({
  $,
  app,
  api,
  element,
  notice,
  i18n,
  onContextUpdated: () => renderWorkflowSteps(app.task, app.turns.filter((turn) => !app.taskId || turn.taskId === app.taskId).at(-1)),
});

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
    $('login-mode-hint').replaceChildren(
      document.createTextNode(isZh() ? '本地演示密码：' : 'Local demo password: '),
      element('code', 'local-demo'),
      document.createTextNode(isZh() ? '。可选择预设账号或输入用户名。' : '. Choose a suggested account or enter a username.'),
    );
  } else {
    $('username').removeAttribute('list');
    if ($('password').value === 'local-demo') $('password').value = '';
    $('login-mode-hint').textContent = loginHealth?.authMode === 'preprovisioned'
      ? (isZh() ? '请输入管理员为您预置的账号与密码。' : 'Enter the username provisioned by your operator and the password assigned to that account.')
      : (isZh() ? '未能检测工作区模式，请输入分配的账号和密码。' : 'The workspace mode could not be checked. Enter your assigned username and password.');
  }
}
function updateDemoSwitcher() {
  const switcher = $('demo-user-switcher');
  if (!switcher) return;
  const show = app.health?.mode === 'replay' && app.health?.authMode !== 'preprovisioned';
  switcher.hidden = !show;
  const current = app.user?.username || '';
  for (const name of ['alice', 'admin']) {
    const btn = $(`switch-user-${name}`);
    if (!btn) continue;
    const active = current === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.disabled = app.switchingUser;
  }
}
async function switchDemoUser(username) {
  if (app.switchingUser || app.user?.username === username) return;
  app.switchingUser = true;
  updateDemoSwitcher();
  notice('');
  try {
    const { token, user } = await api('/auth/login', { method: 'POST', authenticated: false, body: { username, password: 'local-demo' } });
    app.token = token;
    localStorage.setItem('eval-trace-token', token);
    await startSession(user, { preserveView: true });
  } catch (error) {
    notice(error.message, true);
  } finally {
    app.switchingUser = false;
    updateDemoSwitcher();
  }
}
async function initializeLogin() {
  try { loginHealth = await api('/health', { authenticated: false }); }
  catch { loginHealth = null; }
  app.health = loginHealth;
  configureLoginFields();
  updateDemoSwitcher();
  $('login-submit').disabled = false;
}
function stopEvents() { app.stream?.abort(); app.stream = null; app.streamThread = null; clearTimeout(app.streamRetry); app.streamRetry = null; }
function clearReviewState() {
  app.queueItem = null;
  app.queueDetail = null;
  app.detailSeq++; app.reviewSeq++;
  app.queueItems = [];
  app.datasetCases = [];
  app.datasetTotal = 0;
  app.ownReview = null;
  $('export-target').value = 'all';
  $('version-control').hidden = true;
  $('export-version').value = '0.1.0';
  $('export-result').textContent = '';
  app.triageSummary = null;
  app.lastSavedCaseId = null;
  app.tddReceipts.clear();
  for (const id of ['queue-context', 'trace-attribution', 'review-progress', 'review-queue', 'dataset-list', 'trace-inspector', 'last-tdd-result']) $(id)?.replaceChildren();
  for (const id of ['open-note', 'corrected-output', 'secondary-tags', 'case-tier', 'case-type', 'slice-tags', 'must-include', 'must-exclude', 'must-read-skill', 'rubric-id', 'rubric-version', 'rubric-instruction']) $(id).value = '';
  for (const radio of document.querySelectorAll('input[name="verdict"],input[name="primary-failure"]')) radio.checked = false;
  if ($('post-save-tdd')) $('post-save-tdd').hidden = true;
  if ($('sample-green-result')) $('sample-green-result').textContent = '';
  if ($('annotation-result')) $('annotation-result').textContent = '';
  if ($('annotation-title')) $('annotation-title').textContent = t('review.selectItem');
  if ($('save-annotation')) $('save-annotation').disabled = true;
}
function clearAdoptionEdit() {
  $('adoption-edit').open = false;
  $('adoption-text').value = '';
}
function showLogin() {
  clearAdoptionEdit();
  stopEvents(); consoles.reset();
  clearInterval(app.timer);
  app.timer = null;
  app.token = null;
  app.user = null;
  app.threadId = null;
  app.task = null;
  app.context = {}; app.liveReply = ''; app.pendingMessage = null;
  clearReviewState();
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
async function startSession(user, { preserveView = false } = {}) {
  const previousView = app.view;
  app.user = user;
  clearAdoptionEdit();
  stopEvents(); consoles.reset(); clearReviewState();
  app.artifactsSignature = ''; app.lastEventId = 0;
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
  $('viewer-name').textContent = `${user.username}${user.role === 'admin' ? ' · admin' : ''}`;
  if (user.role==='reviewer') { location.replace('/review'); return; }
  $('review-tab').hidden = user.role !== 'admin';
  $('eval-tab').hidden = user.role !== 'admin';
  $('admin-review-section').hidden = user.role !== 'admin';
  updateDemoSwitcher();
  $('login-screen').hidden = true;
  $('workbench').hidden = false;
  $('feedback-result').textContent = '';
  notice('');
  const targetView = preserveView && (previousView === 'work' || previousView === 'diagnostics' || (previousView === 'eval' && user.role === 'admin'))
    ? previousView
    : user.role === 'admin' && location.hash === '#eval' ? 'eval' : 'work';
  app.view = targetView;
  $('work-view').hidden = targetView !== 'work';
  $('review-view').hidden = targetView !== 'diagnostics';
  $('eval-view').hidden = targetView !== 'eval';
  $('work-tab').classList.toggle('active', targetView === 'work');
  $('diagnostics-tab').classList.toggle('active', targetView === 'diagnostics');
  $('eval-tab').classList.toggle('active', targetView === 'eval');
  app.scenario = await api('/demo-scenario', { authenticated: false });
  await consoles.refreshContext();
  $('prompt').value = app.scenario.prompt || '';
  $('revision-text').value = app.scenario.revision || '';
  renderAttachments();
  await refreshSessions();
  if (targetView === 'diagnostics') {
    await Promise.allSettled([consoles.refreshTraces(), refreshReview()]);
  } else if (targetView === 'eval' && user.role === 'admin') {
    await consoles.refreshEvaluation();
  }
  clearInterval(app.timer);
  app.timer = setInterval(() => {
    if (!app.token) return;
    if (app.view === 'work') {
      if (!app.action && Date.now() - app.lastStatePollMs >= 2000) refreshState().catch((error) => notice(error.message, true));
      consoles.refreshContext().catch((error) => notice(error.message, true));
    }
    if (app.view === 'eval') consoles.refreshEvaluation();
  }, 2500);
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
  if (!sessions.length) $('session-list').append(element('p', t('work.noSessions'), 'empty-message'));
  const selected = sessions.find((session) => session.id === app.threadId);
  if (selected || !app.threadId) $('session-title').textContent = selected?.name || t('work.startSession');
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
  app.lastStatePollMs = Date.now();
  const seq = ++app.requestSeq;
  const threadId = app.threadId;
  try {
    const state = await api(`/state?threadId=${encodeURIComponent(threadId)}`);
    app.lastStatePollMs = Date.now();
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
        if (['state', 'snapshot'].includes(type)) { app.requestSeq++; applyState(value); refreshArtifacts().catch((error) => notice(error.message, true)); }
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
function stepLabelText(step) {
  if (step.id === 'outline') return t('work.stepOutline');
  if (step.id === 'final') return t('work.stepFinal');
  return step.label || step.id;
}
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
    item.append(element('span', String(index + 1).padStart(2, '0')), document.createTextNode(` ${stepLabelText(step)}`));
    list.append(item);
  });
  const currentStep = steps[activeIndex] || steps[0];
  const nextIsFinal = activeIndex + 1 >= steps.length - 1;
  $('confirm-task').textContent = nextIsFinal ? t('work.confirmFinish') : t('work.confirmContinue');
  $('revise-task').textContent = currentStep?.id === 'outline' ? t('work.reviseOutline') : t('work.reviseStep', { step: currentStep?.id || 'step' });
}
function renderTask(task, turns) {
  app.task = task;
  app.turns = turns;
  const labels = {
    running: t('status.running'),
    queued: t('status.queued'),
    waiting: t('status.waiting'),
    completed: t('status.completed'),
    cancelled: t('status.cancelled'),
    failed: t('status.failed'),
    unconfirmed: t('status.unconfirmed'),
    'needs-review': t('status.needsReview'),
  };
  $('task-status').textContent = labels[task?.status] || t('status.ready');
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
  $('recovery-message').textContent = task?.status === 'unconfirmed'
    ? (isZh() ? '服务端在执行期间重启，重试前请先核查工作区，系统不会静默重放。' : 'The server restarted during execution. Check the workspace before retrying; work is not silently dispatched again.')
    : (isZh() ? '上一步未满足执行契约，重试前请先检查报错信息。' : 'The last step did not meet its contract. Review the reported failure before retrying.');
  $('revision-count').textContent = isZh()
    ? `已使用 ${Number(task?.reviseCount || 0)} / 10 次修订${app.context.mode === 'replay' ? ' · 回放模式仅内置修订具备匹配磁带。' : ''}`
    : `${Number(task?.reviseCount || 0)} of 10 revisions used${app.context.mode === 'replay' ? ' · Only the included revision has a matching tape.' : ''}`;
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
  const canAdopt = app.context.capabilities?.adoption === true && app.task?.status === 'completed' &&
    app.task.artifacts?.some((file) => file.path === path && file.sha256 === app.artifact?.sha256);
  $('adopt-artifact').disabled = app.action || !canAdopt;
  $('adoption-edit').hidden = !canAdopt;
  $('adoption-text').disabled = app.action;
  if (!canAdopt) clearAdoptionEdit();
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
    $('artifact-list').append(element('p', t('artifacts.empty'), 'empty-message'));
    $('artifact-preview').hidden = true;
    app.artifact = null;
    clearAdoptionEdit();
  } else if (preferred && files.some((file) => (file.path || `${area}/${file.name}`) === preferred)) {
    await showArtifact(preferred);
  } else if (!app.artifact || !files.some((file) => (file.path || `${area}/${file.name}`) === app.artifact.path)) {
    await showArtifact(files.at(-1).path || `${area}/${files.at(-1).name}`);
  }
}
async function showArtifact(path) {
  const artifact = await api(`/workspace/read?path=${encodeURIComponent(path)}`);
  if (!app.token) return;
  if (app.artifact?.path !== path || app.artifact?.sha256 !== artifact.sha256) clearAdoptionEdit();
  app.artifact = { ...artifact, path };
  $('artifact-name').textContent = path.split('/').at(-1);
  $('artifact-content').textContent = artifact.content.slice(0, 262144);
  $('artifact-sha').textContent = artifact.sha256 || '';
  $('artifact-preview').hidden = false;
  $('download-artifact').disabled = typeof artifact.content !== 'string';
  updateArtifactActions();
  $('adoption-result').textContent = '';
  $('signed-preview-panel').hidden = true; $('preview-frame').removeAttribute('src');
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

function tddBadgeInfo(status, receipt = null) {
  const effective = receipt?.tddStatus || status || 'unverified';
  if (effective === 'verified_red_green') {
    return { cls: 'badge badge-ok', label: t('tdd.verified'), status: effective };
  }
  if (effective === 'failed_tdd') {
    if (receipt?.reasonCode === 'ASSERTION_TOO_WEAK_PASSED_ON_BADCASE') {
      return { cls: 'badge badge-danger', label: t('tdd.redFailed'), status: effective };
    }
    if (receipt?.reasonCode === 'ASSERTION_REJECTED_CORRECTED_OUTPUT') {
      return { cls: 'badge badge-danger', label: t('tdd.greenFailed'), status: effective };
    }
    return { cls: 'badge badge-danger', label: t('tdd.failed'), status: effective };
  }
  return { cls: 'badge badge-info', label: t('tdd.unverified'), status: 'unverified' };
}

function renderTddReceipt(target, receipt) {
  if (!target) return;
  target.replaceChildren();
  if (!receipt) return;
  const info = tddBadgeInfo(receipt.tddStatus, receipt);
  const badge = element('span', info.label, info.cls);
  badge.dataset.tddStatus = info.status;
  target.append(badge);
  const detailParts = [];
  detailParts.push(`Red (badcase): ${receipt.redLightCaughtFailure ? 'caught failure' : 'passed unexpectedly'}`);
  detailParts.push(`Green (fix): ${receipt.greenLightPassedFix ? 'passed' : 'rejected fix'}`);
  if (receipt.reasonCode) detailParts.push(`reasonCode: ${receipt.reasonCode}`);
  if (receipt.green?.failures?.length) detailParts.push(`Green failures: ${receipt.green.failures.join('; ')}`);
  target.append(element('span', detailParts.join(' · '), 'small muted'));
}

async function runVerifyTdd(caseId, button, resultTarget) {
  if (!caseId) return;
  if (button) button.disabled = true;
  if (resultTarget) resultTarget.replaceChildren(element('span', t('tdd.verifying'), 'small muted'));
  try {
    const receipt = await api('/admin/cases/verify-tdd', { method: 'POST', body: { caseId } });
    app.tddReceipts.set(caseId, receipt);
    renderTddReceipt(resultTarget, receipt);
    await refreshReview();
  } catch (error) {
    if (resultTarget) resultTarget.replaceChildren(element('span', error.message, 'small danger'));
    else notice(error.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

function renderTriageSummary(summary) {
  app.triageSummary = summary;
  if (!summary) return;
  const sat = summary.saturation || {};
  const streak = Number(sat.consecutiveCleanReviews || 0);
  const target = Math.max(1, Number(sat.windowSize || 18));
  const base = Number(sat.totalConvergentReviews || 0);
  const minBase = Math.max(1, Number(sat.minBase || 30));
  const percent = Math.max(0, Math.min(100, Math.round((streak / target) * 100)));

  if ($('saturation-progress-text')) {
    $('saturation-progress-text').textContent = t('triage.streakProgress', { streak, target, base, minBase });
  }
  const badge = $('saturation-badge');
  if (badge) {
    badge.textContent = sat.saturated ? t('triage.saturated') : t('triage.converging');
    badge.className = sat.saturated ? 'pill' : 'pill subtle';
  }
  const bar = $('saturation-bar');
  if (bar) {
    bar.setAttribute('aria-valuemax', String(target));
    bar.setAttribute('aria-valuenow', String(streak));
  }
  if ($('saturation-bar-fill')) $('saturation-bar-fill').style.width = `${percent}%`;
  if ($('saturation-reason')) $('saturation-reason').textContent = sat.reason || '';

  const tier1 = summary.knownL1Errors || { total: 0, byCode: {} };
  const tier1Codes = Object.entries(tier1.byCode || {}).map(([code, n]) => `${code}:${n}`).slice(0, 3).join(' · ');
  if ($('funnel-tier1-count')) $('funnel-tier1-count').textContent = String(tier1.total ?? 0);
  if ($('funnel-tier1-detail')) $('funnel-tier1-detail').textContent = tier1Codes || t('triage.tier1Auto');

  renderReviewProgress(summary);
  const q = summary.queue || { pending: 0, annotated: 0, byBucket: {} };
  const byBucket = q.byBucket || {};
  if ($('funnel-tier2-count')) $('funnel-tier2-count').textContent = String(byBucket.anomaly_funnel ?? 0);
  if ($('funnel-tier2-detail')) $('funnel-tier2-detail').textContent = t('triage.tier2Detail', { pending: q.pending ?? 0, annotated: q.annotated ?? 0 });
  const auto = byBucket.stratified_positive_sample ?? 0, manual = byBucket.weekly_green_audit ?? 0;
  $('funnel-tier3-count').textContent = String(auto + manual);
  $('sampling-policy').textContent = summary.policy ? t('triage.samplingPolicy', {
    rate: Number((summary.policy.positiveSampleRate * 100).toFixed(4)), auto, manual,
  }) : '';
}

function renderQueueAndDataset() {
  const items = app.queueItems || [];
  const cases = blindReview() ? (app.ownReview ? [app.ownReview] : []) : app.datasetCases;
  $('queue-count').textContent = items.length;
  $('review-queue').replaceChildren();
  for (const item of items) {
    const id = item.queueId || item.id;
    const button = element('button', undefined, `queue-item${id === (app.queueItem?.queueId || app.queueItem?.id) ? ' active' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-label', `Review feedback ${id}`);
    button.append(
      element('strong', ['reviewed', 'annotated'].includes(item.status) ? t('review.reviewedItem') : t('review.pendingItem')),
      element('span', `Task ${item.taskId || item.task_id || ''}`),
    );
    if (!blindReview()) {
      if (item.reasons) button.append(element('span',item.reasons.join(' · ')));
      if (item.priorityFactors) {
        const f = item.priorityFactors;
        button.append(element('span',(isZh()?'优先分 ':'Priority ')+item.priorityScore.toFixed(2)+
          (isZh()?' · 同类待审 ':' · Similar pending ')+f.similarPending));
      }
    }
    button.addEventListener('click', async () => {
      const previousId = app.queueItem?.queueId || app.queueItem?.id;
      if (previousId !== id) {
        app.ownReview=null;
        if(blindReview()) $('dataset-list').replaceChildren();
        for (const key of ['open-note', 'corrected-output', 'secondary-tags', 'case-tier', 'case-type', 'slice-tags', 'must-include', 'must-exclude', 'must-read-skill']) $(key).value = '';
        for (const radio of document.querySelectorAll('input[name="verdict"],input[name="primary-failure"]')) radio.checked = false;
        if ($('ann-added-category')) $('ann-added-category').checked = false;
        if ($('ann-modified-boundary')) $('ann-modified-boundary').checked = false;
        app.queueDetail = null;
        if ($('post-save-tdd')) $('post-save-tdd').hidden = true;
      }
      app.queueItem = item;
      $('annotation-title').textContent = `Review ${String(id).slice(0, 12)}`;
      $('annotation-result').textContent = '';
      await loadReviewContext(item);
      refreshReview().catch((error) => notice(error.message, true));
    });
    $('review-queue').append(button);
  }
  if (!items.length) $('review-queue').append(element('p', t('review.emptyQueue'), 'empty-message'));

  $('dataset-count').textContent = app.datasetTotal;
  $('export-dataset').disabled = app.datasetTotal === 0;
  $('dataset-list').replaceChildren();
  for (const item of cases) {
    const row = element('article', undefined, 'dataset-item');
    const isRegression = item.targetDataset !== 'calibration' && (item.assertionSpec?.layer === 'L1' || !item.assertionSpec?.layer);
    const receipt = app.tddReceipts.get(item.id) || null;
    const head = element('div', undefined, 'dataset-head');
    head.append(element('strong', item.id || item.name || 'Reviewed case'));
    const meta = element('div', undefined, 'dataset-meta');
    meta.append(element('span', item.targetDataset || 'Destination not recorded', 'source-label'));
    if (isRegression) {
      const info = tddBadgeInfo(item.tddStatus, receipt);
      const badge = element('span', info.label, info.cls);
      badge.dataset.tddStatus = info.status;
      meta.append(badge);
    }
    head.append(meta);
    row.append(
      head,
      element('p', item.openNote || item.open_note || item.note || 'Reviewed case'),
      element('code', consoles.jsonText(item.assertionSpec || item.assertion_spec || item.assertions || {})),
    );
    if (isRegression && item.id) {
      const tddRow = element('div', undefined, 'dataset-tdd-row');
      const verifyBtn = element('button', t('tdd.verifyBtn'), 'button secondary compact-btn');
      verifyBtn.type = 'button';
      verifyBtn.dataset.verifyCaseId = item.id;
      const resultSlot = element('div', undefined, 'tdd-result');
      if (receipt) renderTddReceipt(resultSlot, receipt);
      verifyBtn.addEventListener('click', () => runVerifyTdd(item.id, verifyBtn, resultSlot));
      tddRow.append(verifyBtn);
      row.append(tddRow, resultSlot);
    }
    $('dataset-list').append(row);
  }
  if (!cases.length) $('dataset-list').append(element('p',app.datasetTotal && blindReview() ?
    (isZh()?'盲审期间隐藏历史标注。':'Prior labels are hidden during blind review.') : t('review.emptyDataset'), 'empty-message'));
  if (app.lastSavedCaseId && app.tddReceipts.has(app.lastSavedCaseId)) {
    renderTddReceipt($('last-tdd-result'), app.tddReceipts.get(app.lastSavedCaseId));
  }
}

async function refreshReview() {
  if (app.user?.role !== 'admin') return;
  const token = app.token;
  const seq = ++app.reviewSeq;
  const sortMode = $('queue-sort')?.value || 'priority';
  const query = new URLSearchParams();
  if (sortMode==='priority') query.set('sort','priority');
  if (blindReview()) query.set('view','blind');
  const queueUrl = '/admin/queue?'+query;
  const [queueRes, datasetRes, summaryRes] = await Promise.allSettled([
    api(queueUrl),
    api('/admin/dataset'+(blindReview()?'?view=blind':'')),
    api('/admin/triage/summary'+(blindReview()?'?view=blind':'')),
  ]);
  if (token !== app.token || seq !== app.reviewSeq) return;
  if (queueRes.status === 'fulfilled') app.queueItems = queueRes.value.items || [];
  if (datasetRes.status === 'fulfilled') {
    app.datasetCases=datasetRes.value.cases || [];
    app.datasetTotal=datasetRes.value.total ?? app.datasetCases.length;
  }
  if (summaryRes.status === 'fulfilled') renderTriageSummary(summaryRes.value);
  renderQueueAndDataset();
}

function blindReview() { return $('review-mode').value==='blind'; }

async function loadReviewContext(item) {
  const seq=++app.detailSeq, token=app.token, blind=blindReview();
  app.queueDetail=null;
  $('save-annotation').disabled=true;
  updateReviewFields();
  if (!item) return;
  try {
    const detail=await consoles.queueContext(item,blind);
    if (seq!==app.detailSeq || token!==app.token || blind!==blindReview()) return;
    app.queueDetail=detail;
    $('save-annotation').disabled=detail.status==='annotated';
    renderQueueContext();
  } catch (error) {
    if (seq===app.detailSeq) notice(error.message,true);
  }
}

function renderReviewProgress(summary) {
  const node=$('review-progress'), review=summary.review;
  node.replaceChildren();
  node.hidden=blindReview() || !review;
  if (node.hidden) return;
  node.append(element('strong',isZh()?'人工复核进度':'Human review progress'),
    element('p',(isZh()?'盲审 ':'Blind ')+review.blind+
      (isZh()?' · 回归验证通过 ':' · Verified regression ')+review.verified+'/'+review.regression));
  for (const [key,total] of Object.entries(review.classification)) node.append(element('span',key+' × '+total+'  '));
  for (const group of review.calibration) node.append(element('p',
    group.id+' v'+group.version+' · '+(isZh()?'待独立复核，正 / 负例 ':'Independent review pending, pass / fail ')+group.pass+' / '+group.fail));
  if (summary.recentErrors?.length) {
    const details=element('details');
    details.append(element('summary',isZh()?'近期 L1 失败与追踪号':'Recent L1 failures and trace IDs'));
    for (const row of summary.recentErrors) details.append(element('p',row.code+' · '+(row.traceId||'—')));
    node.append(details);
  }
}

function renderQueueContext() {
  const value=app.queueDetail, node=$('trace-attribution');
  node.replaceChildren();
  node.hidden=!value || blindReview() || !value.attribution;
  $('queue-context').textContent = !value ? '' : blindReview()
    ? consoles.jsonText(value.input)+'\n\n'+value.output : consoles.jsonText(value);
  if (node.hidden) return;
  const {attribution,diagnostics}=value;
  node.append(element('strong',isZh()?'自动归因 · 待人工判断':'Automatic attribution · requires review'),
    element('p',attribution.source+' · '+(attribution.traceId||'—')+' · '+attribution.coverage));
  const evidence = new Map((value.acquisition?.timeline||[]).map(e=>[e.id,e.kind]));
  for (const span of value.snapshot?.spans||[]) evidence.set(span.spanId,span.name);
  for (const attempt of diagnostics?.attempts||[]) evidence.set(attempt.request,attempt.model);
  const explanations = {
    'handoff-acknowledged': ['询价与转接之间缺少有效的用户回执，请检查渠道发送和回复关联。','Check the channel acknowledgment and reply link between question and handoff.'],
    'stopped-status-consistent': ['停止动作与状态或后续排期不一致，请核对模型决策和渠道回执。','Check the stop action against model status, channel receipt and scheduling.'],
    cross_judge_disagreement:['不同模型对同一段对话的判断不一致，已交人工核对。','Different judges disagreed on the same conversation. Check the original messages.'],
    judge_disagreement:['同配置下重复评分发生变化，先复核量表的适用边界。','Scores changed under the same settings. Review rubric applicability.'],
    diagnostic_unavailable:['裁判证据无法使用，不能据此判定业务失败。','Judge evidence is unavailable. This does not establish an agent failure.'],
    span_error:['追踪中有错误记录，请从失败的调用开始查验。','Inspect the failed calls in this trace.']
  };
  for (const f of attribution.findings) {
    const box=element('details');
    box.append(element('summary',f.code+' · '+f.stage+(f.suggestedCategory?' · '+f.suggestedCategory:'')));
    if (!f.refs.length) box.append(element('p',isZh()?'证据不足':'Insufficient evidence'));
    if (explanations[f.code]) box.append(element('p',explanations[f.code][isZh()?0:1]));
    if (f.observed) box.append(element('code',JSON.stringify(f.observed)));
    if (f.chain?.length) box.append(element('p',f.chain.join(' → ')));
    for (const id of f.refs) box.append(element('div',(evidence.get(id)||'')+' · '+id));
    node.append(box);
  }
  if (value.acquisition?.timeline?.length) {
    const timeline=element('details');
    timeline.append(element('summary',isZh()?'逐轮决策与渠道回执':'Decisions and channel receipts'));
    for (const event of value.acquisition.timeline) {
      const row=element('p');
      row.append(element('strong',event.id+' · '+event.kind+' '),element('span',
        [event.text,event.action,event.leadStatus,event.channelStatus].filter(Boolean).join(' · ')));
      const execution=value.acquisition.steps.find(s=>s.eventId===event.id)?.execution;
      if (execution) {
        const calls=execution.tools.map(t=>t.name+' ('+t.status+')');
        row.append(element('br'),element('code',[execution.turnId,execution.elapsedMs==null?'':execution.elapsedMs+' ms',...calls].filter(Boolean).join(' · ')));
      }
      timeline.append(row);
    }
    node.append(timeline);
  }
  if (value.agentStability) {
    const {successes,trials,passHat2}=value.agentStability;
    node.append(element('p',(isZh()?'相同配置下的任务通过次数 ':'Repeated agent rule passes ')+successes+'/'+trials+
      ' · pass² '+(passHat2===null?(isZh()?'样本不足':'Insufficient trials'):(passHat2*100).toFixed(1)+'%')));
  }
  if (diagnostics?.attempts.length) {
    const status=diagnostics.consistent===null ? (isZh()?'不可比较':'Insufficient repeats') :
      diagnostics.consistent ? (isZh()?'评分一致':'Consistent') : (isZh()?'评分有分歧':'Disagreement');
    node.append(element('p',(isZh()?'裁判复测 · ':'Judge repeats · ')+status+
      (isZh()?' · 无效 ':' · Unavailable ')+diagnostics.unavailable));
    for (const attempt of diagnostics.attempts) {
      const box=element('details');
      box.append(element('summary',attempt.model+' · '+(attempt.error||attempt.request.slice(0,10))));
      for (const c of attempt.criteria||[]) {
        box.append(element('p',c.id+' · '+c.score+' / 1 · '+c.reason),element('blockquote',c.evidenceQuotes.join(' … ')));
      }
      node.append(box);
    }
  }
}
function updateReviewFields() {
  const convergent = $('review-mode').value === 'convergent';
  const convergentFail = convergent && document.querySelector('input[name="verdict"]:checked')?.value === '0';
  $('failure-taxonomy').hidden = !convergentFail;
  for (const input of document.querySelectorAll('input[name="primary-failure"]')) { input.required = convergentFail; if (!convergentFail) input.checked = false; }
  if ($('saturation-flags')) {
    $('saturation-flags').hidden = !convergent;
    if (!convergent) {
      if ($('ann-added-category')) $('ann-added-category').checked = false;
      if ($('ann-modified-boundary')) $('ann-modified-boundary').checked = false;
    }
  }
  const calibration = $('target-dataset').value === 'calibration';
  $('calibration-rubric').hidden = !calibration;
  $('regression-assertion').hidden = calibration;
  for (const id of ['rubric-id', 'rubric-version', 'rubric-instruction']) $(id).required = calibration;
  $('save-annotation').textContent = calibration ? t('review.saveCalibration') : t('review.saveRegression');
  renderQueueContext();
}
async function authenticatedDownload(url, filename, body) {
  const token = app.token, response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    const { code } = await response.json().catch(() => ({}));
    if (code === 'SPLIT_SAMPLE_TOO_SMALL') throw new Error(t('review.tooSmall'));
    if (code === 'EXPORT_SENSITIVE_DATA_DETECTED' || code === 'EXPORT_PERSONAL_PATH_DETECTED') throw new Error(t('review.reviewSensitive'));
    throw new Error(code || `Download rejected (${response.status})`);
  }
  const blob = await response.blob(); if (token !== app.token) throw new Error('Session changed; download discarded.');
  const objectUrl = URL.createObjectURL(blob), link = element('a'); link.href = objectUrl; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function rerenderAllForLanguage() {
  configureLoginFields();
  if (app.user) {
    renderTask(app.task, app.turns);
    if (!app.threadId) $('session-title').textContent = t('work.startSession');
    if (app.triageSummary) renderTriageSummary(app.triageSummary);
    renderQueueAndDataset();
    if (!app.queueItem && $('annotation-title')) $('annotation-title').textContent = t('review.selectItem');
    updateReviewFields();
    consoles.rerender();
  }
}

$('lang-toggle')?.addEventListener('click', () => i18n.toggle());
i18n.onChange(() => rerenderAllForLanguage());
$('switch-user-alice')?.addEventListener('click', () => switchDemoUser('alice'));
$('switch-user-admin')?.addEventListener('click', () => switchDemoUser('admin'));

$('sample-green-btn')?.addEventListener('click', async () => {
  const btn = $('sample-green-btn');
  btn.disabled = true;
  try {
    const result = await api('/admin/triage/sample-green', { method: 'POST', body: { count: 5 } });
    if ($('sample-green-result')) {
      $('sample-green-result').textContent = t('triage.sampledMsg', {
        sampled: result.sampledCount ?? 0,
        eligible: result.eligibleCount ?? 0,
        already: result.alreadyQueuedCount ?? 0,
      });
    }
    await refreshReview();
  } catch (error) {
    if ($('sample-green-result')) $('sample-green-result').textContent = error.message;
  } finally {
    btn.disabled = false;
  }
});

$('verify-last-tdd')?.addEventListener('click', () => {
  const caseId = $('verify-last-tdd').dataset.verifyCaseId || app.lastSavedCaseId;
  runVerifyTdd(caseId, $('verify-last-tdd'), $('last-tdd-result'));
});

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
$('queue-sort')?.addEventListener('change', () => refreshReview().catch((error) => notice(error.message, true)));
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
  if (!$('revision-text').value.trim()) throw new Error(t('review.revisionRequired'));
  app.liveReply = ''; app.liveTask = app.taskId; app.liveTurn = null;
  await api('/tasks/revise', { method: 'POST', body: taskBody({ text: $('revision-text').value }) });
}));
$('cancel-task').addEventListener('click', () => action(() => api('/tasks/cancel', { method: 'POST', body: taskBody() })));
$('retry-task').addEventListener('click', () => action(() => api('/tasks/retry', { method: 'POST', body: taskBody() })));
$('cancel-recovery-task').addEventListener('click', () => action(() => api('/tasks/cancel', { method: 'POST', body: taskBody() })));
for (const [id, rating] of [['feedback-up', 'up'], ['feedback-down', 'down']]) {
  $(id).addEventListener('click', () => action(async () => {
    const result = await api('/tasks/feedback', { method: 'POST', body: taskBody({ rating, text: $('feedback-text').value }) });
    $('feedback-result').textContent = result.queued ? t('review.feedbackSavedQueued') : t('review.feedbackSaved');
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
$('close-preview').addEventListener('click', () => { $('preview-frame').removeAttribute('src'); $('signed-preview-panel').hidden = true; });
$('adoption-edit').addEventListener('toggle', () => {
  $('adoption-text').value = $('adoption-edit').open ? app.artifact?.content || '' : '';
});
$('adopt-artifact').addEventListener('click', () => action(async () => {
  if (!app.artifact) return;
  const edit = $('adoption-edit').open ? { editedText: $('adoption-text').value } : {};
  const result = await api('/tasks/adopt', { method: 'POST', body: taskBody({ path: app.artifact.path, sha256: app.artifact.sha256, ...edit }) });
  if (result.adopted !== true || result.sha256 !== app.artifact.sha256) throw new Error('The adoption receipt did not confirm this artifact hash.');
  clearAdoptionEdit();
  $('adoption-result').textContent = (result.duplicate ? t('review.duplicateAdoption') + ' ' : '') + t('review.artifactAdopted', {
    distance: result.editDistance === null || result.editDistance === undefined ? consoles.scalar(null) : result.editDistance,
    method: result.editDistanceMethod || t('review.methodNotSupplied'),
  });
}));
$('export-target').addEventListener('change', () => {
  $('version-control').hidden = $('export-target').value === 'all';
  $('export-result').textContent = '';
});
$('export-dataset').addEventListener('click', async () => {
  const target = $('export-target').value, datasetVersion = $('export-version').value.trim();
  const status = $('export-result');
  const controls = [$('export-dataset'), $('export-target'), $('export-version')];
  controls.forEach(control => { control.disabled = true; });
  status.textContent = '';
  status.removeAttribute('data-failed');
  try {
    const filename = target === 'all' ? 'eval-trace-reviewed-dataset.json' : `eval-trace-${target}-${datasetVersion}.json`;
    await authenticatedDownload('/admin/dataset/export', filename, target === 'all' ? {} : { target, datasetVersion });
    status.textContent = t('review.exportDownloaded');
  } catch (error) {
    status.dataset.failed = 'true';
    status.textContent = error.message;
  } finally { controls.forEach(control => { control.disabled = false; }); }
});
$('target-dataset').addEventListener('change',updateReviewFields);
$('review-mode').addEventListener('change',()=>{
  app.queueItems=[];
  app.triageSummary=null;
  $('review-progress').replaceChildren();
  renderQueueAndDataset();
  void loadReviewContext(app.queueItem);
  refreshReview().catch(error=>notice(error.message,true));
});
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
      for (const id of ['rubric-id', 'rubric-version', 'rubric-instruction']) if (!$(id).value.trim()) throw new Error(t('review.rubricRequired'));
      assertionSpec = { layer: 'L2', rubric: { id: $('rubric-id').value.trim(), version: $('rubric-version').value.trim(), instruction: $('rubric-instruction').value.trim() } };
    } else {
      assertionSpec = { layer: 'L1', expectedStatus: 'completed' };
      if ($('must-include').value.trim()) assertionSpec.mustInclude = [$('must-include').value.trim()];
      if ($('must-exclude').value.trim()) assertionSpec.mustExclude = [$('must-exclude').value.trim()];
      if ($('must-read-skill').value.trim()) assertionSpec.mustReadSkill = $('must-read-skill').value.trim();
      if (!assertionSpec.mustInclude && !assertionSpec.mustExclude && !assertionSpec.mustReadSkill) throw new Error(t('review.assertionRequired'));
    }
    const verdict = document.querySelector('input[name="verdict"]:checked'); if (!verdict) throw new Error(t('review.verdictRequired'));
    const body = { queueId: app.queueItem.queueId || app.queueItem.id, verdict: Number(verdict.value), mode: $('review-mode').value, targetDataset: $('target-dataset').value, secondaryTags: $('secondary-tags').value.split(',').map((tag) => tag.trim()).filter(Boolean), openNote: $('open-note').value, correctedOutput: $('corrected-output').value, assertionSpec };
    if ($('case-tier').value) body.tier = $('case-tier').value;
    if ($('case-type').value) body.caseType = $('case-type').value;
    const tags = $('slice-tags').value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
    if (tags.length) body.tags = tags;
    if (body.mode === 'convergent') {
      body.addedNewCategory = Boolean($('ann-added-category')?.checked);
      body.modifiedCategoryBoundary = Boolean($('ann-modified-boundary')?.checked);
      if (body.verdict === 0) { const failure = document.querySelector('input[name="primary-failure"]:checked'); if (!failure) throw new Error(t('review.primaryFailureRequired')); body.primaryFailure = failure.value; }
    }
    const saved = await api('/admin/annotations', { method: 'POST', body });
    $('annotation-result').textContent = calibration ? t('review.calibrationSaved') : t('review.regressionSaved');
    const savedCase = saved?.case;
    if (savedCase?.sourceQueueId===app.queueItem?.id) app.ownReview=savedCase;
    if (!calibration && savedCase?.id && $('post-save-tdd')) {
      app.lastSavedCaseId = savedCase.id;
      $('verify-last-tdd').dataset.verifyCaseId = savedCase.id;
      $('last-tdd-result').replaceChildren();
      $('post-save-tdd').hidden = false;
    } else if ($('post-save-tdd')) {
      $('post-save-tdd').hidden = true;
    }
    await refreshReview();
  } catch (error) { $('annotation-result').textContent = error.message; }
  finally { button.disabled = false; }
});
i18n.applyStatic();
updateReviewFields();

initializeLogin().then(() => {
  if (app.token) api('/auth/me').then((result) => startSession(result.user || result)).catch(() => showLogin());
  else showLogin();
});
