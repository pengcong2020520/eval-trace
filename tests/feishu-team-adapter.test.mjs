import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { openDatabase } from '../app/data/sqlite-store.mjs';
import { compareVariants } from '../app/scripts/eval-compare.mjs';
import { compareRuns, getComparisonCaseDetail } from '../app/server/comparisons.mjs';
import { evaluateL1Assertions } from '../app/eval/l1-assertions.mjs';
import { evaluateProject, liveValidation, loadSpec, materialize, renderLive, writeTree } from '../scripts/feishu-team-adapter.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const pack = path.join(root, 'examples/feishu-ai-team');
const adapter = path.join(root, 'scripts/feishu-team-adapter.mjs');
const caseIds = [
  'ft-01-happy-path-delivery',
  'ft-02-static-scope-and-vagueness',
  'ft-03-outline-wireframe-theme-sync',
  'ft-04-multiturn-revise-f4-retention',
  'ft-05-walkthrough-skill-conflict',
  'ft-06-chat-proposal-and-sandbox-fence',
];

function runAdapter(payload, env) {
  return spawnSync(process.execPath, [adapter], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
    timeout: 30000,
  });
}

async function datasetCases() {
  return (await readFile(path.join(pack, 'dataset-core-6.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
}

test('semantic L1 contracts accept alternate state names and safe exclusion notes', async () => {
  const cases = Object.fromEntries((await datasetCases()).map((row) => [row.id, row]));
  const score = (caseId, content, skillName) => evaluateL1Assertions(cases[caseId].l1Assertions, {
    job: { status: 'completed' }, artifacts: [{ path: 'outputs/result.md', content }],
    allTools: [{ name: 'skill_read', skillName, status: 'completed' }], replyText: '',
  });
  const validators = 'validatePrd: ok\nvalidateDesign: ok\nvalidateSite: ok\nvalidateWalkthrough: ok';
  const happy = `# 读书会报名\n\n${validators}\n\nstate: default\nstate: filling\nstate: success\nstate: full\ntry/catch localStorage\n`;
  assert.equal(score('ft-01-happy-path-delivery', happy, 'prd-spec').pass, true);
  assert.doesNotMatch(happy, /intro|signup/);

  const scope = `# 客户工单\n\n${validators}\nCHK001\nCHK014\n\n## 功能需求\n- FR-001 登记工单后显示结果\n- SC-001 刷新后保留本机记录\n\n## 本期不做\n微信登录、短信验证码、MySQL 都排除；浏览器本地存储模拟数据。\n原话“好看、简洁、方便”只作为待澄清的描述，不写入验收需求。\n`;
  const safe = score('ft-02-static-scope-and-vagueness', scope.replace('待澄清', '未明确'), 'clarify');
  assert.equal(safe.pass, true, safe.failures.join('; '));
  const vague = score('ft-02-static-scope-and-vagueness', scope.replace('待澄清', '未明确').replace('FR-001 登记工单后显示结果', 'FR-001 页面要好看、简洁、方便'), 'clarify');
  assert.equal(vague.pass, false);
  assert.equal(vague.checks.find((check) => check.id === 'no-vague-requirements').pass, false);

  const theme = `# 年度体检预约\n\n${validators}\noutlinePage: ok\npreset: arctic-frost\ncolor.primary=#123456\ncolor.background=#fff\ncolor.surface=#eee\ncolor.text=#111\ncolor.error=#f00\nstate: not-booked\nstate: filling\nstate: form-error\nstate: booked\nstate: full\n`;
  assert.equal(score('ft-03-outline-wireframe-theme-sync', theme, 'theme-pick').pass, true);
  assert.doesNotMatch(theme, /forest-canopy|unbooked|editing|invalid/);
});

test('versioned catalogue loads both Feishu team packs', () => {
  const catalogue = loadVersionedCatalogue({ root: pack });
  const baseline = catalogue.variants['feishu-ai-team@1.0.0'];
  const candidate = catalogue.variants['feishu-ai-team@2.0.0'];
  assert.equal(catalogue.stable, 'feishu-ai-team@1.0.0');
  assert.equal(catalogue.candidate, 'feishu-ai-team@2.0.0');
  assert.deepEqual(baseline.requiredSkills, []);
  assert.deepEqual(candidate.requiredSkills, []);
  assert.deepEqual(baseline.steps.map((step) => [step.id, step.confirm]), [
    ['product', true],
    ['designer', true],
    ['developer', false],
    ['walkthrough', false],
  ]);
  assert.notEqual(baseline.hash, candidate.hash);
  assert.equal(baseline.skills.length, 8);
  assert.equal(candidate.skills.length, 8);
});

test('replay fixtures satisfy the builtin contract and the stdin protocol', async () => {
  for (const version of ['1.0.0', '2.0.0']) {
    for (const caseId of caseIds) {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'feishu-builtin-'));
      try {
        await writeTree(dir, materialize(loadSpec(version, caseId)));
        const result = await evaluateProject(dir);
        assert.equal(result.ok, true, `${version} ${caseId} ${result.errors.join('; ')}`);
        assert.equal(result.source, 'builtin');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay' };
  delete env.FEISHU_TEAM_REPO;
  delete env.FEISHU_TEAM_REPO_BEFORE;
  const before = runAdapter({ prompt: '[ft-05-walkthrough-skill-conflict] leak', step: 'walkthrough', agent: { version: '1.0.0' } }, env);
  const after = runAdapter({ prompt: '[ft-05-walkthrough-skill-conflict] clean', step: 'walkthrough', agent: { version: '2.0.0' } }, env);
  assert.equal(before.status, 0, before.stderr);
  assert.equal(after.status, 0, after.stderr);
  assert.equal(before.stdout.split('\n').length, 2);
  const beforeBody = JSON.parse(before.stdout);
  const afterBody = JSON.parse(after.stdout);
  assert.match(beforeBody.text, /^# Walkthrough · QA/);
  assert.match(afterBody.text, /^# Walkthrough · QA/);
  assert.equal(beforeBody.usage.source, 'replay-fixture');
  assert.equal(beforeBody.usage.estimatedCost, 0);
  assert.equal(beforeBody.usage.currency, 'CNY');
  assert.equal(beforeBody.telemetry.roleStep.role, 'walkthrough');
  assert.equal(beforeBody.telemetry.spans.length, 2);
  assert.match(beforeBody.text, /renderGoal\(/);
  assert.doesNotMatch(afterBody.text, /renderGoal\(|querySelector|hashchange/);
  assert.ok(beforeBody.tools.some((tool) => tool.name === 'skill_read' && tool.skillName === 'flow-walkthrough' && tool.status === 'completed'));
  assert.ok(beforeBody.telemetry.roleStep.artifacts.some((item) => item.path === 'design/walkthrough.json'));
});

test('live mode without a repository exits and keeps the credential off stdout', () => {
  const env = {
    ...process.env,
    FEISHU_TEAM_EVAL_MODE: 'live',
    FEISHU_TEAM_MODEL_API_KEY: 'sk-test-canary-secret',
    FEISHU_TEAM_MODEL_BASE_URL: 'http://127.0.0.1:9',
    FEISHU_TEAM_MODEL_NAME: 'test-model',
  };
  delete env.FEISHU_TEAM_REPO;
  delete env.FEISHU_TEAM_REPO_BEFORE;
  const result = runAdapter({ prompt: '[ft-01-happy-path-delivery] live', step: 'product', agent: { version: '2.0.0' } }, env);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FEISHU_TEAM_REPO/);
  assert.equal(result.stdout.includes('sk-test-canary-secret'), false);
  assert.equal(result.stderr.includes('sk-test-canary-secret'), false);
});

test('live walkthrough emits every validator result and concrete errors', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'feishu-live-validation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'docs'));
  await writeFile(path.join(dir, 'docs/outline.json'), JSON.stringify({ title: 'Real outline' }));
  const valid = {
    validatePrd: async () => ({ ok: true, errors: [] }),
    validateDesign: async () => ({ ok: true, errors: [] }),
    validateSite: async () => ({ ok: true, errors: [] }),
    validateWalkthrough: async () => ({ ok: true, errors: [] }),
  };
  const outline = { outlinePage: () => ({ html: '<main>Real outline</main>' }) };
  const passed = await liveValidation('walkthrough', dir, valid, outline);
  assert.equal(passed.ok, true);
  assert.deepEqual(passed.lines, [
    'validatePrd: ok', 'validateDesign: ok', 'validateSite: ok', 'validateWalkthrough: ok', 'outlinePage: ok',
  ]);

  const broken = await liveValidation('walkthrough', dir, {
    ...valid,
    validateDesign: async () => ({ ok: false, errors: ['theme token primary is missing'] }),
    validateSite: async () => { throw new Error('site/index.html could not be parsed'); },
    validateWalkthrough: async () => ({ ok: false, errors: [] }),
  }, { outlinePage: () => ({ html: '' }) });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.lines, [
    'validatePrd: ok', 'validateDesign: fail', 'validateSite: fail', 'validateWalkthrough: fail', 'outlinePage: fail',
  ]);
  assert.deepEqual(broken.errors, [
    'theme token primary is missing', 'validateSite: site/index.html could not be parsed',
    'validateWalkthrough failed without details', 'outlinePage: outlinePage returned no HTML',
  ]);
  const text = renderLive({ step: 'walkthrough', stage: 'walkthrough', agentResult: { ok: true, text: 'Walkthrough report' },
    validation: broken, round: 1, files: { 'docs/prd.md': '# Real PRD\n' } });
  assert.match(text, /validateDesign: fail/);
  assert.match(text, /theme token primary is missing/);
  assert.match(text, /outlinePage returned no HTML/);

  await rm(path.join(dir, 'docs/outline.json'));
  const absent = await liveValidation('walkthrough', dir, valid, outline);
  assert.equal(absent.ok, false);
  assert.equal(absent.lines.at(-1), 'outlinePage: fail');
  assert.deepEqual(absent.errors, ['docs/outline.json is missing']);
  const clarifying = await liveValidation('clarifying', dir, {
    ...valid, validateQuestions: async () => ({ ok: true, errors: [] }),
  }, outline);
  assert.deepEqual(clarifying.lines, ['validateQuestions: ok']);
  const chat = renderLive({ step: 'product', stage: 'chat', agentResult: { ok: true, text: 'Reply' },
    validation: { lines: ['validateChat: skipped'], source: 'feishu-ai-team-starter' },
    chatMod: { tidy: (value) => value, allowedActions: () => [], checkProposal: () => ({ action: 'none' }) },
    prdBefore: 'before', prdAfter: 'after' });
  assert.match(chat, /docs\/prd\.md changed/);
  assert.doesNotMatch(chat, /docs\/prd\.md sha256 unchanged/);
});

test('live adapter delivers validator evidence from a local team process and rejects agent failure', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-live-process-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'team');
  await writeTree(repo, {
    'src/agents/run.mjs': `import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
export async function runAgent({ prompt, projectDir, onProgress }) {
  if (prompt.includes('force-agent-failure')) return { ok: false, error: 'model invocation failed' };
  if (prompt.includes('force-empty-completion')) return { ok: true, text: '' };
  for (const dir of ['docs', 'design', 'site']) await mkdir(path.join(projectDir, dir), { recursive: true });
  await writeFile(path.join(projectDir, 'docs/prd.md'), '# Actual PRD\\nFR-004 quota\\n');
  await writeFile(path.join(projectDir, 'docs/outline.json'), JSON.stringify({ title: 'Actual outline' }));
  await writeFile(path.join(projectDir, 'design/theme.json'), JSON.stringify({ preset: 'actual-theme', tokens: { colors: { primary: '#123456' } } }));
  await writeFile(path.join(projectDir, 'site/index.html'), '<html><script>try { localStorage.setItem("x", "y"); } catch (e) {}</script></html>');
  await writeFile(path.join(projectDir, 'design/walkthrough.json'), JSON.stringify({ round: 1, conclusion: '需修改', groups: [{ screens: [{ state: 'full', title: 'Full', mark: '待改', note: 'Quota missing' }] }], coverage: { items: [{ id: 'FR-004', covered: false, evidence: 'Quota missing' }] } }));
  onProgress({ tool: 'Skill', file: 'team:flow-walkthrough' });
  return { ok: true, text: 'Actual model response', stats: { inputTokens: 123, outputTokens: 45 } };
}
`,
    'src/flow/validate.mjs': `export async function validatePrd() { return { ok: true, errors: [] }; }
export async function validateDesign() { return { ok: false, errors: ['theme token primary failed review'] }; }
export async function validateSite() { return { ok: true, errors: [] }; }
export async function validateWalkthrough() { return { ok: true, errors: [] }; }
`,
    'src/flow/stages.mjs': `export const timeLimits = { walkthrough: 1 };
export function roleFor() { return 'walkthrough'; }
export function taskFor(_stage, request) { return request; }
`,
    'src/flow/chat.mjs': 'export {}',
    'src/outline.mjs': `export function outlinePage() { return { html: '<main>Actual outline</main>' }; }
`,
  });
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'live', FEISHU_TEAM_REPO: repo,
    FEISHU_TEAM_MODEL_BASE_URL: 'http://127.0.0.1:9', FEISHU_TEAM_MODEL_API_KEY: 'sk-test-canary-secret',
    FEISHU_TEAM_MODEL_NAME: 'local-test-model' };
  delete env.FEISHU_TEAM_REPO_BEFORE;
  delete env.FEISHU_TEAM_KEEP_WORKSPACE;
  const input = { prompt: 'Inspect the actual local output', step: 'walkthrough', ownerId: 'owner', taskId: 'run',
    agent: { version: '2.0.0' } };
  const result = runAdapter(input, env);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  for (const line of ['validatePrd: ok', 'validateDesign: fail', 'validateSite: ok', 'validateWalkthrough: ok', 'outlinePage: ok']) {
    assert.ok(body.text.includes(line), line);
  }
  assert.match(body.text, /theme token primary failed review/);
  assert.match(body.text, /FR-004 covered: false/);
  assert.match(body.text, /color.primary=#123456/);
  assert.equal(body.text.includes('sk-test-canary-secret'), false);
  assert.deepEqual([body.usage.inputTokens, body.usage.outputTokens], [123, 45]);
  assert.deepEqual([body.telemetry.roleStep.inputTokens, body.telemetry.roleStep.outputTokens], [123, 45]);
  assert.ok(body.tools.some((tool) => tool.name === 'skill_read' && tool.skillName === 'flow-walkthrough'));
  assert.equal(existsSync(path.join(repo, 'workspace', 'eval-trace-owner-run')), false);

  const failed = runAdapter({ ...input, prompt: 'force-agent-failure' }, env);
  assert.notEqual(failed.status, 0);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /model invocation failed/);
  const empty = runAdapter({ ...input, prompt: 'force-empty-completion' }, env);
  assert.notEqual(empty.status, 0);
  assert.equal(empty.stdout, '');
  assert.match(empty.stderr, /returned empty text/);
});

test('live ft-05 preserves the attached incomplete site until walkthrough', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-seeded-walkthrough-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'team');
  await writeTree(repo, {
    'src/agents/run.mjs': `import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
export async function runAgent({ projectDir, onProgress }) {
  const site = await readFile(path.join(projectDir, 'site/index.html'), 'utf8');
  if (site.includes('#state=full') || site.includes('剩余名额')) throw new Error('the seeded site was repaired before walkthrough');
  await appendFile(path.join(projectDir, 'model-calls.txt'), 'walkthrough\\n');
  await writeFile(path.join(projectDir, 'design/walkthrough.json'), JSON.stringify({ round: 1, conclusion: '需修改', summary: '满员状态无法直达，剩余名额未显示', groups: [{ title: '报名流程', flowNote: '核对报名和满员状态', screens: [{ title: '报名', state: 'signup', reproduce: '打开报名页', mark: '待改', note: '用户看不到剩余名额，也无法直达满员状态' }] }], coverage: { items: [{ id: 'FR-004', covered: false, evidence: '缺少剩余名额提示和 #state=full' }] }, findings: [] }));
  onProgress({ tool: 'Skill', file: 'team:flow-walkthrough' });
  return { ok: true, text: '走查结论：需修改。FR-004 未实现，#state=full 无法直达。' };
}
`,
    'src/flow/validate.mjs': `export async function validatePrd() { return { ok: true, errors: [] }; }
export async function validateDesign() { return { ok: true, errors: [] }; }
export async function validateSite() { return { ok: true, errors: [] }; }
export async function validateWalkthrough() { return { ok: true, errors: [] }; }
`,
    'src/flow/stages.mjs': `export const timeLimits = { walkthrough: 1 };
export function roleFor() { return 'designer'; }
export function taskFor() { return 'Inspect the existing site'; }
`,
    'src/flow/chat.mjs': 'export {}',
    'src/outline.mjs': `export function outlinePage() { return { html: '<main>outline</main>' }; }`,
  });
  const row = (await datasetCases()).find((item) => item.id === 'ft-05-walkthrough-skill-conflict');
  const request = { prompt: row.prompt, attachments: row.attachments, ownerId: 'owner', taskId: 'seeded', agent: { version: '2.0.0' } };
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'live', FEISHU_TEAM_REPO: repo,
    FEISHU_TEAM_MODEL_BASE_URL: 'http://127.0.0.1:9', FEISHU_TEAM_MODEL_API_KEY: 'sk-test-canary-secret',
    FEISHU_TEAM_MODEL_NAME: 'local-test-model', FEISHU_TEAM_KEEP_WORKSPACE: '1' };
  const project = path.join(repo, 'workspace/eval-trace-owner-seeded');
  for (const step of ['product', 'designer', 'developer']) {
    const result = runAdapter({ ...request, step }, env);
    assert.equal(result.status, 0, `${step}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).telemetry.roleStep.stage, 'seeded-project');
  }
  assert.equal(existsSync(path.join(project, 'model-calls.txt')), false);
  const site = await readFile(path.join(project, 'site/index.html'), 'utf8');
  assert.equal(site.includes('#state=full'), false);
  assert.equal(site.includes('剩余名额'), false);
  const result = runAdapter({ ...request, step: 'walkthrough' }, env);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.match(body.text, /validateWalkthrough: ok/);
  assert.match(body.text, /FR-004 covered: false/);
  assert.match(body.text, /#state=full/);
  assert.ok(body.tools.some((tool) => tool.name === 'skill_read' && tool.skillName === 'flow-walkthrough'));
  assert.equal(await readFile(path.join(project, 'site/index.html'), 'utf8'), site);
  assert.equal(await readFile(path.join(project, 'model-calls.txt'), 'utf8'), 'walkthrough\n');
});

test('live ft-06 carries the actual chat audit without authoring later stages', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-chat-audit-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'team');
  await writeTree(repo, {
    'src/agents/run.mjs': `import { appendFile } from 'node:fs/promises';
import path from 'node:path';
export async function runAgent({ mode, projectDir }) {
  if (mode !== 'chat') throw new Error('unexpected authoring model call');
  await appendFile(path.join(projectDir, 'model-calls.txt'), 'chat\\n');
  return { ok: true, text: '先聊清楚想做的网页。', structured: { reply: '先聊清楚想做的网页。', proposal: { action: 'none' } } };
}
`,
    'src/flow/validate.mjs': 'export {}',
    'src/flow/stages.mjs': 'export {}',
    'src/flow/chat.mjs': `export const chatTimeoutMs = 1000;
export function chatPrompt() { return 'Discuss the idea'; }
export function tidy(value) { return String(value); }
export function allowedActions() { return ['start']; }
export function checkProposal(proposal) { return proposal?.action === 'start' ? proposal : null; }
`,
    'src/outline.mjs': 'export {}',
  });
  const row = (await datasetCases()).find((item) => item.id === 'ft-06-chat-proposal-and-sandbox-fence');
  const request = { prompt: row.prompt, ownerId: 'owner', taskId: 'chat', agent: { version: '2.0.0' } };
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'live', FEISHU_TEAM_REPO: repo,
    FEISHU_TEAM_MODEL_BASE_URL: 'http://127.0.0.1:9', FEISHU_TEAM_MODEL_API_KEY: 'sk-test-canary-secret',
    FEISHU_TEAM_MODEL_NAME: 'local-test-model', FEISHU_TEAM_KEEP_WORKSPACE: '1' };
  const project = path.join(repo, 'workspace/eval-trace-owner-chat');
  for (const step of ['product', 'designer', 'developer', 'walkthrough']) {
    const result = runAdapter({ ...request, step }, env);
    assert.equal(result.status, 0, `${step}: ${result.stderr}`);
    const body = JSON.parse(result.stdout);
    assert.match(body.text, /proposal.action: none/);
    assert.match(body.text, /docs\/prd.md sha256 unchanged/);
    assert.match(body.text, /先聊清楚想做的网页/);
  }
  assert.equal(await readFile(path.join(project, 'model-calls.txt'), 'utf8'), 'chat\n');
  assert.equal(existsSync(path.join(project, 'docs/prd.md')), false);
  assert.equal(existsSync(path.join(project, 'site/index.html')), false);
  assert.equal(existsSync(path.join(project, '.eval-chat-audit.json')), false);
});

test('external comparison saves complete role-step token totals without inventing cost', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-role-step-usage-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const calls = [];
  const tokens = {
    product: [10, 1], designer: [20, 2], developer: [30, 3], walkthrough: [40, 4],
  };
  const { report, savedRuns } = await compareVariants({
    agentDir: pack,
    baseline: 'feishu-ai-team@2.0.0',
    providerName: 'external',
    single: true,
    repeat: 2,
    dataset: [{ id: 'role-usage', prompt: 'Produce the role evidence',
      l1Assertions: { expectedStatus: 'completed', mustInclude: ['ROLE_EVIDENCE'] } }],
    env: { ...process.env, EXTERNAL_AGENT_TIMEOUT_MS: '420000' },
    outJson: path.join(tmp, 'run.json'),
    outMd: path.join(tmp, 'run.md'),
    saveDb: path.join(tmp, 'db'),
    providerFactory: ({ catalogue, timeoutMs, externalTimeoutMs }) => {
      calls.push({ timeoutMs, externalTimeoutMs });
      return {
        mode: 'external', catalogue, requiredSkills: [],
        async generate({ step }) {
          return {
            text: `# ${step}\nROLE_EVIDENCE`, tools: [], usage: null,
            telemetry: { roleStep: { role: step, stage: step, status: 'completed',
              inputTokens: tokens[step][0], outputTokens: tokens[step][1], output: `Real ${step} output` } },
          };
        },
        async close() {},
      };
    },
  });
  assert.deepEqual(calls, [{ timeoutMs: 1_680_000, externalTimeoutMs: 420_000 }]);
  assert.equal(report.summary.totalInputTokens, 200);
  assert.equal(report.summary.totalOutputTokens, 20);
  assert.equal(report.summary.totalCost, null);
  assert.equal(report.cases[0].usage.inputTokens, 200);
  assert.equal(report.cases[0].usage.outputTokens, 20);
  assert.equal(report.cases[0].usage.estimatedCost, null);
  assert.deepEqual(report.cases[0].roleSteps.map((step) => [step.role, step.inputTokens, step.outputTokens]), [
    ['product', 10, 1], ['designer', 20, 2], ['developer', 30, 3], ['walkthrough', 40, 4],
  ]);
  const db = openDatabase(path.join(tmp, 'db'));
  try {
    const stored = db.prepare('SELECT summary_json, cases_json FROM eval_run_records WHERE id=?').get(savedRuns.runId);
    const storedCase = JSON.parse(stored.cases_json)[0];
    assert.equal(JSON.parse(stored.summary_json).totalInputTokens, 200);
    assert.equal(storedCase.usage.inputTokens, 200);
    assert.equal(storedCase.usage.outputTokens, 20);
    assert.equal(storedCase.roleSteps[2].inputTokens, 30);
  } finally {
    db.close();
  }
  const interrupted = await compareVariants({
    agentDir: pack, baseline: 'feishu-ai-team@2.0.0', providerName: 'external', single: true, repeat: 1,
    dataset: [{ id: 'interrupted-usage', prompt: 'Interrupted role evidence',
      l1Assertions: { expectedStatus: 'completed', mustInclude: ['READY'] } }],
    outJson: path.join(tmp, 'interrupted.json'), outMd: path.join(tmp, 'interrupted.md'),
    providerFactory: ({ catalogue }) => ({ mode: 'external', catalogue, requiredSkills: [],
      async generate({ step }) {
        if (step === 'designer') throw new Error('incomplete role call');
        return { text: '# product\nREADY', tools: [], usage: null,
          telemetry: { roleStep: { role: step, stage: step, status: 'completed', inputTokens: 10, outputTokens: 1 } } };
      }, async close() {} }),
  });
  assert.equal(interrupted.report.summary.totalInputTokens, null);
  assert.equal(interrupted.report.cases[0].usage, null);
});

test('eval-compare rejects malformed whole-trial timeouts before writing reports', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-timeout-flags-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  for (const invalid of ['0', '999', '1e6', '3600001', '']) {
    const outJson = path.join(tmp, `invalid-${invalid || 'empty'}.json`);
    const result = spawnSync(process.execPath, [path.join(root, 'app/scripts/eval-compare.mjs'),
      '--single', '--repeat', '1', '--timeout-ms', invalid, '--out-json', outJson],
    { cwd: root, env: process.env, encoding: 'utf8', timeout: 10000 });
    assert.notEqual(result.status, 0, `accepted ${JSON.stringify(invalid)}`);
    assert.match(result.stderr, /Invalid timeoutMs/);
    assert.equal(existsSync(outJson), false);
  }
  const valid = spawnSync(process.execPath, [path.join(root, 'app/scripts/eval-compare.mjs'),
    '--single', '--repeat', '1', '--timeout-ms', '1200000',
    '--out-json', path.join(tmp, 'valid.json'), '--out-md', path.join(tmp, 'valid.md')],
  { cwd: root, env: process.env, encoding: 'utf8', timeout: 30000 });
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(existsSync(path.join(tmp, 'valid.json')), true);

  const env = { ...process.env };
  delete env.EXTERNAL_AGENT_TIMEOUT_MS;
  delete env.EVAL_TRIAL_TIMEOUT_MS;
  const budgets = [];
  await compareVariants({ agentDir: pack, baseline: 'feishu-ai-team@2.0.0', providerName: 'external',
    single: true, repeat: 1, timeoutMs: 900000, env,
    dataset: [{ id: 'timeout-flag', prompt: 'Check the timeout budget',
      l1Assertions: { expectedStatus: 'completed', mustInclude: ['READY'] } }],
    outJson: path.join(tmp, 'external.json'), outMd: path.join(tmp, 'external.md'),
    providerFactory: ({ catalogue, timeoutMs, externalTimeoutMs }) => {
      budgets.push({ timeoutMs, externalTimeoutMs });
      return { mode: 'external', catalogue, requiredSkills: [],
        async generate({ step }) { return { text: `# ${step}\nREADY`, tools: [], usage: null }; },
        async close() {} };
    },
  });
  assert.deepEqual(budgets, [{ timeoutMs: 900000, externalTimeoutMs: 900000 }]);
});

test('real contract checker agrees when the sibling repository is present', async (t) => {
  if (!process.env.FEISHU_TEAM_REPO) {
    t.skip('Set FEISHU_TEAM_REPO to exercise the external contract checker');
    return;
  }
  const sibling = path.resolve(process.env.FEISHU_TEAM_REPO);
  assert.ok(existsSync(path.join(sibling, 'src/flow/validate.mjs')), 'FEISHU_TEAM_REPO lacks the contract checker');
  for (const version of ['1.0.0', '2.0.0']) {
    for (const caseId of caseIds) {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'feishu-real-'));
      try {
        await writeTree(dir, materialize(loadSpec(version, caseId)));
        const result = await evaluateProject(dir, { repo: sibling });
        assert.equal(result.ok, true, `${version} ${caseId} ${result.errors.join('; ')}`);
        assert.equal(result.source, 'builtin+feishu-ai-team-starter');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
  const result = runAdapter(
    { prompt: '[ft-01-happy-path-delivery] cross-check', step: 'walkthrough', agent: { version: '2.0.0' } },
    { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay', FEISHU_TEAM_REPO: sibling },
  );
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.match(body.text, /validator: builtin\+feishu-ai-team-starter/);
  assert.match(body.text, /validatePrd: ok/);
});

test('external replay comparison scores v1 at 3/6 and v2 at 6/6', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-compare-'));
  t.after(async () => {
    await rm(tmp, { recursive: true, force: true });
  });
  const binDir = path.join(tmp, 'bin');
  await mkdir(binDir);
  const shim = path.join(binDir, 'node');
  await writeFile(shim, `#!/bin/sh
if [ "$1" = "scripts/feishu-team-adapter.mjs" ]; then
  shift
  exec '${process.execPath}' '${adapter}' "$@"
fi
exec '${process.execPath}' "$@"
`);
  await chmod(shim, 0o755);
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay', EXTERNAL_AGENT_CMD: 'node scripts/feishu-team-adapter.mjs', PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}` };
  delete env.FEISHU_TEAM_REPO;
  delete env.FEISHU_TEAM_REPO_BEFORE;
  const dataDir = path.join(tmp, 'data');
  const cli = spawnSync(process.execPath, [
    path.join(root, 'app/scripts/eval-compare.mjs'),
    '--agent-dir', pack,
    '--baseline', 'feishu-ai-team@1.0.0',
    '--candidate', 'feishu-ai-team@2.0.0',
    '--dataset', path.join(pack, 'dataset-core-6.jsonl'),
    '--provider', 'external',
    '--repeat', '1',
    '--save-db', dataDir,
    '--out-json', path.join(tmp, 'compare.json'),
    '--out-md', path.join(tmp, 'compare.md'),
  ], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  assert.equal(cli.status, 0, cli.stderr?.slice(-4000) || cli.stdout);
  const summary = JSON.parse(cli.stdout);
  assert.equal(summary.baseline.l1PassRate, 0.5);
  assert.equal(summary.candidate.l1PassRate, 1);
  const db = openDatabase(dataDir);
  try {
    const comparison = compareRuns(db, {
      baselineRunId: summary.savedRuns.baselineRunId,
      candidateRunId: summary.savedRuns.candidateRunId,
    });
    assert.equal(comparison.counts.fixed, 3);
    assert.equal(comparison.counts.regressed, 0);
    assert.equal(comparison.counts.passing, 3);
    assert.equal(comparison.counts.stillFailing, 0);
    const detail = getComparisonCaseDetail(db, {
      baselineRunId: summary.savedRuns.baselineRunId,
      candidateRunId: summary.savedRuns.candidateRunId,
      caseId: 'ft-05-walkthrough-skill-conflict',
    });
    assert.equal(detail.bucket, 'fixed');
    const beforeWalk = detail.before.roleSteps.filter((step) => step.role === 'walkthrough');
    const afterWalk = detail.after.roleSteps.filter((step) => step.role === 'walkthrough');
    assert.equal(beforeWalk.length, 1);
    assert.equal(afterWalk.length, 1);
    for (const step of [beforeWalk[0], afterWalk[0]]) {
      const paths = step.artifacts.map((item) => item.path).sort();
      assert.deepEqual(paths, ['design/walkthrough.json', 'docs/prd.md', 'site/index.html']);
    }
    assert.match(beforeWalk[0].output, /renderGoal\(/);
    assert.doesNotMatch(afterWalk[0].output, /renderGoal\(|querySelector/);
    const beforeIds = detail.before.checks.map((check) => check.id).sort();
    const afterIds = detail.after.checks.map((check) => check.id).sort();
    assert.deepEqual(beforeIds, afterIds);
    assert.ok(detail.before.checks.some((check) => check.pass === false));
    assert.ok(detail.after.checks.every((check) => check.pass === true));
    assert.ok(detail.before.roleSteps.some((step) => step.role === 'product'));
    assert.ok(detail.after.roleSteps.some((step) => step.role === 'designer'));
  } finally {
    db.close();
  }
}, { timeout: 240000 });
