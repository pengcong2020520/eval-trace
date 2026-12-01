const $ = (id) => document.getElementById(id);
const app = { token: localStorage.getItem('eval-trace-token'), user: null, threadId: null, taskId: null, task: null, turns: [], attachments: [], scenario: null, timer: null, requestSeq: 0, polling: false, action: false, artifact: null, queueItem: null };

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
async function api(url, { method = 'GET', body, textBody, authenticated = true } = {}) {
  const tokenAtRequest = app.token;
  const headers = {};
  if (authenticated && app.token) headers.authorization = `Bearer ${app.token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (textBody !== undefined) headers['content-type'] = 'text/plain; charset=utf-8';
  const response = await fetch(url, { method, headers, body: textBody ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const data = await response.json().catch(() => ({}));
  if (authenticated && tokenAtRequest !== app.token) throw new Error('Session changed; response discarded.');
  if (!response.ok) {
    if (response.status === 401 && authenticated) showLogin();
    throw new Error(`${data.code || `HTTP ${response.status}`}: ${data.error || data.message || response.statusText}`);
  }
  return data;
}
function storageKey(kind) { return `eval-trace-${kind}-${app.user?.username || ''}`; }
function showLogin() {
  clearInterval(app.timer);
  app.timer = null;
  app.token = null;
  app.user = null;
  app.threadId = null;
  app.task = null;
  app.requestSeq++;
  localStorage.removeItem('eval-trace-token');
  $('login-screen').hidden = false;
  $('workbench').hidden = true;
  $('login-error').textContent = '';
}
function setView(name) {
  $('work-view').hidden = name !== 'work';
  $('review-view').hidden = name !== 'review';
  $('work-tab').classList.toggle('active', name === 'work');
  $('review-tab').classList.toggle('active', name === 'review');
  if (name === 'review') refreshReview().catch((error) => notice(error.message, true));
}
async function startSession(user) {
  app.user = user;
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
  $('login-screen').hidden = true;
  $('workbench').hidden = false;
  $('feedback-result').textContent = '';
  notice('');
  setView('work');
  app.scenario = await api('/demo-scenario', { authenticated: false });
  $('prompt').value = app.scenario.prompt || '';
  $('revision-text').value = app.scenario.revision || '';
  renderAttachments();
  await refreshSessions();
  clearInterval(app.timer);
  app.timer = setInterval(() => { if (app.token && !$('work-view').hidden) refreshState().catch((error) => { $('connection-status').textContent = 'State polling · disconnected'; notice(error.message, true); }); }, 500);
}
async function refreshSessions() {
  const { sessions = [] } = await api('/sessions');
  $('session-list').replaceChildren();
  if (app.threadId && !sessions.some((session) => session.id === app.threadId)) app.threadId = null;
  if (!app.threadId && sessions.length) app.threadId = sessions[0].id;
  for (const session of sessions) {
    const button = element('button', undefined, `session-item${session.id === app.threadId ? ' active' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-label', `Session ${session.name || 'Untitled session'}`);
    button.append(element('strong', session.name || 'Untitled session'), element('span', session.id.slice(0, 12)));
    button.addEventListener('click', async () => {
      app.threadId = session.id;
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
  $('session-title').textContent = selected?.name || (app.threadId ? 'Untitled session' : 'Start with a session');
  if (app.threadId) {
    localStorage.setItem(storageKey('thread'), app.threadId);
    app.taskId = localStorage.getItem(storageKey(`task-${app.threadId}`));
  }
  await refreshState(true);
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
    const jobs = state.queue?.jobs || [];
    const task = jobs.find((job) => taskIdentifier(job) === app.taskId) || [...jobs].sort((a, b) => (Number(b.createdAt || b.created_at || b.sequence || 0) - Number(a.createdAt || a.created_at || a.sequence || 0))).at(0) || null;
    if (task) {
      app.taskId = taskIdentifier(task);
      localStorage.setItem(storageKey(`task-${threadId}`), app.taskId);
    }
    renderTask(task, state.session?.turns || []);
    $('connection-status').textContent = 'State polling · connected';
    await refreshArtifacts();
  } finally { app.polling = false; }
}
function renderTask(task, turns) {
  app.task = task;
  app.turns = turns;
  const labels = { running: 'Running', queued: 'Queued', waiting: 'Waiting for review', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed', unconfirmed: 'Needs confirmation' };
  $('task-status').textContent = labels[task?.status] || 'Ready';
  $('task-status').className = `pill ${task?.status || ''}`;
  const attempts = turns.filter((turn) => !app.taskId || turn.taskId === app.taskId);
  const latest = attempts.at(-1);
  const reply = task?.reply || latest?.reply || latest?.text || '';
  $('empty-state').hidden = !!task;
  $('current-reply').hidden = !reply && !task?.error;
  $('current-reply').textContent = task?.error ? `Execution stopped: ${typeof task.error === 'string' ? task.error : JSON.stringify(task.error)}` : reply;
  const activeFinal = Number(task?.stepIndex ?? latest?.stepIndex ?? 0) > 0;
  $('outline-step').classList.toggle('current', !activeFinal);
  $('deliver-step').classList.toggle('current', activeFinal);
  $('review-controls').hidden = task?.status !== 'waiting';
  $('feedback-controls').hidden = !['completed', 'failed'].includes(task?.status);
  $('revision-count').textContent = `${Number(task?.reviseCount || 0)} of 10 revisions used · Only the included revision has a matching tape.`;
  $('revise-task').disabled = app.action || Number(task?.reviseCount || 0) >= 10;
  $('confirm-task').disabled = app.action;
  $('cancel-task').disabled = app.action;
  $('send-task').disabled = app.action || !app.threadId || ['running', 'queued', 'waiting'].includes(task?.status);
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
async function uploadReference(path, content) {
  let result;
  try { result = await api(`/workspace/files?path=${encodeURIComponent(path)}`, { method: 'PUT', textBody: content }); }
  catch (error) {
    if (!error.message.startsWith('FILE_EXISTS:') && !error.message.startsWith('HTTP 409:') && !error.message.includes('already exists')) throw error;
    const existing = await api(`/workspace/read?path=${encodeURIComponent(path)}`);
    if (existing.content !== content) throw new Error('The existing reference differs. Upload a new filename.');
    result = existing;
  }
  app.attachments = app.attachments.filter((file) => file.path !== path);
  app.attachments.push({ path, sha256: result.sha256 });
  renderAttachments();
  notice('Reference stored in your read-only input area.');
}
async function refreshArtifacts() {
  if (!app.token) return;
  const { entries = [] } = await api('/workspace?path=outputs');
  if (!app.token) return;
  $('artifact-list').replaceChildren();
  const files = entries.filter((entry) => entry.type !== 'directory' && entry.type !== 'dir');
  for (const file of files) {
    const path = file.path || `outputs/${file.name}`;
    const button = element('button', undefined, 'artifact-item');
    button.type = 'button';
    button.setAttribute('aria-label', `Open artifact ${file.name || path}`);
    button.append(element('span', 'MD', 'file-icon'));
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
  } else if (!app.artifact || !files.some((file) => (file.path || `outputs/${file.name}`) === app.artifact.path)) {
    await showArtifact(files.at(-1).path || `outputs/${files.at(-1).name}`);
  }
}
async function showArtifact(path) {
  const artifact = await api(`/workspace/read?path=${encodeURIComponent(path)}`);
  if (!app.token) return;
  app.artifact = { ...artifact, path };
  $('artifact-name').textContent = path.split('/').at(-1);
  $('artifact-content').textContent = artifact.content || '';
  $('artifact-sha').textContent = artifact.sha256 || '';
  $('artifact-preview').hidden = false;
}
async function action(operation) {
  if (app.action) return;
  app.action = true;
  renderTask(app.task, app.turns);
  notice('');
  try { await operation(); await refreshState(true); }
  catch (error) { notice(error.message, true); }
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
    button.addEventListener('click', () => {
      app.queueItem = item;
      $('annotation-title').textContent = `Review ${String(id).slice(0, 12)}`;
      $('queue-context').textContent = item.text || JSON.stringify({ taskId: item.taskId, traceId: item.traceId, reasons: item.reasons }, null, 2);
      $('save-annotation').disabled = false;
      $('annotation-result').textContent = '';
      refreshReview().catch((error) => notice(error.message, true));
    });
    $('review-queue').append(button);
  }
  if (!items.length) $('review-queue').append(element('p', 'No feedback items yet. Report a problem from a completed task.', 'empty-message'));
  $('dataset-count').textContent = cases.length;
  $('dataset-list').replaceChildren();
  for (const item of cases) {
    const row = element('article', undefined, 'dataset-item');
    row.append(element('strong', item.id || item.name || 'Regression case'), element('p', item.openNote || item.open_note || item.note || 'Reviewer-approved case'), element('code', JSON.stringify(item.assertionSpec || item.assertion_spec || item.assertions || {}, null, 2)));
    $('dataset-list').append(row);
  }
  if (!cases.length) $('dataset-list').append(element('p', 'Reviewed assertions will appear here.', 'empty-message'));
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    const { token, user } = await api('/auth/login', { method: 'POST', authenticated: false, body: { username: $('username').value, password: $('password').value } });
    app.token = token;
    localStorage.setItem('eval-trace-token', token);
    await startSession(user);
  } catch (error) { $('login-error').textContent = error.message; }
  finally { button.disabled = false; }
});
$('logout').addEventListener('click', async () => { try { await api('/auth/logout', { method: 'POST', body: {} }); } catch {} showLogin(); });
$('work-tab').addEventListener('click', () => setView('work'));
$('review-tab').addEventListener('click', () => setView('review'));
$('refresh-review').addEventListener('click', () => refreshReview().catch((error) => notice(error.message, true)));
$('new-session').addEventListener('click', () => action(async () => {
  const { id } = await api('/sessions', { method: 'POST', body: { name: `Replay session ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` } });
  app.threadId = id;
  app.taskId = null;
  app.task = null;
  app.attachments = [];
  $('feedback-result').textContent = '';
  localStorage.removeItem(storageKey(`task-${id}`));
  renderAttachments();
  await refreshSessions();
}));
$('message-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!app.threadId) return;
  action(async () => {
    const id = crypto.randomUUID();
    const result = await api('/messages', { method: 'POST', body: { threadId: app.threadId, clientMessageId: id, text: $('prompt').value, attachments: app.attachments.map((file) => file.path) } });
    app.taskId = result.taskId;
    localStorage.setItem(storageKey(`task-${app.threadId}`), app.taskId);
    $('feedback-result').textContent = '';
  });
});
$('confirm-task').addEventListener('click', () => action(() => api('/tasks/confirm', { method: 'POST', body: taskBody() })));
$('revise-task').addEventListener('click', () => action(async () => {
  if (!$('revision-text').value.trim()) throw new Error('Add revision instructions before revising.');
  await api('/tasks/revise', { method: 'POST', body: taskBody({ text: $('revision-text').value }) });
}));
$('cancel-task').addEventListener('click', () => action(() => api('/tasks/cancel', { method: 'POST', body: taskBody() })));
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
    if (file.size > 256 * 1024) throw new Error('Reference exceeds the 256 KiB limit.');
    if (!/\.(md|txt)$/i.test(file.name) || !/^[\w. -]+$/.test(file.name)) throw new Error('Use a simple .md or .txt filename.');
    if (app.attachments.length >= 4) throw new Error('At most four references per task.');
    await uploadReference(`inputs/uploads/${file.name}`, await file.text());
    notice('Reference uploaded. A replay request must exactly match an included tape.');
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
$('annotation-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!app.queueItem) return;
  const button = $('save-annotation');
  button.disabled = true;
  $('annotation-result').textContent = '';
  try {
    const assertionSpec = { layer: 'L1', expectedStatus: 'completed' };
    if ($('must-include').value.trim()) assertionSpec.mustInclude = [$('must-include').value.trim()];
    if ($('must-exclude').value.trim()) assertionSpec.mustExclude = [$('must-exclude').value.trim()];
    if ($('must-read-skill').value.trim()) assertionSpec.mustReadSkill = $('must-read-skill').value.trim();
    if (!assertionSpec.mustInclude && !assertionSpec.mustExclude && !assertionSpec.mustReadSkill) throw new Error('Add a required phrase, excluded phrase, or required skill to make this regression specific.');
    await api('/admin/annotations', { method: 'POST', body: { queueId: app.queueItem.queueId || app.queueItem.id, verdict: Number(document.querySelector('input[name="verdict"]:checked').value), openNote: $('open-note').value, correctedOutput: $('corrected-output').value, assertionSpec } });
    $('annotation-result').textContent = 'Regression case saved with an executable L1 assertion.';
    await refreshReview();
  } catch (error) { $('annotation-result').textContent = error.message; }
  finally { button.disabled = false; }
});

if (app.token) {
  api('/auth/me').then((result) => startSession(result.user || result)).catch(() => showLogin());
} else showLogin();
