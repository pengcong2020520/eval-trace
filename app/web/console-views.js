/** View-only formatting. Every metric comes from an authenticated API response. */
export function spanTimeline(spans) {
  const time = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const nodes = spans.map((span, index) => {
    const valid = time(span.startMs) && time(span.endMs) && span.endMs >= span.startMs;
    return { span, index, valid, durationMs: valid ? span.endMs - span.startMs : null, parent: null, note: valid ? '' : 'Timing unavailable or invalid' };
  });
  const byId = new Map();
  for (const node of nodes) if (typeof node.span.spanId === 'string') byId.set(node.span.spanId, [...(byId.get(node.span.spanId) || []), node]);
  for (const node of nodes) {
    if (!node.span.parentSpanId) continue;
    const matches = byId.get(node.span.parentSpanId) || [];
    if (matches.length === 1 && matches[0] !== node) node.parent = matches[0];
    else node.note = [node.note, matches[0] === node ? 'Cyclic parent' : matches.length > 1 ? 'Parent ambiguous' : 'Parent not retained'].filter(Boolean).join(' · ');
  }
  // Break a cycle before walking. No hierarchy is inferred from timestamps.
  for (const node of nodes) {
    const visited = new Set([node]); let ancestor = node.parent;
    while (ancestor && !visited.has(ancestor)) { visited.add(ancestor); ancestor = ancestor.parent; }
    if (ancestor) { node.parent = null; node.note = [node.note, 'Cyclic parent'].filter(Boolean).join(' · '); }
  }
  const valid = nodes.filter((node) => node.valid), startMs = valid.length ? Math.min(...valid.map((node) => node.span.startMs)) : null;
  const endMs = valid.length ? Math.max(...valid.map((node) => node.span.endMs)) : null;
  const extentMs = startMs === null ? null : endMs - startMs;
  const order = (a, b) => (time(a.span.startMs) ? a.span.startMs : Infinity) - (time(b.span.startMs) ? b.span.startMs : Infinity) || a.index - b.index;
  const children = new Map();
  for (const node of nodes) children.set(node.parent, [...(children.get(node.parent) || []), node]);
  const rows = [];
  function visit(parent, depth) {
    for (const node of (children.get(parent) || []).sort(order)) {
      const outside = node.valid && node.parent?.valid && (node.span.startMs < node.parent.span.startMs || node.span.endMs > node.parent.span.endMs);
      rows.push({ ...node, depth, parent: node.parent?.span || null,
        note: [node.note, outside ? 'Outside parent interval' : ''].filter(Boolean).join(' · '),
        offsetMs: node.valid ? node.span.startMs - startMs : null,
        leftPercent: node.valid ? extentMs ? (node.span.startMs - startMs) / extentMs * 100 : 0 : null,
        widthPercent: node.valid ? extentMs ? node.durationMs / extentMs * 100 : 0 : null });
      visit(node, depth + 1);
    }
  }
  visit(null, 0);
  return { rows, startMs, endMs, extentMs };
}

export function createConsoleViews({ $, app, api, element, notice }) {
  let traces = [], selectedTrace = null, evaluationBusy = false, proposalSeq = 0;
  const pendingApprovals = new Set();
  const scalar = (value) => value === null || value === undefined ? 'Unavailable' : typeof value === 'number' ? Number.isFinite(value) ? String(value) : 'Unavailable' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);
  const money = (value, currency) => typeof value === 'number' && Number.isFinite(value) && currency ? `${currency} ${value}` : 'Unavailable';
  const reasons = (value) => Array.isArray(value) && value.length ? value.join(' · ') : 'No result has been supplied.';
  const jsonText = (value) => JSON.stringify(value, (key, item) => /^(authorization|password|api_key|apiKey|access_token|accessToken|secret|cookie)$/i.test(key) ? '[hidden by viewer]' : typeof item === 'string' ? item.replace(/Bearer\s+[A-Za-z0-9._-]{8,}|\bsk-[A-Za-z0-9_-]{12,}/gi, '[redacted]') : item, 2)?.slice(0, 16384) || 'No payload supplied.';
  function facts(target, entries) {
    const list = element('dl', undefined, 'fact-list');
    for (const [label, value] of entries) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); list.append(row); }
    $(target).replaceChildren(list);
  }
  function empty(target, text) { $(target).replaceChildren(element('p', text, 'empty-message')); }
  function table(target, headings, rows) {
    const wrap = element('div', undefined, 'table-wrap'), table = element('table', undefined, 'data-table'), head = element('thead'), hr = element('tr'), body = element('tbody');
    for (const title of headings) { const cell = element('th', title); cell.scope = 'col'; hr.append(cell); } head.append(hr);
    for (const values of rows) { const row = element('tr'); values.forEach((value, index) => { const cell = element('td', scalar(value)); cell.dataset.label = headings[index] || ''; row.append(cell); }); body.append(row); }
    table.append(head, body); wrap.append(table); $(target).replaceChildren(wrap);
  }
  function reset() {
    traces = []; selectedTrace = null;
    for (const id of ['runtime-facts', 'usage-facts', 'model-routing', 'trace-list', 'eval-runs', 'eval-stage-controls', 'rollout-facts', 'rollout-versions', 'rollout-stage-controls', 'ab-arms', 'ab-evidence', 'flywheel-facts', 'audit-list', 'guardrail-evidence', 'pareto-evidence', 'knowledge-proposals']) $(id).replaceChildren();
    proposalSeq++; pendingApprovals.clear(); $('knowledge-proposal-panel').hidden = true; $('knowledge-proposal-result').textContent = '';
    $('promote-candidate').disabled = true; $('rollback-candidate').disabled = true;
    $('signed-preview-panel').hidden = true; $('preview-frame').src = 'about:blank';
  }
  function renderContext(workbench, usage = {}) {
    app.context = workbench;
    const runtime = workbench.runtime || {}, budget = workbench.budget || {}, total = usage.total || {};
    const replay = workbench.mode === 'replay';
    $('mode-label').textContent = replay ? 'Deterministic replay' : workbench.mode === 'native' ? 'Native SDK' : scalar(workbench.mode);
    $('sidebar-mode').textContent = replay ? 'REPLAY MODE' : 'RUNTIME MODE';
    $('sidebar-evidence').textContent = replay ? 'Protocol fixtures provide repeatable contract results.' : 'Model, isolation and billing state are reported by the server.';
    $('demo-hint').textContent = replay ? 'Fixed replay scenario. Editing the prompt requires a matching tape.' : 'The configured native SDK executes this task. Server permissions and budgets apply.';
    $('evidence-note').textContent = replay ? 'Persisted protocol fixtures. Token metadata is not a live bill or a production quality score.' : 'Cash cost, list cost and provider allowance are separate. Subscription allocation can remain unknown.';
    $('demo-reference').hidden = !replay;
    const capabilities = workbench.capabilities || {};
    $('upload').accept = capabilities.images === true ? '.md,.txt,.png,.jpg,.jpeg,.webp,.gif' : '.md,.txt';
    facts('runtime-facts', [['Mode', workbench.mode], ['Storage', workbench.storageMode], ['Active owners', runtime.activeOwners], ['Runtime limit', runtime.limit], ['Runtime uid', runtime.uid], ['OS isolation verified', runtime.isolationVerified]]);
    facts('usage-facts', [['Input tokens', budget.inputTokens ?? total.inputTokens], ['Output tokens', budget.outputTokens ?? total.outputTokens], ['Token limit', budget.limitTokens], ['Budget percent', budget.percent === null || budget.percent === undefined ? null : `${budget.percent}%`], ['Cash cost', money(budget.cashCost ?? total.estimatedCost, budget.currency || total.currency)], ['List cost', money(budget.listCost, budget.currency)], ['Allowance (provider units)', budget.reportedAllowance], ['Subscription allocation', money(budget.subscriptionAllocation, budget.currency)], ['Cost source', budget.cashCostSource || budget.source || total.source]]);
    $('model-routing').replaceChildren(element('span', `Model: ${scalar(workbench.selectedModel)}`), element('span', `Route: ${scalar(workbench.modelSource)}`), element('span', `Agent: ${scalar(workbench.agent?.version)}`));
    if (workbench.agent?.hash) { const hash = element('span', `Hash: ${workbench.agent.hash.slice(0, 12)}`); hash.title = workbench.agent.hash; $('model-routing').append(hash); }
    $('budget-alert').hidden = !(budget.exceeded || budget.downgraded);
    $('budget-alert').textContent = budget.exceeded ? 'Budget exhausted. Queued work remains saved; in-flight work is not presented as a new dispatch.' : 'Budget downgrade active. The server selects the lower-cost route.';
  }
  async function refreshContext() {
    const token = app.token;
    const [workbench, usage] = await Promise.all([api('/workbench'), api('/usage?period=today')]);
    if (app.token !== token) return;
    renderContext(workbench, usage);
  }
  function traceRow(trace) {
    const button = element('button', undefined, `trace-button${trace.traceId === selectedTrace ? ' active' : ''}`); button.type = 'button';
    button.setAttribute('aria-label', `Inspect trace ${trace.traceId}`);
    button.append(element('strong', `Step ${Number.isInteger(trace.stepIndex) ? trace.stepIndex + 1 : 'unknown'} · ${scalar(trace.reasoningMode || 'unavailable')}`), element('small', trace.traceId), element('small', `${scalar(trace.elapsedMs)} ms execution · ${scalar(trace.queueWaitMs)} ms queue`), element('small', `Source: ${scalar(trace.source)}`));
    button.addEventListener('click', () => { selectedTrace = trace.traceId; renderTraces(); }); return button;
  }
  function renderTraces() {
    $('trace-list').replaceChildren(...traces.map(traceRow));
    if (!traces.length) { empty('trace-list', app.threadId ? 'No recorded traces in this session.' : 'Select a session from the workbench first.'); empty('trace-inspector', 'A recorded trace is needed to inspect execution.'); return; }
    const trace = traces.find((row) => row.traceId === selectedTrace) || traces[0]; selectedTrace = trace.traceId;
    const panel = $('trace-inspector'); panel.replaceChildren(element('h2', `Step ${Number.isInteger(trace.stepIndex) ? trace.stepIndex + 1 : 'unknown'} execution`), element('p', `Trace ${trace.traceId}`, 'small muted'));
    const meta = element('dl', undefined, 'fact-list');
    for (const [label, value] of [['Machine execution, ms', trace.elapsedMs], ['Queue wait, ms', trace.queueWaitMs], ['Reasoning representation', trace.reasoningMode || 'unavailable'], ['Snapshot truncated', trace.truncated], ['Source', trace.source]]) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); meta.append(row); }
    panel.append(meta);
    if (trace.links?.length) { const links = element('div', undefined, 'button-row'); for (const link of trace.links) { const button = element('button', `Previous trace ${String(link.traceId || '').slice(0, 8)}`, 'button quiet'); button.type = 'button'; button.addEventListener('click', () => { if (traces.some((row) => row.traceId === link.traceId)) { selectedTrace = link.traceId; renderTraces(); } else notice('That linked trace is not in the loaded session snapshot.'); }); links.append(button); } panel.append(links); }
    const spans = Array.isArray(trace.snapshot?.spans) ? trace.snapshot.spans : [];
    if (!spans.length) panel.append(element('p', 'No child payload was retained for this trace.', 'empty-message'));
    const timeline = spanTimeline(spans), details = new Map();
    if (spans.length) {
      const section = element('section', undefined, 'trace-waterfall'); section.setAttribute('aria-label', 'Execution waterfall');
      section.append(element('h3', 'Execution waterfall'), element('p', 'Recorded spans, grouped by parent. Select a row to inspect its reported payload.', 'small muted'));
      const axis = element('div', undefined, 'waterfall-axis');
      axis.append(element('span', 'From first recorded start'), element('span', timeline.extentMs === null ? 'Time range unavailable' : `0–${timeline.extentMs} ms`)); section.append(axis);
      const list = element('ol', undefined, 'waterfall-list');
      for (const row of timeline.rows) {
        const span = row.span, type = span.attributes?.['langfuse.observation.type'] || 'span';
        const item = element('li'), button = element('button', undefined, 'waterfall-row'); button.type = 'button';
        button.dataset.spanIndex = String(row.index); button.setAttribute('aria-controls', `trace-span-${row.index}`); button.setAttribute('aria-pressed', 'false');
        const label = element('span', undefined, 'waterfall-label'); label.style.paddingInlineStart = `${Math.min(row.depth, 6) * 10}px`;
        label.append(element('strong', `${type} · ${span.name || 'unnamed'}`), element('small', row.durationMs === null ? 'Duration unavailable' : `${row.durationMs} ms · starts +${row.offsetMs} ms`));
        if (span.parentSpanId) label.append(element('small', `Parent: ${row.parent?.name || span.parentSpanId}`));
        if (row.note) label.append(element('small', row.note, 'waterfall-warning'));
        const track = element('span', undefined, 'waterfall-track'); track.setAttribute('aria-hidden', 'true');
        if (row.valid) {
          const bar = element('span', undefined, `waterfall-bar${row.durationMs === 0 ? ' point' : ''}${span.status === 'ERROR' ? ' error' : ''}`);
          bar.style.left = `${row.leftPercent}%`; bar.style.width = `${row.widthPercent}%`; track.append(bar);
        } else track.append(element('span', 'Unavailable', 'waterfall-unavailable'));
        button.append(label, track); item.append(button); list.append(item);
        button.addEventListener('click', () => {
          for (const other of list.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
          const detail = details.get(row.index); detail.open = true;
          const summary = detail.querySelector('summary'); summary.focus({ preventScroll: true }); detail.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        });
      }
      section.append(list); panel.append(section);
    }
    for (const row of timeline.rows) {
      const span = row.span;
      const attrs = span.attributes || {}, payload = attrs['tool.payload_bytes'], fed = attrs['tool.fed_bytes'];
      const finish = attrs['gen_ai.response.finish_reasons'];
      const bloated = typeof payload === 'number' && payload > 16384 || finish === 'length' || Array.isArray(finish) && finish.includes('length');
      const detail = element('details', undefined, `trace-child${bloated ? ' bloated' : ''}`);
      detail.id = `trace-span-${row.index}`; details.set(row.index, detail);
      const type = attrs['langfuse.observation.type'] || 'span'; detail.append(element('summary', `${type} · ${span.name || 'unnamed'} · ${scalar(span.status)}`));
      const list = element('dl', undefined, 'fact-list');
      for (const [label, value] of [['Duration, ms', row.durationMs], ['TTFT, ms', attrs['latency.ttft_ms']], ['Payload bytes', payload], ['Fed bytes', fed], ['Reasoning mode', attrs['gen_ai.reasoning.mode'] || 'unavailable']]) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); list.append(row); }
      detail.append(list);
      const columns = element('div', undefined, 'context-columns');
      for (const [title, value] of [['Reported input', attrs['langfuse.observation.input'] ?? attrs['tool.raw_arguments']], ['Reported output', attrs['langfuse.observation.output']]]) { const column = element('div'); column.append(element('h3', title), element('pre', typeof value === 'string' ? value.slice(0, 16384) : jsonText(value))); columns.append(column); }
      detail.append(columns, element('p', 'A reported summary is not original raw reasoning. Display is capped at 16,384 characters.', 'small muted'));
      const raw = element('details', undefined, 'run-detail'); raw.append(element('summary', 'Reported attributes'), element('pre', jsonText(attrs))); detail.append(raw); panel.append(detail);
    }
  }
  async function refreshTraces() {
    if (!app.threadId) { traces = []; renderTraces(); return; }
    const thread = app.threadId, token = app.token;
    try { const data = await api(`/traces?threadId=${encodeURIComponent(thread)}`); if (token !== app.token || thread !== app.threadId) return; traces = data.traces || []; if (!traces.some((trace) => trace.traceId === selectedTrace)) selectedTrace = traces[0]?.traceId || null; $('trace-source').textContent = `Trace source: ${scalar(data.source || traces[0]?.source)}`; renderTraces(); }
    catch (error) { if (token !== app.token) return; empty('trace-list', `Diagnostics unavailable: ${error.message}`); empty('trace-inspector', 'No substitute trace has been generated.'); }
  }
  async function queueContext(item) {
    const data = await api(`/admin/queue/${encodeURIComponent(item.queueId || item.id)}`);
    return data.item || data;
  }
  function renderEvaluation(data) {
    $('eval-source').textContent = scalar(data.source || data.runs?.at(-1)?.source);
    const runs = data.runs || [], capabilities = data.capabilities || {};
    $('eval-stage-controls').replaceChildren();
    for (const stage of ['L1', 'security', 'L2', 'L3']) {
      const capability = capabilities[stage] || {}, control = element('div', undefined, 'stage-control'), button = element('button', `Run ${stage}`, 'button secondary'); button.type = 'button';
      const running = runs.some((run) => run.stage === stage && ['queued', 'running'].includes(run.status));
      button.disabled = capability.available !== true || running;
      control.append(button, element('p', running ? 'A server run is already in progress.' : capability.available === true ? 'Available from the configured harness.' : reasons(capability.reasonCodes)));
      button.addEventListener('click', async () => { button.disabled = true; try { await api('/admin/evals', { method: 'POST', body: { stage } }); await refreshEvaluation(); } catch (error) { notice(error.message, true); } });
      $('eval-stage-controls').append(control);
    }
    if (!runs.length) empty('eval-runs', 'No evaluation has run yet. Available stages can be started above.');
    else {
      table('eval-runs', ['Stage / ID', 'Status / source', 'Samples', 'Passed', 'Failed'], runs.map((run) => [`${run.stage} · ${run.id}`, `${run.status} · ${scalar(run.source)}`, run.sampleCount, run.passed, run.failed]));
      for (const run of runs) {
        const detail = element('details', undefined, 'run-detail'), cacheHitRate = run.tokenEfficiency?.cacheHitRate;
        detail.append(element('summary', `Reported provenance and cost: ${run.id}`), element('pre', jsonText({
          'Model API calls': run.modelApiCalls ?? 'Unavailable',
          'Native API calls': run.nativeModelApiCalls ?? (run.knownPartialNativeModelApiCalls == null ? 'Unavailable' : `Unavailable; ${run.knownPartialNativeModelApiCalls} observed`),
          'Judge API calls': run.judgeApiCalls ?? 'Unavailable',
          'Cache hit rate': typeof cacheHitRate === 'number' && Number.isFinite(cacheHitRate) ? `${(cacheHitRate * 100).toFixed(1)}%` : 'Unavailable',
          nativeModelApiCallsReasonCodes: run.nativeModelApiCallsReasonCodes || [],
          costBasis: run.costBasis, calibration: run.calibration, versionProvenance: run.versionProvenance, reasonCodes: run.reasonCodes,
        })));
        $('eval-runs').append(detail);
      }
    }
    // The live runner emits `candidates`. Older persisted runs may still carry `points`, so read that as a legacy alias.
    const paretoPoints = Array.isArray(data.pareto?.candidates) ? data.pareto.candidates : Array.isArray(data.pareto?.points) ? data.pareto.points : null;
    if (data.pareto?.available === true && paretoPoints) {
      table('pareto-evidence', ['Candidate', 'Accuracy', 'Coverage', 'P95', 'Cost basis'], paretoPoints.map((point) => [point.id, point.accuracy, point.coverage, point.p95LatencySec === undefined ? point.p95LatencyMs === undefined ? null : `${point.p95LatencyMs} ms` : `${point.p95LatencySec} s`, point.costPerValidCny === undefined ? point.costPerValidUsd === undefined ? point.costPerValid : `USD ${point.costPerValidUsd}` : `CNY ${point.costPerValidCny}`]));
    } else empty('pareto-evidence', `Pareto unavailable: ${reasons(data.pareto?.reasonCodes)}`);
  }
  function renderRollout(data) {
    app.rollout = data; const policy = data.policy;
    $('rollout-mode').textContent = scalar(policy?.mode);
    $('rollback-candidate').disabled = !policy;
    facts('rollout-facts', [['Weight, percent', policy?.weight], ['Policy revision', policy?.revision], ['Rollback epoch', policy?.rollbackEpoch], ['Experiment', policy?.experimentId], ['Window start', policy?.windowStart], ['Window end', policy?.windowEnd]]);
    $('rollout-versions').replaceChildren();
    for (const version of data.versions || []) { const card = element('div', undefined, 'version-card'); card.append(element('strong', version.version || version.id || 'Registered version'), element('code', version.hash)); $('rollout-versions').append(card); }
    $('rollout-stage-controls').replaceChildren();
    for (const raw of data.availableStages || []) {
      const stage = typeof raw === 'string' ? { stage: raw, label: raw, available: true } : raw;
      const group = element('div', undefined, 'stage-control'), button = element('button', `Advance ${stage.label || stage.stage}`, 'button secondary'); button.type = 'button';
      button.disabled = stage.available !== true || !Number.isSafeInteger(policy?.revision);
      group.append(button, element('p', stage.available === true ? 'The server rechecks eligibility.' : reasons(stage.reasonCodes)));
      button.addEventListener('click', async () => { button.disabled = true; try { await api('/admin/rollout/advance', { method: 'POST', body: { stage: stage.stage, expectedRevision: policy.revision } }); await refreshEvaluation(); } catch (error) { notice(error.message, true); } }); $('rollout-stage-controls').append(group);
    }
    $('guardrail-evidence').replaceChildren(element('pre', jsonText(data.guardrails)));
  }
  function renderAB(data) {
    app.ab = data; $('ab-status').textContent = scalar(data.status);
    const arms = data.arms || [];
    if (arms.length) table('ab-arms', ['Variant', 'Tasks', 'Users', 'Adopted', 'Cost'], arms.map((arm) => [arm.variant || arm.agent_variant, arm.tasks ?? arm.tasksTotal, arm.users ?? arm.uniqueUsers, arm.adopted ?? arm.adoptedCount, money(arm.cost, arm.currency)]));
    else empty('ab-arms', 'No eligible arms have been reported.');
    facts('ab-evidence', [['Decision provenance', data.provenance], ['User-cluster p-value', data.significance?.pValue], ['User-mean difference', data.significance?.difference], ['Minimum users per arm', data.minUsersPerArm], ['Can promote', data.canPromote]]);
    $('promotion-reasons').textContent = data.canPromote === true ? 'Fresh evidence is required again at promotion time.' : reasons(data.reasonCodes);
    $('promote-candidate').disabled = data.canPromote !== true;
  }
  function renderFlywheel(data) {
    $('flywheel-source').textContent = scalar(data.source);
    const rows = [];
    function collect(value, prefix = '', depth = 0) { if (!value || typeof value !== 'object' || depth > 2) return; for (const [key, child] of Object.entries(value)) { if (key === 'source') continue; const label = `${prefix}${key.replace(/([A-Z])/g, ' $1')}`; if (typeof child === 'number' || child === null || typeof child === 'boolean') rows.push([label, child]); else if (child && typeof child === 'object' && !Array.isArray(child)) collect(child, `${label} / `, depth + 1); } }
    collect(data); if (rows.length) facts('flywheel-facts', rows); else empty('flywheel-facts', 'No flywheel counters have been supplied.');
  }
  function renderAudit(data) {
    const items = data.items || data.events || []; $('audit-list').replaceChildren();
    for (const event of items) { const row = element('article', undefined, 'audit-item'); row.append(element('strong', event.action || event.type || event.reason || 'Recorded action'), element('p', `Actor: ${scalar(event.actorId || event.actor_id)} · ${scalar(event.createdAt || event.created_at)}`)); $('audit-list').append(row); }
    if (!items.length) empty('audit-list', 'No administrative changes have been recorded.');
  }
  async function digest(text) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join(''); }
  function approvalFailure(error) {
    const message = String(error.message || 'The request did not complete.').replace(/:\s*\[object Object\]/g, ''), code = message.match(/^[A-Z][A-Z0-9_]+/)?.[0];
    const reasons = { KB_REVISION_CONFLICT: 'The knowledgebase changed after this proposal. Ask the author for a fresh revision.', PROPOSAL_HASH_MISMATCH: 'The proposal hash changed. Refresh the queue before reviewing again.', INTERNAL_ERROR: 'The server did not confirm completion. Refresh the queue before retrying.', ADMIN_REQUIRED: 'An administrator must confirm this revision.' };
    return reasons[code] ? `${reasons[code]} (${code})` : message;
  }
  function renderSharedProposals(data) {
    const panel = $('knowledge-proposal-panel'); panel.hidden = app.user?.role !== 'admin';
    if (panel.hidden) return;
    const list = $('knowledge-proposals'); list.replaceChildren();
    const proposals = Array.isArray(data.proposals) ? data.proposals : [];
    if (!proposals.length) { empty('knowledge-proposals', 'No knowledgebase revisions are waiting for approval.'); return; }
    for (const proposal of proposals) {
      const params = proposal.params || {}, token = app.token;
      const card = element('article', undefined, 'shared-proposal'); card.dataset.taskId = proposal.taskId || '';
      card.append(element('h3', `Review ${scalar(params.documentId)}`), element('p', proposal.reason || 'No reason was supplied.', 'proposal-reason'));
      const meta = element('dl', undefined, 'fact-list');
      for (const [label, value] of [['Source owner', proposal.ownerId], ['Source task', proposal.sourceTaskId], ['Proposal task', proposal.taskId], ['Base revision', params.expectedRevision], ['Base SHA-256', params.expectedSha256], ['Proposed content SHA-256', params.contentSha256], ['Proposal SHA-256', params.proposalHash]]) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); meta.append(row); }
      card.append(meta, element('h4', 'Proposed complete content'));
      const content = element('pre', typeof params.content === 'string' ? params.content : 'No content supplied.', 'proposal-content'); content.setAttribute('aria-label', 'Proposed knowledgebase content');
      const verification = element('p', 'Verifying the displayed content hash…', 'small muted'), button = element('button', 'Approve exact revision', 'button primary'); button.type = 'button'; button.disabled = true;
      card.append(content, verification, button); list.append(card);
      const valid = proposal.workflow === 'kb-submit-revision' && typeof proposal.ownerId === 'string' && typeof proposal.taskId === 'string' && typeof params.documentId === 'string' && typeof params.content === 'string' && Number.isSafeInteger(params.expectedRevision) && params.expectedRevision >= 1 && [params.expectedSha256, params.contentSha256, params.proposalHash].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
      if (!valid) verification.textContent = 'Incomplete proposal metadata. Refresh before approving.';
      else Promise.all([digest(params.content), digest(JSON.stringify(['kb-revision/v1', params.documentId, params.expectedSha256, params.expectedRevision, params.contentSha256]))]).then(([contentHash, bindingHash]) => {
        if (token !== app.token || !card.isConnected || app.user?.role !== 'admin') return;
        const verified = contentHash === params.contentSha256 && bindingHash === params.proposalHash;
        verification.textContent = verified ? 'Displayed content and proposal hashes verified. Approval applies this exact revision.' : 'The displayed content does not match its proposal hash. Refresh before approving.';
        button.disabled = !verified || pendingApprovals.has(proposal.taskId);
      }).catch(() => { if (card.isConnected) verification.textContent = 'Content hash verification is unavailable. Approval remains disabled.'; });
      button.addEventListener('click', async () => {
        if (button.disabled || pendingApprovals.has(proposal.taskId) || app.user?.role !== 'admin') return;
        const activeToken = app.token, result = $('knowledge-proposal-result'); pendingApprovals.add(proposal.taskId); button.disabled = true; result.textContent = ''; result.className = 'small';
        try {
          const approved = await api('/admin/proposals/confirm', { method: 'POST', body: { ownerId: proposal.ownerId, taskId: proposal.taskId, proposalHash: params.proposalHash } });
          if (activeToken !== app.token) return;
          if (approved.approved !== true || approved.document?.id !== params.documentId || approved.document.sha256 !== params.contentSha256 || approved.document.revision !== params.expectedRevision + 1) throw new Error('The server did not confirm the displayed revision hash.');
          result.textContent = `Revision approved: ${params.documentId} · SHA-256 ${params.contentSha256}`;
        } catch (error) { if (activeToken === app.token) { result.textContent = `Approval was not confirmed: ${approvalFailure(error)}`; result.className = 'small error-text'; } }
        finally { pendingApprovals.delete(proposal.taskId); if (activeToken === app.token && app.user?.role === 'admin') { await refreshSharedProposals(); refreshEvaluation(); } }
      });
    }
  }
  async function refreshSharedProposals() {
    if (app.user?.role !== 'admin') return;
    const token = app.token, sequence = ++proposalSeq;
    try { const data = await api('/admin/proposals'); if (token === app.token && sequence === proposalSeq) renderSharedProposals(data); }
    catch (error) { if (token === app.token && sequence === proposalSeq) { $('knowledge-proposal-panel').hidden = false; empty('knowledge-proposals', `Review queue unavailable: ${error.message}`); } }
  }
  async function refreshEvaluation() {
    if (app.user?.role !== 'admin' || evaluationBusy) return;
    const token = app.token, sequence = ++proposalSeq; evaluationBusy = true;
    try {
      const routes = ['/admin/evals', '/admin/rollout', '/admin/ab-metrics', '/admin/flywheel', '/admin/audit', '/admin/proposals'];
      const results = await Promise.allSettled(routes.map((route) => api(route)));
      if (token !== app.token) return;
      const renderers = [renderEvaluation, renderRollout, renderAB, renderFlywheel, renderAudit, renderSharedProposals], targets = ['eval-runs', 'rollout-facts', 'ab-evidence', 'flywheel-facts', 'audit-list', 'knowledge-proposals'];
      results.forEach((result, index) => { if (index === 5 && sequence !== proposalSeq) return; if (result.status === 'fulfilled') renderers[index](result.value); else { empty(targets[index], `${routes[index]} unavailable: ${result.reason.message}`); if (index === 0) { $('eval-source').textContent = 'Unavailable'; for (const button of $('eval-stage-controls').querySelectorAll('button')) button.disabled = true; } if (index === 1) { $('rollout-mode').textContent = 'Refresh unavailable'; $('rollback-candidate').disabled = !app.rollout?.policy; } if (index === 2) { $('ab-status').textContent = 'Unavailable'; $('ab-arms').replaceChildren(); $('promote-candidate').disabled = true; } if (index === 5) $('knowledge-proposal-panel').hidden = false; } });
    } finally { evaluationBusy = false; }
  }
  $('refresh-traces').addEventListener('click', refreshTraces);
  $('refresh-evaluation').addEventListener('click', refreshEvaluation);
  $('rollback-candidate').addEventListener('click', async () => { const button = $('rollback-candidate'); button.disabled = true; try { if (!$('rollback-reason').value.trim()) throw new Error('A halt reason is required.'); const result = await api('/admin/rollout/rollback', { method: 'POST', body: { reason: $('rollback-reason').value } }); $('rollback-result').textContent = result.localApplied === true ? `Local halt applied. Epoch ${scalar(result.rollbackEpoch)}. Persistence: ${scalar(result.persistence?.persisted ?? result.persistence)}.` : 'The server did not confirm a local halt.'; await refreshEvaluation(); } catch (error) { $('rollback-result').textContent = error.message; } });
  $('promote-candidate').addEventListener('click', async () => { const button = $('promote-candidate'); button.disabled = true; try { await api('/admin/rollout/promote', { method: 'POST', body: {} }); $('promotion-result').textContent = 'The server accepted promotion with fresh evidence.'; await refreshEvaluation(); } catch (error) { $('promotion-result').textContent = error.message; } });
  return { reset, refreshContext, refreshTraces, refreshEvaluation, queueContext, jsonText, scalar };
}
