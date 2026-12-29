import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { buildReplayRequest } from '../app/runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../app/scripts/replay-tap.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { runOfflineEvaluation } from '../app/scripts/offline-eval.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function api(app, route, { token, method = 'GET', body } = {}) {
  const response = await fetch(app.baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

async function waitForStatus(app, token, threadId, taskId, expectedStatus) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const response = await api(app, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
    assert.equal(response.status, 200);
    const task = response.data.queue.jobs.find((job) => job.id === taskId);
    if (task?.status === expectedStatus) return { task, state: response.data };
    if (task?.status === 'failed' && expectedStatus !== 'failed') {
      assert.fail(`Task failed unexpectedly: ${JSON.stringify(task.error)}`);
    }
    await delay(10);
  }
  assert.fail(`Task ${taskId} did not reach status ${expectedStatus}`);
}

async function writeReplayTape(tapeDir, request, text, tools = []) {
  await mkdir(tapeDir, { recursive: true });
  const fingerprint = computeRequestFingerprint(request);
  const events = [
    { type: 'response.output_text.delta', delta: text.slice(0, 24) },
    { type: 'response.output_text.delta', delta: text.slice(24) },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        model: 'handwritten-protocol-fixture',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        protocolEvidence: { tools },
      },
    },
  ];
  const bytes = Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  await writeFile(
    path.join(tapeDir, `${fingerprint}.json`),
    JSON.stringify(
      {
        schemaVersion: 1,
        fingerprint,
        request,
        provenance: {
          kind: 'handwritten-protocol-fixture',
          liveModel: false,
          created: '2026-12-06',
          purpose: 'Declarative pack contract test fixture.',
        },
        responseSha256: sha256(bytes),
        chunksBase64: [bytes.toString('base64')],
      },
      null,
      2,
    ),
  );
}

async function createOneStepPack(root) {
  const roleText = 'You are a concise office memo assistant. Return a Markdown memo starting with an H1 heading.';
  const bundle = {
    schemaVersion: '2.0',
    agent: {
      id: 'feishu-memo',
      name: 'Feishu direct memo assistant',
      version: '1.0.0',
    },
    role: 'role.md',
    skills: [],
    execution: {
      sandbox: 'read-only',
      approvalPolicy: 'never',
      nativeShell: false,
      nativeFileWrite: false,
    },
    tools: ['read_file'],
    workflow: {
      id: 'direct-memo',
      steps: [{ id: 'deliver', label: 'Direct delivery', confirm: false, writes: ['outputs'], checks: ['file-exists', 'format'] }],
    },
    scenes: {
      quality: { maxOutputTokens: 4096 },
      fast: { maxOutputTokens: 1024 },
    },
  };
  await writeFile(path.join(root, 'agent.json'), JSON.stringify(bundle, null, 2));
  await writeFile(path.join(root, 'role.md'), roleText);
  return { roleText, bundle };
}

test('catalogue contract supports schemaVersion 1.0/2.0, single-version packs, optional skills, and rejects invalid packs', async (t) => {
  const builtIn = loadVersionedCatalogue();
  assert.equal(builtIn.agentId, 'doc-architect');
  assert.equal(builtIn.versions.length, 2);
  assert.deepEqual(
    builtIn.variants[builtIn.stable].steps.map((step) => ({ id: step.id, confirm: step.confirm })),
    [
      { id: 'outline', confirm: true },
      { id: 'final', confirm: false },
    ],
  );
  assert.deepEqual(builtIn.variants[builtIn.stable].requiredSkills, ['spec-writer']);

  const singleDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-one-step-pack-'));
  t.after(() => rm(singleDir, { recursive: true, force: true }));
  await createOneStepPack(singleDir);

  const singleCatalogue = loadVersionedCatalogue({ root: singleDir });
  assert.equal(singleCatalogue.agentId, 'feishu-memo');
  assert.equal(singleCatalogue.versions.length, 1);
  assert.equal(singleCatalogue.stable, 'feishu-memo@1.0.0');
  assert.equal(singleCatalogue.candidate, null);
  assert.deepEqual(singleCatalogue.variants['feishu-memo@1.0.0'].requiredSkills, []);
  assert.deepEqual(
    singleCatalogue.variants['feishu-memo@1.0.0'].steps.map((step) => ({ id: step.id, confirm: step.confirm })),
    [{ id: 'deliver', confirm: false }],
  );

  // Reject invalid step counts (0 and 11), duplicate step IDs, and skill_read without declared skills.
  const badDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-bad-pack-'));
  t.after(() => rm(badDir, { recursive: true, force: true }));
  await writeFile(path.join(badDir, 'role.md'), 'Role text');

  const baseBad = {
    schemaVersion: '2.0',
    agent: { id: 'bad-pack', name: 'Bad pack', version: '1.0.0' },
    role: 'role.md',
    skills: [],
    execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
    tools: ['read_file'],
    workflow: { id: 'bad', steps: [{ id: 'deliver', confirm: false }] },
    scenes: { quality: { maxOutputTokens: 1024 } },
  };

  for (const mutated of [
    { ...baseBad, workflow: { id: 'bad', steps: [] } },
    { ...baseBad, workflow: { id: 'bad', steps: Array.from({ length: 11 }, (_, i) => ({ id: `step-${i}`, confirm: false })) } },
    { ...baseBad, workflow: { id: 'bad', steps: [{ id: 'dup', confirm: true }, { id: 'dup', confirm: false }] } },
    { ...baseBad, tools: ['skill_read', 'read_file'], skills: [] },
    { ...baseBad, schemaVersion: '3.0' },
  ]) {
    await writeFile(path.join(badDir, 'agent.json'), JSON.stringify(mutated));
    assert.throws(() => loadVersionedCatalogue({ root: badDir }), { code: 'CATALOGUE_INVALID' });
  }
});

test('1-step direct-delivery external Agent Pack completes in 1 step, writes artifact, and passes runner.mjs L1 evaluation', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-direct-pack-'));
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-direct-data-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  const { roleText } = await createOneStepPack(root);
  const prompt = 'Summarize weekly sprint decisions for the Feishu group.';
  const replyText = '# Weekly Sprint Memo\n\n- Decision: Ship declarative 1..N agent packs.\n- Owner: Platform team.\n';
  const tapeRequest = await buildReplayRequest({
    prompt,
    step: 'deliver',
    revision: '',
    attachments: [],
    allowedSteps: ['deliver'],
    instructions: roleText,
    skills: [],
  });
  await writeReplayTape(path.join(root, 'replay-tapes'), tapeRequest, replyText, []);

  const provider = createReplayProvider({ agentDir: root });
  const app = createApplication({ dataDir, provider });
  await app.listen();
  t.after(() => app.close());

  const login = await api(app, '/auth/login', { method: 'POST', body: { username: 'alice', password: 'local-demo' } });
  assert.equal(login.status, 200);
  const token = login.data.token;

  const workbench = await api(app, '/workbench', { token });
  assert.equal(workbench.status, 200);
  assert.equal(workbench.data.agent.id, 'feishu-memo');
  const admin = await api(app,'/auth/login',{method:'POST',body:{username:'admin',password:'local-demo'}});
  const gates = await api(app,'/admin/evals',{token:admin.data.token});
  assert.equal(gates.data.capabilities.L1.available,false);
  assert.deepEqual(gates.data.capabilities.L1.reasonCodes,['EVALUATION_CORE_EMPTY']);
  const blocked = await api(app,'/admin/evals',{token:admin.data.token, method:'POST', body:{stage:'L1'}});
  assert.equal(blocked.status,409);
  const demo = await api(app, '/demo-scenario', { token });
  assert.deepEqual(demo.data, {prompt:'',revision:'',attachments:[]});
  assert.deepEqual(
    workbench.data.workflow.steps.map((step) => ({ id: step.id, confirm: step.confirm })),
    [{ id: 'deliver', confirm: false }],
  );

  const session = await api(app, '/sessions', { token, method: 'POST', body: { name: 'Direct delivery' } });
  assert.equal(session.status, 201);
  const threadId = session.data.id;

  const submitted = await api(app, '/messages', {
    token,
    method: 'POST',
    body: { threadId, clientMessageId: 'direct-1', text: prompt },
  });
  assert.equal(submitted.status, 202);

  const { task, state } = await waitForStatus(app, token, threadId, 'direct-1', 'completed');
  assert.equal(task.stepIndex, 0);
  assert.equal(task.stepId, 'deliver');
  assert.equal(task.totalSteps, 1);
  assert.equal(state.session.turns.length, 1);
  assert.equal(task.artifacts.length, 1);
  assert.match(task.artifacts[0].path, /^outputs\/.+\.md$/);

  const stored = await api(app, `/workspace/read?path=${encodeURIComponent(task.artifacts[0].path)}`, { token });
  assert.equal(stored.status, 200);
  assert.equal(stored.data.content, replyText);
  assert.equal(stored.data.sha256, task.artifacts[0].sha256);

  const foreignWorkflow = await api(app, '/tasks/propose', {
    method: 'POST', token,
    body: {threadId, sourceTaskId:'direct-1', workflow:'write-spec', params:{text:prompt}, reason:'Unexpected workflow'},
  });
  assert.equal(foreignWorkflow.status,403);
  assert.equal(foreignWorkflow.data.error.code,'PROPOSAL_PERMISSION_DENIED');

  // Verify unified runner.mjs evaluates this 1-step direct-delivery pack cleanly.
  const evalReport = await runEvaluation({
    baseUrl: app.baseUrl,
    dataset: [
      {
        id: 'feishu-direct-delivery-l1',
        prompt,
        l1Assertions: {
          layer: 'L1',
          expectedStatus: 'completed',
          minOutputFiles: 1,
          mustInclude: ['Weekly Sprint Memo', 'declarative 1..N agent packs'],
        },
      },
    ],
    mode: 'fixture',
  });
  assert.equal(evalReport.sampleCount, 1);
  assert.equal(evalReport.passed, 1, JSON.stringify(evalReport));
  assert.equal(evalReport.failed, 0);
  assert.equal(evalReport.results[0].trials[0].status, 'completed');

  // Verify offline-eval.mjs reuses the same unified trial loop for external --agent-dir packs.
  const suiteFile = path.join(root, 'direct-suite.json');
  await writeFile(
    suiteFile,
    JSON.stringify([
      {
        id: 'feishu-direct-offline-l1',
        prompt,
        l1Assertions: {
          layer: 'L1',
          expectedStatus: 'completed',
          minOutputFiles: 1,
          mustInclude: ['Weekly Sprint Memo', 'declarative 1..N agent packs'],
        },
      },
    ]),
  );
  const offlineReport = await runOfflineEvaluation({ suiteFile, reportFile: null, agentDir: root });
  assert.equal(offlineReport.sampleCount, 1);
  assert.equal(offlineReport.passed, 1, JSON.stringify(offlineReport));
  assert.equal(offlineReport.failed, 0);
});

test('3-step workflow with 2 confirmation gates pauses, confirms, revises at step 1, confirms to completion, and passes runner.mjs', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-three-step-pack-'));
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-three-step-data-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  const versionDir = path.join(root, 'editorial-flow@1.0.0');
  await mkdir(path.join(versionDir, 'skills', 'editorial-core'), { recursive: true });
  await mkdir(path.join(versionDir, 'skills', 'style-notes'), { recursive: true });
  await writeFile(path.join(versionDir, 'role.md'), 'Follow the 3-step editorial workflow.');
  await writeFile(path.join(versionDir, 'skills', 'editorial-core', 'SKILL.md'), '# Editorial Core\nVerify every fact.');
  await writeFile(path.join(versionDir, 'skills', 'style-notes', 'SKILL.md'), '# Style Notes\nOptional tone tips.');
  await writeFile(
    path.join(versionDir, 'agent.json'),
    JSON.stringify({
      schemaVersion: '2.0',
      agent: { id: 'editorial-flow', name: 'Editorial workflow', version: '1.0.0' },
      role: 'role.md',
      skills: [
        { id: 'editorial-core', path: 'skills/editorial-core/SKILL.md', required: true },
        { id: 'style-notes', path: 'skills/style-notes/SKILL.md', required: false },
      ],
      execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
      tools: ['skill_read', 'read_file'],
      workflow: {
        id: 'editorial-publish',
        steps: [
          { id: 'plan', confirm: true, writes: ['drafts'], checks: ['file-exists', 'format'] },
          { id: 'draft', confirm: true, writes: ['drafts'], checks: ['file-exists', 'format'] },
          { id: 'publish', confirm: false, writes: ['outputs'], checks: ['file-exists', 'format'] },
        ],
      },
      scenes: { quality: { maxOutputTokens: 4096 }, fast: { maxOutputTokens: 1024 } },
    }),
  );
  await writeFile(
    path.join(root, 'catalogue.json'),
    JSON.stringify({
      schemaVersion: '2.0',
      agentId: 'editorial-flow',
      stable: 'editorial-flow@1.0.0',
      variants: { 'editorial-flow@1.0.0': 'editorial-flow@1.0.0/agent.json' },
    }),
  );

  const catalogue = loadVersionedCatalogue({ root });
  assert.deepEqual(catalogue.variants['editorial-flow@1.0.0'].requiredSkills, ['editorial-core']);

  const observedSteps = [];
  const provider = {
    mode: 'replay',
    agentId: catalogue.agentId,
    catalogue,
    availableVariants: [catalogue.stable],
    requiredSkills: catalogue.variants[catalogue.stable].requiredSkills,
    async generate({ step, stepIndex, revision }) {
      observedSteps.push({ step, stepIndex, revision });
      const title = step.charAt(0).toUpperCase() + step.slice(1);
      return {
        text: `# ${title} Output\n\nStep: ${step}\nRevision: ${revision || 'none'}\n`,
        // Only required skill 'editorial-core' is read; optional 'style-notes' is omitted.
        tools: [{ name: 'skill_read', skillName: 'editorial-core', status: 'completed' }],
        usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 0, currency: 'CNY', source: 'handwritten-protocol-fixture' },
      };
    },
    async close() {},
  };

  const app = createApplication({ dataDir, provider, evaluationJobs: null });
  await app.listen();
  t.after(() => app.close());

  const login = await api(app, '/auth/login', { method: 'POST', body: { username: 'alice', password: 'local-demo' } });
  const token = login.data.token;
  const session = await api(app, '/sessions', { token, method: 'POST', body: { name: '3-step editorial' } });
  const threadId = session.data.id;
  const taskId = 'editorial-1';

  await api(app, '/messages', { token, method: 'POST', body: { threadId, clientMessageId: taskId, text: 'Write release notes.' } });

  // Step 0: plan -> waiting
  let current = await waitForStatus(app, token, threadId, taskId, 'waiting');
  assert.equal(current.task.stepIndex, 0);
  assert.equal(current.task.stepId, 'plan');
  assert.equal(current.task.totalSteps, 3);
  assert.match(current.task.artifacts[0].path, /^drafts\/.+-plan-r0\.md$/);

  // Confirm step 0 -> advances to step 1 (draft) -> waiting
  assert.equal((await api(app, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId } })).status, 202);
  current = await waitForStatus(app, token, threadId, taskId, 'waiting');
  assert.equal(current.task.stepIndex, 1);
  assert.equal(current.task.stepId, 'draft');
  assert.match(current.task.artifacts[0].path, /^drafts\/.+-draft-r0\.md$/);

  // Revise at step 1 (draft) -> re-runs draft with reviseCount=1 -> waiting
  assert.equal(
    (await api(app, '/tasks/revise', { token, method: 'POST', body: { threadId, taskId, text: 'Add rollback checklist' } })).status,
    202,
  );
  // Wait for reviseCount === 1 and status === 'waiting'
  const reviseDeadline = Date.now() + 5000;
  while (Date.now() < reviseDeadline) {
    const polled = await api(app, `/state?threadId=${encodeURIComponent(threadId)}`, { token });
    const job = polled.data.queue.jobs.find((item) => item.id === taskId);
    if (job?.status === 'waiting' && job.reviseCount === 1) {
      current = { task: job, state: polled.data };
      break;
    }
    await delay(10);
  }
  assert.equal(current.task.status, 'waiting');
  assert.equal(current.task.stepIndex, 1);
  assert.equal(current.task.reviseCount, 1);
  assert.match(current.task.artifacts[0].path, /^drafts\/.+-draft-r1\.md$/);
  assert.match(current.task.reply, /Add rollback checklist/);

  // Confirm step 1 -> advances to step 2 (publish) -> completed
  assert.equal((await api(app, '/tasks/confirm', { token, method: 'POST', body: { threadId, taskId } })).status, 202);
  current = await waitForStatus(app, token, threadId, taskId, 'completed');
  assert.equal(current.task.stepIndex, 2);
  assert.equal(current.task.stepId, 'publish');
  assert.match(current.task.artifacts[0].path, /^outputs\/.+\.md$/);
  assert.match(current.task.reply, /Step: publish/);
  assert.match(current.task.reply, /Add rollback checklist/);
  assert.deepEqual(
    observedSteps.map(({ step, stepIndex }) => ({ step, stepIndex })),
    [
      { step: 'plan', stepIndex: 0 },
      { step: 'draft', stepIndex: 1 },
      { step: 'draft', stepIndex: 1 },
      { step: 'publish', stepIndex: 2 },
    ],
  );

  // Unified runner.mjs auto-confirms multiple waiting gates cleanly!
  const evalReport = await runEvaluation({
    baseUrl: app.baseUrl,
    dataset: [
      {
        id: 'three-step-auto-confirm',
        prompt: 'Write release notes.',
        revision: 'Include SLA table',
        l1Assertions: {
          layer: 'L1',
          expectedStatus: 'completed',
          mustReadSkill: 'editorial-core',
          minOutputFiles: 1,
          mustInclude: ['Publish Output', 'Step: publish', 'Include SLA table'],
        },
      },
    ],
    mode: 'fixture',
  });
  assert.equal(evalReport.sampleCount, 1);
  assert.equal(evalReport.passed, 1, JSON.stringify(evalReport));
  assert.equal(evalReport.failed, 0);
});

test('main.mjs boots with --agent-dir / APP_AGENT_DIR pointing at an external 1-step Agent Pack', async (t) => {
  const packDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-cli-pack-'));
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-cli-data-'));
  t.after(async () => {
    await rm(packDir, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });
  await createOneStepPack(packDir);

  const mainScript = fileURLToPath(new URL('../app/server/main.mjs', import.meta.url));
  const child = spawn(process.execPath, [mainScript, '--agent-dir', packDir], {
    env: { ...process.env, APP_DATA_DIR: dataDir, APP_PORT: '0', APP_HOST: '127.0.0.1', APP_PROVIDER: 'replay' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGTERM');
  });

  let stdout = '';
  let stderr = '';
  const baseUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${stdout}\n${stderr}`)), 10000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}): ${stderr}`));
    });
  });

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: 'local-demo' }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();

  const workbenchRes = await fetch(`${baseUrl}/workbench`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(workbenchRes.status, 200);
  const workbench = await workbenchRes.json();
  assert.equal(workbench.agent.id, 'feishu-memo');
  assert.deepEqual(
    workbench.workflow.steps.map((step) => ({ id: step.id, confirm: step.confirm })),
    [{ id: 'deliver', confirm: false }],
  );

  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
});

test('a custom manifest controls offline and server L1 and changing only its assertion invalidates prior evidence', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-custom-cases-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Install just the application and neutral settings, without the sample
  // packs, their prompts, rules, recordings, profiles or golden dataset.
  const install = path.join(root, 'runtime');
  await mkdir(install);
  await cp('package.json', path.join(install, 'package.json'));
  await cp('app', path.join(install, 'app'), {
    recursive: true,
    filter(source) {
      const file = path.relative('app', source).split(path.sep).join('/');
      if (file === 'eval/fixtures/demo-accounts.json') return true; // loopback test login
      if (file.startsWith('agents/')) return file.endsWith('.mjs');
      return !/^(web|eval\/(consultation|golden-dataset|datasets))(\/|$)/.test(file) && !file.startsWith('eval/fixtures/');
    },
  });
  const apiModule = file => import(pathToFileURL(path.join(install, 'app', file)).href);
  const { createEvaluationJobs } = await apiModule('server/evaluation-jobs.mjs');
  const { createReplayProvider } = await apiModule('runtime/replay-provider.mjs');
  const { runOfflineEvaluation } = await apiModule('scripts/offline-eval.mjs');
  const bundleDir = path.join(root, 'one');
  await mkdir(bundleDir);
  const { roleText, bundle } = await createOneStepPack(bundleDir);
  const stable = bundle.agent.id + '@' + bundle.agent.version;
  const manifest = {
    schemaVersion: '1.0', agentId: bundle.agent.id, stable,
    variants: { [stable]: 'one/agent.json' }, l1Suite: 'cases.json',
  };
  await writeFile(path.join(root, 'catalogue.json'), JSON.stringify(manifest));
  const prompt = 'Which parcel depot did we agree on?';
  const request = await buildReplayRequest({
    prompt, step: 'deliver', allowedSteps: ['deliver'], instructions: roleText, skills: [],
  });
  await writeReplayTape(path.join(root, 'replay-tapes'), request, '# Pickup\nNorth depot.');
  const writeSuite = (expected) => writeFile(path.join(root, manifest.l1Suite), JSON.stringify([{
    id: 'depot', prompt,
    l1Assertions: { layer: 'L1', expectedStatus: 'completed', minOutputFiles: 1, mustInclude: [expected] },
  }]));
  const evaluate = async (stage = 'L1') => {
    const provider = createReplayProvider({ agentDir: root });
    const jobs = createEvaluationJobs({ dataDir: path.join(root, 'history'), replayProfile: provider.replayProfile, listCases: () => [] });
    try {
      const { id } = await jobs.start(stage);
      const until = Date.now() + 20000;
      while (Date.now() < until) {
        const run = jobs.list().runs.find((item) => item.id === id);
        if (run && !['running','queued'].includes(run.status)) return run;
        await delay(10);
      }
      assert.fail('evaluation did not settle');
    } finally {
      await jobs.close();
      await provider.close();
    }
  };
  await writeSuite('North depot');
  const { createApplication } = await apiModule('server/application.mjs');
  const app = createApplication({ dataDir: path.join(root, 'server'), provider: createReplayProvider({ agentDir: root }) });
  try {
    await app.listen();
    const login = await api(app, '/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } });
    const gates = await api(app, '/api/v1/experiments/gates', { token: login.data.token });
    assert.equal(gates.status, 200);
    assert.equal(gates.data.capabilities.L1.scope, 'agent-pack');
    assert.equal(gates.data.capabilities.L1.available, true);
    assert.equal(gates.data.capabilities.security.available, true);
    assert.equal(gates.data.meta, null);
  } finally {
    await app.close();
  }
  const offline = await runOfflineEvaluation({ agentDir: root, reportFile: null });
  assert.equal(offline.passed, 1);
  const green = await evaluate();
  assert.equal(green.scope, 'agent-pack');
  assert.equal(green.candidateVariant, stable);
  assert.equal(green.sampleCount, 1);
  assert.equal(green.status, 'passed', JSON.stringify(green.details));
  const boundary = await evaluate('security');
  assert.equal(boundary.status, 'passed', JSON.stringify(boundary.reasonCodes));
  assert.equal(boundary.source, 'application-boundary-contract');
  assert.equal(boundary.sampleCount, 50);
  assert.equal(boundary.failed, 0);
  assert.equal(boundary.modelApiCalls, 0);
  assert.equal(boundary.modelInjectionResistance, 'not measured');
  await writeSuite('South depot');
  const red = await evaluate();
  assert.equal(red.agentHash, green.agentHash);
  assert.notEqual(red.configurationSha256, green.configurationSha256);
  assert.equal(red.sampleCount, 1);
  assert.equal(red.status, 'failed');
  assert.equal(red.failed, 1);
});

test('a frozen reviewed conversation invalidates the green pack gate and runs against its own candidate tape',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'eval-reviewed-pack-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const versions={};
  let agentId,roleText;
  for(const [dir,version] of [['before','1.0.0'],['after','1.1.0']]) {
    const folder=path.join(root,dir);
    await mkdir(folder);
    const pack=await createOneStepPack(folder);
    agentId=pack.bundle.agent.id;
    roleText=pack.roleText+' '+dir;
    pack.bundle.agent.version=version;
    await writeFile(path.join(folder,'role.md'),roleText);
    await writeFile(path.join(folder,'agent.json'),JSON.stringify(pack.bundle));
    versions[agentId+'@'+version]=dir+'/agent.json';
  }
  const [stable,candidate]=Object.keys(versions);
  await writeFile(path.join(root,'catalogue.json'),JSON.stringify({
    schemaVersion:'1.0',agentId,stable,candidate,variants:versions,l1Suite:'suite.json',
  }));
  const prompt='Which depot?',history=[{role:'user',content:'Use the south depot'},{role:'assistant',content:'Understood'}];
  await writeFile(path.join(root,'suite.json'),JSON.stringify([{id:'core',prompt,l1Assertions:{mustInclude:['South']}}]));
  for(const turns of [[],history]) {
    const req=await buildReplayRequest({prompt,history:turns,step:'deliver',allowedSteps:['deliver'],instructions:roleText,skills:[]});
    await writeReplayTape(path.join(root,'replay-tapes'),req,turns.length?'# Pickup\nNorth depot':'# Pickup\nSouth depot');
  }
  const accounts=['admin','reviewer'].map(role=>({username:role,role,password:randomUUID()}));
  const app=createApplication({dataDir:path.join(root,'store'),provider:createReplayProvider({agentDir:root}),accounts,allowDemoAccounts:false});
  t.after(()=>app.close());
  await app.listen(0);
  const [admin,reviewer]=await Promise.all(accounts.map(async body=>{
    const {data:{token}}=await api(app,'/auth/login',{method:'POST',body});
    return async (route,body,method=body?'POST':'GET')=>{
      const res=await api(app,'/api/v1'+route,{token,body,method});
      assert.equal(res.status,200,route+' '+JSON.stringify(res.data));
      return res.data;
    };
  }));
  const gate=async()=>(await admin('/rollout/overview')).stages.find(s=>s.stage==='L1');
  const run=async()=>{
    const {id}=await admin('/experiments/gates',{stage:'L1'});
    const deadline=Date.now()+20000;
    while(Date.now()<deadline) {
      const job=(await admin('/experiments/gates')).runs.find(row=>row.id===id);
      if(!['queued','running'].includes(job.status))return job;
      await delay(25);
    }
    assert.fail('L1 did not settle');
  };
  const green=await run();
  assert.equal(green.status,'passed',JSON.stringify(green.details));
  assert.equal(green.candidateVariant,candidate);
  assert.equal((await gate()).passed,true);
  const messages=[...history,{role:'user',content:prompt}];
  await admin('/traces',{traceId:'reviewed',spanId:'root',agentId,input:messages,output:[{role:'assistant',content:'North depot'}]});
  const base='/review/queue/'+(await admin('/review/queue',{traceId:'reviewed'})).id;
  for(const act of [admin,reviewer]) {
    const {binding,revision}=await act(base);
    const fields={verdict:'fail',note:'wrong depot',...(act===admin?{failureId:'F1',check:'include',phrase:'South',correctedOutput:'South depot'}:{})};
    const receipt=await act(base+'/submit',{binding,revision,fields});
    while(Date.now()<receipt.undoUntil)await delay(receipt.undoUntil-Date.now());
  }
  const ds='/datasets/'+(await admin('/datasets?kind=regression')).items[0].id;
  assert.equal((await gate()).passed,true,'a draft does not change the active suite');
  await admin(ds+'/versions',{});
  assert.equal((await gate()).passed,false);
  const item=ds+'/items/'+(await admin(ds+'/items')).items[0].id;
  await admin(item,{split:'dev'},'PATCH');
  await admin(ds+'/versions',{});
  assert.equal((await gate()).passed,false,'removing the last required case cannot revive a pre-publication receipt');
  await admin(item,{split:'regression'},'PATCH');
  const frozen=await admin(ds+'/versions',{});
  const red=await run();
  assert.equal(red.status,'failed');
  assert.equal(red.sampleCount,2);
  assert.equal(red.blockedCaseCount,0,JSON.stringify(red.details));
  assert.equal(red.details[0].passed,true);
  assert.equal(red.details[1].versionId,frozen.id);
  assert.equal(red.details[1].passed,false);
  assert.ok(red.details[1].failures.some(f=>f.includes('South')));
  assert.equal(red.modelApiCalls,0);
  assert.equal((await gate()).passed,false);
});
