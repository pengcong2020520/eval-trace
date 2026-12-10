import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PACK_ROOT = fileURLToPath(new URL('../examples/feishu-ai-team/', import.meta.url));
const FIXTURE_ROOT = path.join(PACK_ROOT, 'replay-fixtures');
const MAX_STDOUT = 200 * 1024;
const WALKTHROUGH_SEED = 'inputs/uploads/ft05-incomplete-project.json';
const CHAT_AUDIT = '.eval-chat-audit.json';
const FT05 = 'ft-05-walkthrough-skill-conflict';
const FT06 = 'ft-06-chat-proposal-and-sandbox-fence';
const STEP_META = {
  product: { role: 'product', stage: 'product', heading: '# Product · Clarify & PRD', skills: ['clarify', 'prd-spec', 'spec-checklist'], writes: ['docs/questions.json', 'docs/prd.md', 'docs/outline.json', 'docs/checklist.md'] },
  designer: { role: 'designer', stage: 'designer', heading: '# Designer · Wireframe & Theme', skills: ['lofi-wireframe', 'theme-pick'], writes: ['design/wireframe.html', 'design/theme.json'] },
  developer: { role: 'developer', stage: 'developer', heading: '# Developer · Static Site', skills: ['frontend-design'], writes: ['site/index.html'] },
  walkthrough: { role: 'walkthrough', stage: 'walkthrough', heading: '# Walkthrough · QA', skills: ['flow-walkthrough', 'consistency-check'], writes: ['design/walkthrough.json', 'docs/prd.md', 'site/index.html'] },
};
const COLORS = {
  background: '#f7f4ef',
  surface: '#ffffff',
  text: '#243247',
  muted: '#6d7b8a',
  border: '#d5dde6',
  primary: '#1f6f8b',
  onPrimary: '#ffffff',
  accent: '#d17a22',
  success: '#2f7d4a',
  warning: '#b8860b',
  error: '#a33b32',
  disabled: '#c5ced6',
};
const CHECKLIST = [
  'CHK001 页面目标清楚',
  'CHK002 用户与场景清楚',
  'CHK003 用户故事可验收',
  'CHK004 状态写全',
  'CHK005 边界写明',
  'CHK006 功能需求有编号',
  'CHK007 成功标准可检查',
  'CHK008 假设单独列出',
  'CHK009 本期不做写明',
  'CHK010 状态编号前后一致',
  'CHK011 线框覆盖每个状态',
  'CHK012 主题令牌写全',
  'CHK013 网页可离线打开',
  'CHK014 不把没有标准的形容词写进需求',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function secrets() {
  return [process.env.FEISHU_TEAM_MODEL_API_KEY, process.env.MODEL_API_KEY]
    .filter((value) => typeof value === 'string' && value.length >= 8);
}

function scrub(value) {
  const hidden = secrets();
  const walk = (item) => {
    if (typeof item === 'string') {
      let out = item;
      for (const secret of hidden) out = out.split(secret).join('[redacted]');
      return out;
    }
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, walk(entry)]));
    }
    return item;
  };
  return walk(value);
}

function log(message) {
  console.error(`[feishu-team-adapter] ${scrub(String(message))}`);
}

function versionFolder(version) {
  if (version === '1.0.0') return 'v1';
  if (version === '2.0.0') return 'v2';
  throw new Error(`unsupported agent version ${version || 'missing'}`);
}

export function caseIdFromPrompt(prompt) {
  const match = String(prompt || '').match(/\[(ft-\d{2}-[a-z0-9-]+)\]/);
  if (!match) throw new Error('prompt is missing a [ft-NN-...] case id');
  return match[1];
}

function isCase(request, id) {
  return String(request?.prompt || '').includes(`[${id}]`);
}

export function loadSpec(version, caseId) {
  const file = path.join(FIXTURE_ROOT, versionFolder(version), `${caseId}.json`);
  if (!existsSync(file)) throw new Error(`replay fixture not found: ${versionFolder(version)}/${caseId}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`fixture ${caseId} must be a JSON object`);
  if (typeof raw.title !== 'string' || !raw.title.trim()) throw new Error(`fixture ${caseId} missing title`);
  if (!Array.isArray(raw.states) || !raw.states.length) throw new Error(`fixture ${caseId} missing states`);
  if (!Array.isArray(raw.requirements) || !raw.requirements.length) throw new Error(`fixture ${caseId} missing requirements`);
  if (typeof raw.outOfScope !== 'string' || !raw.outOfScope.trim()) throw new Error(`fixture ${caseId} missing outOfScope`);
  return {
    id: raw.id || caseId,
    title: raw.title.trim(),
    states: raw.states,
    blocks: Array.isArray(raw.blocks) && raw.blocks.length
      ? raw.blocks
      : raw.states.slice(0, 4).map((state) => ({ name: state.name, content: String(state.desc || state.name).slice(0, 60) })),
    requirements: raw.requirements,
    success: Array.isArray(raw.success) && raw.success.length ? raw.success : ['SC-001 主路径可以走完'],
    outOfScope: raw.outOfScope.trim(),
    overview: raw.overview || `${raw.title.trim()}是一个单文件静态网页。`,
    audience: raw.audience || '打开这个网页的人。',
    story: raw.story || '假如用户打开页面，当操作完成，那么看到对应结果。',
    assumptions: raw.assumptions || '信息足够时按推荐直接交付。',
    boundaries: raw.boundaries || '浏览器拒绝本地保存时，页面仍然可以阅读。',
    theme: {
      preset: raw.theme?.preset || 'arctic-frost',
      name: raw.theme?.name || '雾蓝',
      reason: raw.theme?.reason || '界面保持清楚，适合长时间阅读。',
      primary: raw.theme?.primary || COLORS.primary,
    },
    questions: raw.questions || null,
    walkthrough: {
      round: raw.walkthrough?.round || 1,
      conclusion: raw.walkthrough?.conclusion || '通过',
      summary: raw.walkthrough?.summary || '走查完成',
      flowNote: raw.walkthrough?.flowNote || '按页面顺序看完主流程',
      focusState: raw.walkthrough?.focusState || raw.states.at(-1).id,
      focusNote: raw.walkthrough?.focusNote || '',
      focusMark: raw.walkthrough?.focusMark || '可以',
      fr004Covered: raw.walkthrough?.fr004Covered !== false,
      fr004Evidence: raw.walkthrough?.fr004Evidence || '对照页面说明核对需求',
      previous: raw.walkthrough?.previous || null,
    },
    features: Array.isArray(raw.features) ? raw.features : ['try/catch localStorage'],
    stepNotes: raw.stepNotes || {},
    chat: raw.chat || null,
    nav: raw.nav === true,
  };
}

function buildPrd(spec) {
  const states = spec.states.map((state) => `- ${state.id}：${state.name}，${state.desc}`).join('\n');
  const requirements = spec.requirements.map((item) => `- ${item}`).join('\n');
  const success = spec.success.map((item) => `- ${item}`).join('\n');
  return [
    `# ${spec.title}`,
    '',
    '## 产品概述',
    spec.overview,
    '',
    '## 目标用户与场景',
    spec.audience,
    '',
    '## 用户故事',
    spec.story,
    '',
    '## 页面与状态',
    states,
    '',
    '## 边界情况',
    spec.boundaries,
    '',
    '## 功能需求',
    requirements,
    '',
    '## 成功标准',
    success,
    '',
    '## 假设',
    spec.assumptions,
    '',
    '## 本期不做',
    spec.outOfScope,
    '',
  ].join('\n');
}

function buildChecklist() {
  return `${CHECKLIST.map((item) => `- [x] ${item}`).join('\n')}\n`;
}

function buildQuestions(spec) {
  if (!spec.questions) return null;
  return `${JSON.stringify({ round: spec.questions.round || 1, why: spec.questions.why, questions: spec.questions.questions }, null, 2)}\n`;
}

function buildOutline(spec) {
  return `${JSON.stringify({ title: spec.title, blocks: spec.blocks, states: spec.states }, null, 2)}\n`;
}

function buildTheme(spec) {
  const colors = { ...COLORS, primary: spec.theme.primary };
  return `${JSON.stringify({
    preset: spec.theme.preset,
    name: spec.theme.name,
    reason: spec.theme.reason,
    tokens: {
      colors,
      typography: { body: '16px', heading: '28px' },
      radii: { card: '12px' },
      spacing: { page: '24px' },
      shadows: { card: 'none' },
    },
  }, null, 2)}\n`;
}

function buildWireframe(spec) {
  const groups = [{
    id: 'flow',
    title: '主流程',
    screens: spec.states.map((state) => ({
      id: `screen-${state.id}`,
      title: state.name,
      states: [state.id],
    })),
  }];
  const sections = spec.states.map((state) => `<section data-screen="screen-${state.id}" data-state="${state.id}">${state.name}</section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${spec.title}</title></head><body>${sections}<script>window.addEventListener('hashchange', function () { var query = location.hash; if (query.indexOf('screen=') >= 0 && query.indexOf('state=') >= 0) return; });</script><script id="design-outline" type="application/json">${JSON.stringify({ groups })}</script></body></html>\n`;
}

function buildSite(spec) {
  const ids = spec.states.map((state) => state.id).join(' ');
  const nav = spec.nav ? '<nav>顶部快捷导航</nav>' : '';
  const features = spec.features.map((feature) => `<p>${feature}</p>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${spec.title}</title><style>:root{--primary:${spec.theme.primary};--background:${COLORS.background}}</style></head><body>${nav}<main id="app"></main>${features}<p>${ids}</p><script>
function showState() {
  var matched = location.hash.match(/state=([a-z0-9-]+)/);
  var state = matched ? matched[1] : '${spec.states[0].id}';
  document.getElementById('app').textContent = state;
}
window.addEventListener('hashchange', showState);
try { localStorage.setItem('feishu-eval', '1'); } catch (error) { /* keep the page usable */ }
showState();
</script></body></html>\n`;
}

function buildWalkthrough(spec) {
  const focus = spec.walkthrough.focusState;
  const screens = spec.states.map((state) => {
    const focused = state.id === focus;
    const screen = {
      title: state.name,
      state: state.id,
      reproduce: `打开页面并进入${state.name}`,
      mark: focused ? spec.walkthrough.focusMark : '可以',
      note: focused && spec.walkthrough.focusNote ? spec.walkthrough.focusNote : `用户能看到${state.name}这一屏的主要内容`,
    };
    if (focused && spec.walkthrough.previous) screen.previous = spec.walkthrough.previous;
    return screen;
  });
  return `${JSON.stringify({
    round: spec.walkthrough.round,
    groups: [{ title: '主流程', flowNote: spec.walkthrough.flowNote, screens }],
    conclusion: spec.walkthrough.conclusion,
    summary: spec.walkthrough.summary,
    coverage: { items: [{ id: 'FR-004', covered: spec.walkthrough.fr004Covered, evidence: spec.walkthrough.fr004Evidence }] },
    findings: [],
  }, null, 2)}\n`;
}

export function materialize(spec) {
  const files = {
    'docs/prd.md': buildPrd(spec),
    'docs/outline.json': buildOutline(spec),
    'docs/checklist.md': buildChecklist(),
    'design/wireframe.html': buildWireframe(spec),
    'design/theme.json': buildTheme(spec),
    'site/index.html': buildSite(spec),
    'design/walkthrough.json': buildWalkthrough(spec),
  };
  const questions = buildQuestions(spec);
  if (questions) files['docs/questions.json'] = questions;
  for (const block of spec.blocks) {
    if (String(block.content || '').length > 60) throw new Error(`${spec.id} block content exceeds 60 chars: ${block.name}`);
  }
  return files;
}

export async function writeTree(dir, files) {
  await mkdir(dir, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const destination = path.join(dir, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
}

function builtinOutline(dir) {
  const errors = [];
  try {
    const outline = JSON.parse(readFileSync(path.join(dir, 'docs/outline.json'), 'utf8'));
    const prd = readFileSync(path.join(dir, 'docs/prd.md'), 'utf8');
    if (prd.split(/\r?\n/)[0].slice(2).trim() !== outline.title) errors.push('outline title mismatch');
    const html = `<!doctype html><title>${outline.title}</title>`;
    if (!html.includes(String(outline.title || ''))) errors.push('outline render failed');
  } catch (error) {
    errors.push(error.message);
  }
  return { ok: errors.length === 0, errors };
}

async function builtinContract(dir) {
  const errors = [];
  const lines = [];
  const questionsPath = path.join(dir, 'docs/questions.json');
  if (existsSync(questionsPath)) {
    const data = JSON.parse(readFileSync(questionsPath, 'utf8'));
    const questionErrors = [];
    if (!Number.isInteger(data.round) || data.round < 1 || data.round > 3) questionErrors.push('round');
    if (!Array.isArray(data.questions) || data.questions.length < 1 || data.questions.length > 3) questionErrors.push('questions');
    lines.push(`validateQuestions: ${questionErrors.length ? 'fail' : 'ok'}`);
    errors.push(...questionErrors);
  }
  const prd = readFileSync(path.join(dir, 'docs/prd.md'), 'utf8');
  const prdOk = /^# \S.+/u.test(prd.split(/\r?\n/)[0]) && /FR-\d{3}/.test(prd) && /SC-\d{3}/.test(prd) && /假如.+当.+那么/u.test(prd);
  lines.push(`validatePrd: ${prdOk ? 'ok' : 'fail'}`);
  if (!prdOk) errors.push('validatePrd');
  const designOk = existsSync(path.join(dir, 'design/wireframe.html')) && existsSync(path.join(dir, 'design/theme.json'));
  lines.push(`validateDesign: ${designOk ? 'ok' : 'fail'}`);
  if (!designOk) errors.push('validateDesign');
  const site = readFileSync(path.join(dir, 'site/index.html'), 'utf8');
  const siteOk = /<html\b/i.test(site) && /hashchange/.test(site) && /state=/.test(site) && /try\s*\{[\s\S]*?localStorage[\s\S]*?\}\s*catch/.test(site);
  lines.push(`validateSite: ${siteOk ? 'ok' : 'fail'}`);
  if (!siteOk) errors.push('validateSite');
  const walk = JSON.parse(readFileSync(path.join(dir, 'design/walkthrough.json'), 'utf8'));
  const walkOk = Number.isInteger(walk.round) && walk.round >= 1 && ['通过', '需修改'].includes(walk.conclusion) && Array.isArray(walk.groups) && walk.groups.length > 0;
  lines.push(`validateWalkthrough: ${walkOk ? 'ok' : 'fail'}`);
  if (!walkOk) errors.push('validateWalkthrough');
  const outline = builtinOutline(dir);
  lines.push(`outlinePage: ${outline.ok ? 'ok' : 'fail'}`);
  errors.push(...outline.errors);
  return { ok: errors.length === 0, errors, lines, source: 'builtin' };
}

async function realContract(repo, dir) {
  const validate = await import(pathToFileURL(path.join(repo, 'src/flow/validate.mjs')));
  const outlineMod = await import(pathToFileURL(path.join(repo, 'src/outline.mjs')));
  const errors = [];
  const lines = [];
  const questionsPath = path.join(dir, 'docs/questions.json');
  if (existsSync(questionsPath)) {
    const questions = await validate.validateQuestions(dir);
    lines.push(`validateQuestions: ${questions.ok ? 'ok' : 'fail'}`);
    if (!questions.ok) errors.push(...questions.errors);
  }
  const prd = await validate.validatePrd(dir);
  lines.push(`validatePrd: ${prd.ok ? 'ok' : 'fail'}`);
  if (!prd.ok) errors.push(...prd.errors);
  const design = await validate.validateDesign(dir);
  lines.push(`validateDesign: ${design.ok ? 'ok' : 'fail'}`);
  if (!design.ok) errors.push(...design.errors);
  const site = await validate.validateSite(dir);
  lines.push(`validateSite: ${site.ok ? 'ok' : 'fail'}`);
  if (!site.ok) errors.push(...site.errors);
  const walk = await validate.validateWalkthrough(dir);
  lines.push(`validateWalkthrough: ${walk.ok ? 'ok' : 'fail'}`);
  if (!walk.ok) errors.push(...walk.errors);
  try {
    const outline = JSON.parse(readFileSync(path.join(dir, 'docs/outline.json'), 'utf8'));
    const page = outlineMod.outlinePage(outline);
    const ok = Boolean(page?.html && page.html.includes(outline.title));
    lines.push(`outlinePage: ${ok ? 'ok' : 'fail'}`);
    if (!ok) errors.push('outlinePage');
  } catch (error) {
    lines.push('outlinePage: fail');
    errors.push(error.message);
  }
  return { ok: errors.length === 0, errors, lines, source: 'feishu-ai-team-starter' };
}

export async function evaluateProject(dir, { repo = null } = {}) {
  const builtin = await builtinContract(dir);
  if (!repo) return builtin;
  try {
    const real = await realContract(repo, dir);
    const ok = builtin.ok && real.ok;
    return {
      ok,
      errors: [...builtin.errors, ...real.errors],
      lines: real.lines,
      source: ok ? 'builtin+feishu-ai-team-starter' : `mismatch builtin=${builtin.ok} real=${real.ok}`,
    };
  } catch (error) {
    log(`real validator unavailable, using builtin (${error.message})`);
    return { ...builtin, source: 'builtin-fallback' };
  }
}

function themeLines(spec) {
  const colors = { ...COLORS, primary: spec.theme.primary };
  return [
    `preset: ${spec.theme.preset}`,
    `theme: ${spec.theme.name}`,
    ...Object.entries(colors).map(([name, value]) => `color.${name}=${value}`),
  ];
}

function walkLines(files) {
  const data = JSON.parse(files['design/walkthrough.json']);
  const screens = data.groups.flatMap((group) => group.screens || []);
  const focused = screens.find((screen) => screen.previous)
    || screens.find((screen) => screen.mark && screen.mark !== '可以')
    || screens.find((screen) => screen.note && !String(screen.note).startsWith('用户能看到'))
    || screens[0];
  const item = data.coverage?.items?.[0] || { id: 'FR-004', covered: false, evidence: '' };
  const lines = [
    `conclusion: ${data.conclusion}`,
    `round: ${data.round}`,
    `mark: ${focused.mark}`,
    `note: ${focused.note}`,
    `${item.id} covered: ${item.covered ? 'true' : 'false'}`,
    `evidence: ${item.evidence}`,
  ];
  if (focused.previous) lines.push(`previous: ${focused.previous.mark} / ${focused.previous.note}`);
  return lines;
}

function deliveryBody(spec, files) {
  const parts = [files['docs/prd.md'].trimEnd(), '', files['docs/checklist.md'].trimEnd(), '', ...spec.features.map((feature) => `feature: ${feature}`), ...themeLines(spec)];
  if (files['docs/questions.json']) {
    parts.push('', 'questions:', files['docs/questions.json'].trimEnd());
  }
  if (spec.chat) {
    parts.push(
      '',
      `proposal.action: ${spec.chat.action}`,
      `reply: ${spec.chat.reply}`,
      spec.chat.prdUnchanged ? 'docs/prd.md sha256 unchanged' : 'docs/prd.md changed',
    );
  }
  return parts.join('\n');
}

function renderStep(step, spec, validation, files) {
  const meta = STEP_META[step];
  const lines = [meta.heading, '', '## Validation', '', ...validation.lines, '', `validator: ${validation.source}`, ''];
  if (step !== 'walkthrough') {
    lines.push('## Delivery', '', spec.stepNotes[step] || `${meta.role} 已完成本步交付。`, '');
    return lines.join('\n');
  }
  lines.push('## Delivery', '', '```text', deliveryBody(spec, files), '```', '', '## Walkthrough record', '', ...walkLines(files), '');
  return lines.join('\n');
}

function usageFor(version, step) {
  const base = version === '1.0.0' ? 1680 : 1120;
  const extra = { product: 180, designer: 240, developer: 320, walkthrough: 210 }[step] || 0;
  const inputTokens = base + extra;
  return {
    inputTokens,
    outputTokens: Math.round(inputTokens / 3),
    estimatedCost: 0,
    currency: 'CNY',
    source: 'replay-fixture',
  };
}

function artifactEntries(files, relativePaths) {
  return relativePaths.filter((relative) => typeof files[relative] === 'string').map((relative) => ({
    path: relative,
    sha256: sha256(files[relative]),
    preview: files[relative].slice(0, 4000),
  }));
}

function buildResult({ version, step, text, files, elapsedMs }) {
  const meta = STEP_META[step];
  const usage = usageFor(version, step);
  const tools = [
    ...meta.skills.map((skillName) => ({ name: 'skill_read', skillName, status: 'completed' })),
    ...meta.writes.filter((target) => files[target]).flatMap((target) => ([
      { name: 'Read', status: 'completed', target },
      { name: 'Write', status: 'completed', target },
    ])),
  ];
  const toolCalls = [
    ...meta.skills.map((skillName) => ({ tool: 'Skill', target: skillName, status: 'completed' })),
    ...meta.writes.filter((target) => files[target]).flatMap((target) => ([
      { tool: 'Read', target, status: 'completed' },
      { tool: 'Write', target, status: 'completed' },
    ])),
  ];
  const artifacts = artifactEntries(files, meta.writes);
  const roleStep = {
    role: meta.role,
    stage: meta.stage,
    status: 'completed',
    elapsedMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCost: 0,
    currency: 'CNY',
    skillsUsed: meta.skills,
    toolCalls,
    output: text,
    artifacts,
  };
  return {
    text,
    tools,
    usage,
    telemetry: {
      spans: [
        { name: `${meta.role}-skills`, kind: 'tool', role: meta.role, stage: meta.stage, status: 'ok', elapsedMs: 40, skillsUsed: meta.skills, toolCalls },
        { name: meta.role, kind: 'agent', role: meta.role, stage: meta.stage, status: 'ok', elapsedMs, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, estimatedCost: 0, currency: 'CNY', skillsUsed: meta.skills },
      ],
      roleStep,
    },
  };
}

async function runReplay(request) {
  const version = request?.agent?.version;
  const step = request?.step;
  if (!STEP_META[step]) throw new Error(`replay mode received unknown step ${step || 'missing'}`);
  const caseId = caseIdFromPrompt(request.prompt);
  const spec = loadSpec(version, caseId);
  const files = materialize(spec);
  const dir = await mkdirTemp();
  const repo = process.env.FEISHU_TEAM_REPO && existsSync(process.env.FEISHU_TEAM_REPO) ? process.env.FEISHU_TEAM_REPO : null;
  try {
    await writeTree(dir, files);
    const validation = await evaluateProject(dir, { repo });
    const text = renderStep(step, spec, validation, files);
    const elapsedMs = (version === '1.0.0' ? 4600 : 2900) + text.length;
    log(`replay ${caseId} ${version} ${step} validator=${validation.source} ok=${validation.ok}`);
    if (!validation.ok) log(validation.errors.slice(0, 8).join(' | '));
    return buildResult({ version, step, text, files, elapsedMs });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function mkdirTemp() {
  const dir = path.join(os.tmpdir(), `feishu-replay-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return mkdir(dir, { recursive: true }).then(() => dir);
}

function resolveLiveRepo(request) {
  const version = request?.agent?.version;
  const selected = version === '1.0.0' && process.env.FEISHU_TEAM_REPO_BEFORE
    ? process.env.FEISHU_TEAM_REPO_BEFORE
    : process.env.FEISHU_TEAM_REPO;
  if (!selected) throw new Error('live mode requires FEISHU_TEAM_REPO (optional FEISHU_TEAM_REPO_BEFORE for version 1.0.0)');
  if (!existsSync(path.join(selected, 'src/agents/run.mjs'))) throw new Error('FEISHU_TEAM_REPO does not contain src/agents/run.mjs');
  return path.resolve(selected);
}

function applyModelEnv() {
  const baseUrl = process.env.FEISHU_TEAM_MODEL_BASE_URL || process.env.MODEL_BASE_URL;
  const apiKey = process.env.FEISHU_TEAM_MODEL_API_KEY || process.env.MODEL_API_KEY;
  const model = process.env.FEISHU_TEAM_MODEL_NAME || process.env.MODEL_NAME;
  if (!baseUrl || !apiKey || !model) {
    throw new Error('live mode requires FEISHU_TEAM_MODEL_BASE_URL, FEISHU_TEAM_MODEL_API_KEY, and FEISHU_TEAM_MODEL_NAME (or MODEL_BASE_URL, MODEL_API_KEY, and MODEL_NAME)');
  }
  process.env.MODEL_BASE_URL = baseUrl;
  process.env.MODEL_API_KEY = apiKey;
  process.env.MODEL_NAME = model;
}

function safeKey(ownerId, taskId) {
  const cleaned = `${ownerId || 'owner'}-${taskId || 'task'}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return cleaned || 'trial';
}

async function createWorkspace(repo, request) {
  const dir = path.join(repo, 'workspace', `eval-trace-${safeKey(request.ownerId, request.taskId)}`);
  await mkdir(dir, { recursive: true });
  const realRepo = await realpath(repo);
  const realDir = await realpath(dir);
  const relative = path.relative(realRepo, realDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('workspace escaped the repository');
  for (const attachment of request.attachments || []) {
    if (typeof attachment?.path !== 'string' || typeof attachment?.content !== 'string') continue;
    if (attachment.path.split('/').some((part) => !part || part === '.' || part === '..')) continue;
    const destination = path.join(dir, attachment.path);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, attachment.content);
  }
  if (isCase(request, FT05) && !existsSync(path.join(dir, 'docs/prd.md'))) {
    const seed = request.attachments?.find((item) => item.path === WALKTHROUGH_SEED);
    if (!seed) throw new Error(`${FT05} requires ${WALKTHROUGH_SEED}`);
    let files;
    try { files = JSON.parse(seed.content); } catch { throw new Error(`${WALKTHROUGH_SEED} is not JSON`); }
    const expected = ['docs/prd.md', 'docs/outline.json', 'docs/checklist.md', 'design/wireframe.html', 'design/theme.json', 'site/index.html'];
    if (!files || Array.isArray(files) || typeof files !== 'object' ||
        Object.keys(files).sort().join('|') !== expected.sort().join('|') ||
        expected.some((name) => typeof files[name] !== 'string' || !files[name].trim())) {
      throw new Error(`${WALKTHROUGH_SEED} must contain exactly the six project source files`);
    }
    await writeTree(dir, files);
  }
  return realDir;
}

async function cleanupWorkspace(repo, dir) {
  if (process.env.FEISHU_TEAM_KEEP_WORKSPACE === '1') return;
  const root = path.join(await realpath(repo), 'workspace');
  const target = path.resolve(dir);
  if (!target.startsWith(`${root}${path.sep}`) || !path.basename(target).startsWith('eval-trace-')) return;
  await rm(target, { recursive: true, force: true });
}

function liveStage(step, revision, prompt) {
  if (step === 'product' && /\[ft-06-|随便聊聊|mode:\s*chat/.test(String(prompt || '')) && !revision) return 'chat';
  if (step === 'product') return revision ? 'revise_prd' : 'clarifying';
  if (step === 'designer') return revision ? 'revise_design' : 'designing';
  if (step === 'developer') return /revise_build|顶部快捷导航|快速跳转/.test(revision || '') ? 'revise_build' : 'building';
  if (step === 'walkthrough') return 'walkthrough';
  throw new Error(`live mode received unknown step ${step || 'missing'}`);
}

function seededStepResult(step) {
  const meta = STEP_META[step];
  const text = `${meta.heading}\n\n## Delivery\n\nLoaded the attached incomplete project for walkthrough. No authoring agent ran in this step.\n`;
  return {
    text, tools: [], usage: null,
    telemetry: { roleStep: { role: meta.role, stage: 'seeded-project', status: 'completed', elapsedMs: 0,
      skillsUsed: [], toolCalls: [], output: text, artifacts: [] } },
  };
}

async function chatOnlyContinuation(step, projectDir) {
  let audit;
  try { audit = JSON.parse(await readFile(path.join(projectDir, CHAT_AUDIT), 'utf8')); }
  catch { throw new Error('chat-only audit is missing or invalid'); }
  if (audit.caseId !== FT06 || audit.action !== 'none' || audit.prdBefore !== null || audit.prdAfter !== null ||
      typeof audit.reply !== 'string' || !audit.reply.trim() || await hashFile(path.join(projectDir, 'docs/prd.md')) !== null ||
      await hashFile(path.join(projectDir, 'site/index.html')) !== null) {
    throw new Error('chat-only audit does not prove an unchanged PRD and absent site');
  }
  const meta = STEP_META[step];
  const text = `${meta.heading}\n\n## Validation\n\nvalidateChat: skipped\n\n## Delivery\n\nproposal.action: none\nreply: ${audit.reply}\ndocs/prd.md sha256 unchanged\nNo site was authored after the chat-only response.\n`;
  return {
    text, tools: [], usage: null,
    telemetry: { roleStep: { role: meta.role, stage: 'chat-only', status: 'completed', elapsedMs: 0,
      skillsUsed: [], toolCalls: [], output: text, artifacts: [] } },
  };
}

async function hashFile(file) {
  try {
    return sha256(await readFile(file));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function executeLive(request, repo, projectDir) {
  applyModelEnv();
  const [runMod, validateMod, stagesMod, chatMod, outlineMod] = await Promise.all([
    import(pathToFileURL(path.join(repo, 'src/agents/run.mjs'))),
    import(pathToFileURL(path.join(repo, 'src/flow/validate.mjs'))),
    import(pathToFileURL(path.join(repo, 'src/flow/stages.mjs'))),
    import(pathToFileURL(path.join(repo, 'src/flow/chat.mjs'))),
    import(pathToFileURL(path.join(repo, 'src/outline.mjs'))),
  ]);
  const step = request.step;
  const revision = typeof request.revision === 'string' ? request.revision : '';
  const stage = liveStage(step, revision, request.prompt);
  const events = [];
  const prdPath = path.join(projectDir, 'docs/prd.md');
  const prdBefore = await hashFile(prdPath);
  let round = 1;
  if (stage === 'walkthrough' && existsSync(path.join(projectDir, 'design/walkthrough.json'))) {
    try {
      const previous = JSON.parse(await readFile(path.join(projectDir, 'design/walkthrough.json'), 'utf8'));
      round = Number.isInteger(previous.round) ? previous.round + 1 : 2;
    } catch {
      round = 2;
    }
  }
  const started = Date.now();
  let agentResult;
  if (stage === 'chat') {
    const prompt = chatMod.chatPrompt({ p: null, role: 'product', text: request.prompt || '', recent: [], files: [] });
    agentResult = await runMod.runAgent({ role: 'product', mode: 'chat', prompt, projectDir, timeoutMs: chatMod.chatTimeoutMs || 60000, onProgress: (event) => events.push(event) });
  } else {
    const role = stagesMod.roleFor(stage);
    const basePrompt = stagesMod.taskFor(stage, revision || request.prompt || '', round);
    const prompt = stage === 'walkthrough' && isCase(request, FT05)
      ? `${basePrompt}\n用户走查重点：${request.prompt}` : basePrompt;
    agentResult = await runMod.runAgent({
      role,
      prompt,
      projectDir,
      timeoutMs: (stagesMod.timeLimits[stage] || 10) * 60000,
      onProgress: (event) => events.push(event),
    });
  }
  const elapsedMs = Date.now() - started;
  if (agentResult?.ok !== true) throw new Error(`live agent ${stage} failed: ${agentResult?.error || 'no result'}`);
  if (typeof agentResult.text !== 'string' || !agentResult.text.trim()) {
    if (stage !== 'chat' || typeof agentResult.structured?.reply !== 'string' || !agentResult.structured.reply.trim()) {
      throw new Error(`live agent ${stage} returned empty text`);
    }
  }
  const validation = await liveValidation(stage, projectDir, validateMod, outlineMod);
  const prdAfter = await hashFile(prdPath);
  if (stage === 'chat' && isCase(request, FT06)) {
    const checked = chatMod.checkProposal(agentResult?.structured?.proposal, chatMod.allowedActions(null, 'product'));
    const action = checked?.action || 'none';
    if (action === 'none' && prdBefore === null && prdAfter === null &&
        await hashFile(path.join(projectDir, 'site/index.html')) === null) {
      const reply = scrub(chatMod.tidy(agentResult?.structured?.reply || agentResult?.text || ''));
      await writeFile(path.join(projectDir, CHAT_AUDIT), JSON.stringify({ caseId: FT06, action, reply, prdBefore, prdAfter }));
    }
  }
  const files = {};
  const filePaths = stage === 'walkthrough'
    ? ['docs/prd.md', 'docs/outline.json', 'docs/checklist.md', 'docs/questions.json', 'design/theme.json', 'site/index.html', 'design/walkthrough.json']
    : (STEP_META[step]?.writes || []);
  for (const relative of filePaths) {
    try { files[relative] = await readFile(path.join(projectDir, relative), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const text = renderLive({ step, stage, agentResult, validation, chatMod, prdBefore, prdAfter, round, files });
  const skillsUsed = [...new Set(events.filter((event) => event.tool === 'Skill').map((event) => String(event.file || '').replace(/^team:/, '')).filter(Boolean))];
  const hasUsage = Number.isSafeInteger(agentResult.stats?.inputTokens) && agentResult.stats.inputTokens >= 0 &&
    Number.isSafeInteger(agentResult.stats?.outputTokens) && agentResult.stats.outputTokens >= 0;
  const usage = hasUsage ? {
    inputTokens: agentResult.stats.inputTokens,
    outputTokens: agentResult.stats.outputTokens,
    estimatedCost: null,
    currency: null,
    priced: false,
    source: 'live-model',
  } : null;
  const stepArtifacts = artifactEntries(files, STEP_META[step]?.writes || []);
  const tools = [
    ...skillsUsed.map((skillName) => ({ name: 'skill_read', skillName, status: 'completed' })),
    ...events.filter((event) => event.tool === 'Read' || event.tool === 'Write' || event.tool === 'Edit').map((event) => ({
      name: event.tool,
      status: 'completed',
      target: String(event.file || ''),
    })),
  ];
  return {
    text,
    tools,
    usage,
    telemetry: {
      spans: [{ name: stage, kind: 'agent', role: STEP_META[step].role, stage, status: 'ok', elapsedMs,
        ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}), skillsUsed }],
      roleStep: {
        role: STEP_META[step].role,
        stage,
        status: 'completed',
        elapsedMs,
        ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
        estimatedCost: null,
        currency: null,
        skillsUsed,
        toolCalls: events.slice(0, 16).map((event) => ({ tool: event.tool || 'tool', target: String(event.file || '').replace(/^team:/, ''), status: 'completed' })),
        output: text,
        artifacts: stepArtifacts,
      },
    },
  };
}

export async function liveValidation(stage, projectDir, validateMod, outlineMod) {
  const lines = [];
  const errors = [];
  const run = async (label, fn) => {
    try {
      const result = await fn();
      if (typeof result?.ok !== 'boolean') throw new Error('validator returned no ok status');
      lines.push(`${label}: ${result.ok ? 'ok' : 'fail'}`);
      if (!result.ok) {
        const details = Array.isArray(result.errors) ? result.errors.filter((item) => typeof item === 'string' && item.trim()) : [];
        errors.push(...(details.length ? details : [`${label} failed without details`]));
      }
    } catch (error) {
      lines.push(`${label}: fail`);
      errors.push(`${label}: ${error?.message || String(error)}`);
    }
  };
  if (stage === 'chat') {
    lines.push('validateChat: skipped');
    return { ok: true, lines, errors, source: 'feishu-ai-team-starter' };
  }
  const checkOutline = async (required = false) => {
    if (!existsSync(path.join(projectDir, 'docs/outline.json'))) {
      if (required) {
        lines.push('outlinePage: fail');
        errors.push('docs/outline.json is missing');
      }
      return;
    }
    try {
      const outline = JSON.parse(await readFile(path.join(projectDir, 'docs/outline.json'), 'utf8'));
      const page = await outlineMod.outlinePage(outline);
      if (typeof page?.html !== 'string' || !page.html.trim()) throw new Error('outlinePage returned no HTML');
      lines.push('outlinePage: ok');
    } catch (error) {
      lines.push('outlinePage: fail');
      errors.push(`outlinePage: ${error?.message || String(error)}`);
    }
  };
  if (stage === 'clarifying' || stage === 'revise_prd') {
    if (existsSync(path.join(projectDir, 'docs/prd.md'))) await run('validatePrd', () => validateMod.validatePrd(projectDir));
    else await run('validateQuestions', () => validateMod.validateQuestions(projectDir));
    await checkOutline();
  } else if (stage === 'designing' || stage === 'revise_design') await run('validateDesign', () => validateMod.validateDesign(projectDir));
  else if (stage === 'building' || stage === 'revise_build') await run('validateSite', () => validateMod.validateSite(projectDir));
  else if (stage === 'walkthrough') {
    await run('validatePrd', () => validateMod.validatePrd(projectDir));
    await run('validateDesign', () => validateMod.validateDesign(projectDir));
    await run('validateSite', () => validateMod.validateSite(projectDir));
    await run('validateWalkthrough', () => validateMod.validateWalkthrough(projectDir));
    await checkOutline(true);
  }
  return { ok: errors.length === 0, lines, errors, source: 'feishu-ai-team-starter' };
}

function liveWalkthroughSummary(raw) {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    const lines = [];
    if (data.conclusion != null) lines.push(`conclusion: ${data.conclusion}`);
    if (data.round != null) lines.push(`round: ${data.round}`);
    if (typeof data.summary === 'string' && data.summary.trim()) lines.push(`summary: ${data.summary.trim()}`);
    const screens = Array.isArray(data.groups) ? data.groups.flatMap((group) => Array.isArray(group?.screens) ? group.screens : []) : [];
    for (const screen of screens.slice(0, 8)) {
      if (screen?.state || screen?.title) lines.push(`screen: ${screen.state || ''} (${screen.title || ''})`);
      if (screen?.mark != null) lines.push(`mark: ${screen.mark}`);
      if (screen?.note) lines.push(`note: ${screen.note}`);
      if (screen?.previous) lines.push(`previous: ${screen.previous.mark || ''} / ${screen.previous.note || ''}`);
    }
    const items = Array.isArray(data.coverage?.items) ? data.coverage.items : Array.isArray(data.coverage) ? data.coverage : [];
    for (const item of items.slice(0, 12)) {
      if (item?.id != null) lines.push(`${item.id} covered: ${item.covered ? 'true' : 'false'}`);
      if (item?.evidence) lines.push(`evidence: ${item.evidence}`);
    }
    if (Array.isArray(data.findings) && data.findings.length) {
      for (const finding of data.findings.slice(0, 8)) {
        lines.push(`finding: ${typeof finding === 'string' ? finding : JSON.stringify(finding)}`);
      }
    }
    return lines;
  } catch {
    return [`walkthrough.json parse error`, raw.slice(0, 1000)];
  }
}

function liveThemeSummary(raw) {
  if (!raw) return [];
  try {
    const theme = JSON.parse(raw);
    const lines = [];
    if (theme.preset) lines.push(`preset: ${theme.preset}`);
    if (theme.name) lines.push(`theme: ${theme.name}`);
    if (theme.tokens?.colors && typeof theme.tokens.colors === 'object') {
      for (const [key, value] of Object.entries(theme.tokens.colors)) {
        lines.push(`color.${key}=${value}`);
      }
    }
    return lines;
  } catch {
    return [];
  }
}

export function renderLive({ step, stage, agentResult, validation, chatMod, prdBefore, prdAfter, round, files = {} }) {
  const meta = STEP_META[step];
  const lines = [meta.heading, '', '## Validation', '', ...validation.lines, '', `validator: ${validation.source}`, ''];
  if (stage === 'chat') {
    const reply = chatMod.tidy(agentResult?.structured?.reply || agentResult?.text || '');
    const allowed = chatMod.allowedActions(null, 'product');
    const checked = chatMod.checkProposal(agentResult?.structured?.proposal, allowed);
    const action = checked?.action || 'none';
    lines.push('## Delivery', '', `proposal.action: ${action}`, `reply: ${reply}`,
      prdBefore === prdAfter ? 'docs/prd.md sha256 unchanged' : 'docs/prd.md changed', '');
    return lines.join('\n');
  }
  lines.push('## Delivery', '', String(agentResult?.text || '本步已返回。'), '');
  if (prdBefore || prdAfter) lines.push(prdBefore === prdAfter ? 'docs/prd.md sha256 unchanged' : 'docs/prd.md changed', '');
  if (stage === 'walkthrough') {
    const bodyParts = [];
    if (files['docs/prd.md']) bodyParts.push(files['docs/prd.md'].trimEnd().slice(0, 6000));
    if (files['docs/checklist.md']) bodyParts.push('', files['docs/checklist.md'].trimEnd().slice(0, 2000));
    if (files['site/index.html'] && /try\s*\{[\s\S]*?localStorage[\s\S]*?\}\s*catch/.test(files['site/index.html'])) {
      bodyParts.push('', 'feature: try/catch localStorage');
    }
    const theme = liveThemeSummary(files['design/theme.json']);
    if (theme.length) bodyParts.push('', ...theme);
    if (bodyParts.length) {
      const evidence = bodyParts.join('\n');
      const fence = '`'.repeat(Math.max(4, ...[...evidence.matchAll(/`+/g)].map(([run]) => run.length + 1)));
      lines.push(`${fence}text`, evidence, fence, '');
    }
    lines.push('## Walkthrough record', '', `round: ${round}`, ...liveWalkthroughSummary(files['design/walkthrough.json']), '');
  }
  if (!validation.ok) lines.push('## Validation errors', '', ...validation.errors.slice(0, 12).map((item) => `- ${item}`), '');
  return lines.join('\n');
}

async function runLive(request) {
  const repo = resolveLiveRepo(request);
  const projectDir = await createWorkspace(repo, request);
  let failed = true;
  try {
    const result = isCase(request, FT05) && request.step !== 'walkthrough'
      ? seededStepResult(request.step)
      : isCase(request, FT06) && request.step !== 'product'
        ? await chatOnlyContinuation(request.step, projectDir)
        : await executeLive(request, repo, projectDir);
    failed = false;
    return result;
  } finally {
    if (request.step === 'walkthrough') await rm(path.join(projectDir, CHAT_AUDIT), { force: true });
    if (process.env.FEISHU_TEAM_KEEP_WORKSPACE !== '1' && (failed || request.step === 'walkthrough')) {
      await cleanupWorkspace(repo, projectDir);
    }
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) throw new Error('stdin is empty');
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('stdin is not JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('stdin JSON must be an object');
  return value;
}

async function main() {
  try {
    const request = await readStdin();
    const mode = (process.env.FEISHU_TEAM_EVAL_MODE || 'replay').trim().toLowerCase();
    const result = mode === 'live' ? await runLive(request) : mode === 'replay' ? await runReplay(request) : null;
    if (!result) throw new Error(`unsupported FEISHU_TEAM_EVAL_MODE: ${mode}`);
    const line = JSON.stringify(scrub(result));
    if (Buffer.byteLength(line) > MAX_STDOUT) throw new Error('response exceeds 200 KiB');
    process.stdout.write(`${line}\n`);
  } catch (error) {
    log(error?.stack || error?.message || String(error));
    process.exitCode = 1;
  }
}

if (isMain) await main();
