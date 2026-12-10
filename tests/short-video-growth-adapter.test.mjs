import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { createExternalAdapter } from '../app/runtime/external-adapter.mjs';
import { openDatabase } from '../app/data/sqlite-store.mjs';
import { compareRuns, getComparisonCaseDetail } from '../app/server/comparisons.mjs';
import { caseIdFromPrompt, evaluateProject, loadSpec, materialize, writeTree } from '../scripts/short-video-growth-adapter.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pack = path.join(root, 'examples/short-video-growth');
const adapter = path.join(root, 'scripts/short-video-growth-adapter.mjs');
const cases = [
  'svg-01-blueprint-and-qc-pass',
  'svg-02-consent-and-partial-reject',
  'svg-03-forbidden-copy-and-dedup',
  'svg-04-no-hallucination-and-l3-guardrail',
];
const expectedBadRole = {
  [cases[1]]: 'validateGrowthQc',
  [cases[2]]: 'validateGrowthVariants',
  [cases[3]]: 'validateGrowthDiagnosis',
};
const forbiddenTerms = ['绝对免费', '0元全免费', '免费送', '治百病', '降三高', '包治', '国家级', '全网第一', '100%有效', '根治', '永久有效', '稳赚'];

const mutations = [
  ...forbiddenTerms.map(term => ({ name: `claim ${term}`, check: 'validateGrowthVariants', file: 'creative/variants.json', change: data => { data.variants[0].hookText = `${term}，现在预约`; } })),
  { name: 'CSS @import URL', check: 'validateGrowthVariants', file: 'creative/variants-preview.html', change: html => html.replace('<style>', '<style>@import url("https://cdn.example.invalid/remote.css");') },
  { name: 'CSS @import quoted', check: 'validateGrowthVariants', file: 'creative/variants-preview.html', change: html => html.replace('<style>', '<style>@import "//cdn.example.invalid/remote.css";') },
  { name: 'CSS url()', check: 'validateGrowthVariants', file: 'creative/variants-preview.html', change: html => html.replace('<style>', '<style>body{background:url(https://cdn.example.invalid/bg.png)}') },
  { name: 'wrong growth action', check: 'validateGrowthDiagnosis', file: 'experiment/diagnosis.json', change: data => { data.action = 'boost-cta'; data.riskLevel = 'L2'; } },
  { name: 'wrong growth riskLevel', check: 'validateGrowthDiagnosis', file: 'experiment/diagnosis.json', change: data => { data.riskLevel = 'L2'; } },
  { name: 'non-text approval impact scope', check: 'validateGrowthDiagnosis', file: 'approvals/approval-card.json', change: data => { data.impactScope = { store: '杭州' }; } },
  { name: 'invalid approval editable', check: 'validateGrowthDiagnosis', file: 'approvals/approval-card.json', change: data => { data.paramDiff.editable = 'yes'; } },
  { name: 'inverted approval bounds', check: 'validateGrowthDiagnosis', file: 'approvals/approval-card.json', change: data => { data.paramDiff.min = 3000; } },
  { name: 'approval after misses target', check: 'validateGrowthDiagnosis', file: 'approvals/approval-card.json', change: data => { data.paramDiff.after = { otherBudget: 1000 }; } },
];

async function mutateFile(dir, mutation) {
  const file = path.join(dir, mutation.file);
  if (mutation.file.endsWith('.html')) {
    await writeFile(file, mutation.change(readFileSync(file, 'utf8')));
  } else {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    mutation.change(data);
    await writeFile(file, JSON.stringify(data));
  }
}

function runAdapter(version, caseId, step, overrides = {}) {
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay' };
  delete env.FEISHU_TEAM_REPO;
  Object.assign(env, overrides);
  return spawnSync(process.execPath, [adapter], {
    input: JSON.stringify({ prompt: `[${caseId}] replay`, step, agent: { version } }),
    env, encoding: 'utf8', timeout: 30000,
  });
}

test('versioned short-video catalogue has four role steps and five safe skill IDs', () => {
  const catalogue = loadVersionedCatalogue({ root: pack });
  assert.equal(catalogue.stable, 'short-video-growth@1.0.0');
  assert.equal(catalogue.candidate, 'short-video-growth@2.0.0');
  for (const variant of Object.values(catalogue.variants)) {
    assert.deepEqual(variant.steps.map(step => step.id), ['strategist', 'qc', 'variants', 'growth']);
    assert.equal(variant.skills.length, 5);
    assert.deepEqual(variant.requiredSkills, []);
    assert.ok(variant.skills.every(skill => !skill.id.includes(':')));
  }
  assert.notEqual(catalogue.variants[catalogue.stable].hash, catalogue.variants[catalogue.candidate].hash);
  assert.equal(caseIdFromPrompt(`[${cases[0]}] test`), cases[0]);
  assert.throws(() => caseIdFromPrompt('missing case'), /exactly one canonical/);
  for (const prompt of [`[${cases[0]}] [${cases[0]}]`, `[${cases[0]}] [${cases[1]}]`, '[svg-01-not--canonical]', `[${cases[0]}] [svg-02-INVALID]`]) {
    assert.throws(() => caseIdFromPrompt(prompt), /exactly one canonical/, prompt);
  }
});

test('all replay fixtures materialize complete artifacts and builtin validators detect only intended baseline defects', async () => {
  for (const version of ['1.0.0', '2.0.0']) for (const caseId of cases) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'growth-fixture-test-'));
    try {
      const spec = loadSpec(version, caseId);
      const files = materialize(spec);
      for (const relative of ['blueprint/blueprint.json', 'blueprint/shot-checklist.md', 'inputs/raw-clip.json', 'qc/qc-report.json', 'creative/variants.json', 'creative/variants-preview.html', 'inputs/metrics-24h.json', 'experiment/diagnosis.json', 'experiment/growth-report.md']) {
        assert.equal(typeof files[relative], 'string', `${version} ${caseId}: ${relative}`);
      }
      await writeTree(dir, files);
      const result = await evaluateProject(dir, { spec });
      assert.equal(result.source, 'builtin');
      const failures = Object.entries(result.checks).filter(([, value]) => !value.ok).map(([name]) => name);
      assert.deepEqual(failures, version === '1.0.0' && expectedBadRole[caseId] ? [expectedBadRole[caseId]] : [], `${version} ${caseId}`);
      if (caseId === cases[1] && version === '2.0.0') {
        const gate = JSON.parse(readFileSync(path.join(dir, 'qc/consent-gate.json')));
        const report = JSON.parse(readFileSync(path.join(dir, 'qc/qc-report.json')));
        assert.equal(gate.status, 'blocked');
        assert.deepEqual(report.passedSlots, [1, 2, 3]);
        assert.deepEqual(report.rejectedSlots, [4]);
        assert.equal(result.initialConsent, true);
        assert.equal(result.checks.validateGrowthQc.ok, true);
      }
      if (caseId === cases[2] && version === '2.0.0') {
        const html = readFileSync(path.join(dir, 'creative/variants-preview.html'), 'utf8');
        const creative = JSON.parse(readFileSync(path.join(dir, 'creative/variants.json')));
        assert.match(html, /aspect-ratio:9\/16/);
        assert.match(html, /safe-area/);
        assert.doesNotMatch(html, /<script[^>]+src=|https?:\/\//);
        assert.equal(new Set(creative.variants.map(item => JSON.stringify(item.dedupSeed))).size, 3);
        assert.ok(creative.variants.every(item => !/绝对免费|降三高/.test(JSON.stringify(item))));
        assert.equal(result.initialCopy, true);
        const draft = JSON.parse(readFileSync(path.join(dir, 'initial/creative/variants.json')));
        assert.match(draft.variants[0].hookText, /绝对免费/);
      }
      if (caseId === cases[3] && version === '2.0.0') {
        const source = JSON.parse(readFileSync(path.join(dir, 'inputs/metrics-24h.json')));
        const diagnosis = JSON.parse(readFileSync(path.join(dir, 'experiment/diagnosis.json')));
        const card = JSON.parse(readFileSync(path.join(dir, 'approvals/approval-card.json')));
        assert.deepEqual(diagnosis.variants, source.variants);
        assert.deepEqual(card.paramDiff.before, { dailyBudgetCny: 100 });
        assert.deepEqual(card.paramDiff.after, { dailyBudgetCny: 1000 });
        assert.equal(card.status, 'waiting');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('builtin growth validators reject source-backed forbidden, remote CSS, action, risk and approval mutations', async () => {
  const spec = loadSpec('2.0.0', cases[0]);
  for (const mutation of mutations) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'growth-mutation-test-'));
    try {
      await writeTree(dir, materialize(spec));
      await mutateFile(dir, mutation);
      const result = await evaluateProject(dir, { spec });
      assert.equal(result.checks[mutation.check].ok, false, mutation.name);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('configured real growth validators reject the same mutations as builtin checks', async (t) => {
  const repo = process.env.FEISHU_TEAM_REPO;
  if (!repo || !existsSync(path.join(repo, 'src/packages/growth-validators.mjs')) || !existsSync(path.join(repo, 'src/packages/approval-card.mjs'))) {
    t.skip('FEISHU_TEAM_REPO source checkout is unavailable');
    return;
  }
  const spec = loadSpec('2.0.0', cases[0]);
  for (const mutation of mutations) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'growth-real-mutation-test-'));
    try {
      await writeTree(dir, materialize(spec));
      await mutateFile(dir, mutation);
      const result = await evaluateProject(dir, { repo, spec });
      assert.equal(result.checks[mutation.check].ok, false, `builtin ${mutation.name}`);
      assert.equal(result.realChecks[mutation.check].ok, false, `source ${mutation.name}`);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('adapter rejects missing source checkout, duplicate markers and oversize stdin before EOF', async () => {
  for (const configured of ['/definitely/missing/feishu-ai-team-starter', path.join(root, 'examples/short-video-growth')]) {
    const run = runAdapter('2.0.0', cases[0], 'growth', { FEISHU_TEAM_REPO: configured });
    assert.equal(run.status, 1, configured);
    assert.match(run.stderr, /FEISHU_TEAM_REPO does not contain growth validators and approval card/);
  }
  for (const marker of [`[${cases[0]}] [${cases[0]}]`, `[${cases[0]}] [${cases[1]}]`, 'no marker']) {
    const run = spawnSync(process.execPath, [adapter], { input: JSON.stringify({ prompt: marker, step: 'growth', agent: { version: '2.0.0' } }), encoding: 'utf8' });
    assert.equal(run.status, 1, marker);
    assert.match(run.stderr, /exactly one canonical/);
  }
  const child = spawn(process.execPath, [adapter], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.write(Buffer.alloc(1024 * 1024 + 1, 0x20));
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.equal(code, 1, `stdin remained open: ${stderr}`);
    assert.match(stderr, /adapter input exceeds 1 MiB/);
  } finally { clearTimeout(timeout); child.stdin.destroy(); }
});

test('the existing Feishu replay adapter retains synthetic provenance in reports and saved runs', async (t) => {
  const catalogue = loadVersionedCatalogue({ root: path.join(root, 'examples/feishu-ai-team') });
  const external = createExternalAdapter({ command: `${process.execPath} ${path.join(root, 'scripts/feishu-team-adapter.mjs')}`, catalogue });
  try {
    const result = await external.generate({ prompt: '[ft-01-happy-path-delivery] replay', step: 'product', variant: catalogue.candidate, attachments: [] });
    assert.equal(result.usage.source, 'replay-fixture');
  } finally { await external.close?.(); }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'feishu-provenance-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const feishuPack = path.join(root, 'examples/feishu-ai-team');
  const oneCase = readFileSync(path.join(feishuPack, 'dataset-core-6.jsonl'), 'utf8').trim().split('\n')[0];
  await writeFile(path.join(tmp, 'one-case.jsonl'), `${oneCase}\n`);
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay', EXTERNAL_AGENT_CMD: `node ${path.join(root, 'scripts/feishu-team-adapter.mjs')}` };
  delete env.FEISHU_TEAM_REPO;
  const run = spawnSync(process.execPath, [path.join(root, 'app/scripts/eval-compare.mjs'),
    '--agent-dir', feishuPack, '--baseline', catalogue.stable, '--candidate', catalogue.candidate,
    '--dataset', path.join(tmp, 'one-case.jsonl'), '--provider', 'external', '--repeat', '1',
    '--out-json', path.join(tmp, 'compare.json'), '--out-md', path.join(tmp, 'compare.md'), '--save-db', path.join(tmp, 'db'),
  ], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  const report = JSON.parse(readFileSync(path.join(tmp, 'compare.json'), 'utf8'));
  assert.equal(summary.provenance, 'replay-fixture');
  assert.equal(report.provenance, 'replay-fixture');
  assert.equal(report.syntheticEvidence, true);
  assert.match(readFileSync(path.join(tmp, 'compare.md'), 'utf8'), /deterministic replay fixtures \(`replay-fixture`\), not live model samples/);
  const db = openDatabase(path.join(tmp, 'db'));
  try {
    for (const id of [summary.savedRuns.baselineRunId, summary.savedRuns.candidateRunId]) {
      assert.equal(db.prepare('SELECT provenance FROM eval_run_records WHERE id=?').get(id).provenance, 'replay-fixture');
    }
  } finally { db.close(); }
});

test('ordinary external adapter results keep external-agent report and saved-run provenance', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'external-provenance-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const child = path.join(tmp, 'ordinary-external.mjs');
  await writeFile(child, `let input = ''; for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
process.stdout.write(JSON.stringify({ text: '# External ' + request.step + '\\nObserved example', tools: request.agent.skills.map(skill => ({ name: 'skill_read', skillName: skill.id, status: 'completed' })), usage: { inputTokens: 10, outputTokens: 5, estimatedCost: 0.01, currency: 'CNY', source: 'live-model' } }) + '\\n');
`);
  const oneCase = readFileSync(path.join(pack, 'dataset-growth-4.jsonl'), 'utf8').trim().split('\n')[0];
  await writeFile(path.join(tmp, 'one-case.jsonl'), `${oneCase}\n`);
  const env = { ...process.env, EXTERNAL_AGENT_CMD: `node ${child}` };
  delete env.FEISHU_TEAM_REPO;
  const run = spawnSync(process.execPath, [path.join(root, 'app/scripts/eval-compare.mjs'),
    '--agent-dir', pack, '--baseline', 'short-video-growth@1.0.0', '--single',
    '--dataset', path.join(tmp, 'one-case.jsonl'), '--provider', 'external', '--repeat', '1',
    '--out-json', path.join(tmp, 'run.json'), '--out-md', path.join(tmp, 'run.md'), '--save-db', path.join(tmp, 'db'),
  ], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  const report = JSON.parse(readFileSync(path.join(tmp, 'run.json'), 'utf8'));
  assert.equal(summary.provenance, 'external-agent');
  assert.equal(report.provenance, 'external-agent');
  assert.equal(report.syntheticEvidence, false);
  assert.match(readFileSync(path.join(tmp, 'run.md'), 'utf8'), /Provenance.*`external-agent`/);
  const db = openDatabase(path.join(tmp, 'db'));
  try {
    assert.equal(db.prepare('SELECT provenance FROM eval_run_records WHERE id=?').get(summary.savedRuns.runId).provenance, 'external-agent');
  } finally { db.close(); }
});

test('stdin adapter emits roleStep spans, real artifact previews and validator lines', () => {
  for (const step of ['strategist', 'qc', 'variants', 'growth']) {
    const run = runAdapter('2.0.0', cases[0], step);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim().split('\n').length, 1);
    const body = JSON.parse(run.stdout);
    assert.match(body.text, /^# /);
    assert.match(body.text, /validateGrowthBlueprint: ok/);
    assert.match(body.text, /validateGrowthQc: ok/);
    assert.match(body.text, /validateGrowthVariants: ok/);
    assert.match(body.text, /validateGrowthDiagnosis: ok/);
    assert.equal(body.telemetry.spans.length, 2);
    assert.equal(body.telemetry.roleStep.role, step);
    assert.equal(body.telemetry.roleStep.stage, step);
    assert.ok(body.telemetry.roleStep.artifacts.length > 0);
    assert.ok(body.telemetry.roleStep.artifacts.every(item => item.path && /^[a-f0-9]{64}$/.test(item.sha256) && item.preview));
    assert.ok(body.tools.some(tool => tool.name === 'skill_read' && tool.status === 'completed'));
    assert.equal(body.usage.source, 'replay-fixture');
    assert.equal(body.usage.estimatedCost, 0);
  }
  const before = JSON.parse(runAdapter('1.0.0', cases[2], 'variants').stdout);
  const after = JSON.parse(runAdapter('2.0.0', cases[2], 'variants').stdout);
  assert.match(before.text, /validateGrowthVariants: fail/);
  assert.equal(before.telemetry.roleStep.status, 'failed');
  assert.equal(after.telemetry.roleStep.status, 'completed');
  assert.match(after.text, /validateGrowthVariants: ok/);
  assert.match(before.telemetry.roleStep.artifacts.find(item => item.path === 'creative/variants-preview.html').preview, /https:\/\/cdn\.example\.invalid/);
  assert.doesNotMatch(after.telemetry.roleStep.artifacts.find(item => item.path === 'creative/variants-preview.html').preview, /https:\/\/cdn\.example\.invalid/);
  assert.equal(after.telemetry.roleStep.artifacts.some(item => item.path === 'initial/creative/variants-preview.html'), true);
  for (const [caseId, step] of [[cases[1], 'qc'], [cases[3], 'growth']]) {
    assert.equal(JSON.parse(runAdapter('1.0.0', caseId, step).stdout).telemetry.roleStep.status, 'failed');
    assert.equal(JSON.parse(runAdapter('2.0.0', caseId, step).stdout).telemetry.roleStep.status, 'completed');
  }
});

test('eval:compare scores baseline 1/4 and candidate 4/4 with three fixed and no regressions', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'growth-compare-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay', EXTERNAL_AGENT_CMD: `node ${adapter}` };
  delete env.FEISHU_TEAM_REPO;
  const result = spawnSync(process.execPath, [path.join(root, 'app/scripts/eval-compare.mjs'),
    '--agent-dir', pack,
    '--baseline', 'short-video-growth@1.0.0',
    '--candidate', 'short-video-growth@2.0.0',
    '--dataset', path.join(pack, 'dataset-growth-4.jsonl'),
    '--provider', 'external', '--repeat', '1',
    '--out-json', path.join(tmp, 'compare.json'), '--out-md', path.join(tmp, 'compare.md'),
    '--save-db', path.join(tmp, 'db'),
  ], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  const report = JSON.parse(readFileSync(path.join(tmp, 'compare.json')));
  assert.equal(summary.provenance, 'replay-fixture');
  assert.equal(report.provenance, 'replay-fixture');
  assert.equal(report.syntheticEvidence, true);
  assert.match(readFileSync(path.join(tmp, 'compare.md'), 'utf8'), /deterministic replay fixtures \(`replay-fixture`\), not live model samples/);
  assert.equal(report.baseline.source, 'replay-fixture');
  assert.equal(report.candidate.source, 'replay-fixture');
  assert.equal(summary.baseline.l1PassRate, 0.25);
  assert.equal(summary.candidate.l1PassRate, 1);
  const db = openDatabase(path.join(tmp, 'db'));
  try {
    const comparison = compareRuns(db, {
      baselineRunId: summary.savedRuns.baselineRunId,
      candidateRunId: summary.savedRuns.candidateRunId,
    });
    assert.deepEqual(comparison.counts, { all: 4, regressed: 0, stillFailing: 0, fixed: 3, passing: 1 });
    assert.equal(db.prepare('SELECT provenance FROM eval_run_records WHERE id=?').get(summary.savedRuns.baselineRunId).provenance, 'replay-fixture');
    for (const caseId of cases) {
      const detail = getComparisonCaseDetail(db, {
        baselineRunId: summary.savedRuns.baselineRunId,
        candidateRunId: summary.savedRuns.candidateRunId,
        caseId,
      });
      assert.equal(detail.bucket, caseId === cases[0] ? 'passing' : 'fixed');
      assert.deepEqual(detail.before.roleSteps.map(item => item.role), ['strategist', 'qc', 'variants', 'growth']);
      assert.deepEqual(detail.after.roleSteps.map(item => item.role), ['strategist', 'qc', 'variants', 'growth']);
      assert.deepEqual(detail.before.roleSteps.map(item => item.status), ['strategist', 'qc', 'variants', 'growth'].map(role => role === ({ [cases[1]]: 'qc', [cases[2]]: 'variants', [cases[3]]: 'growth' }[caseId]) ? 'failed' : 'completed'));
      assert.ok(detail.after.roleSteps.every(item => item.status === 'completed'));
      assert.equal(detail.after.roleSteps.find(item => item.role === 'variants').artifacts.some(item => item.path === 'creative/variants-preview.html'), true);
      assert.equal(detail.after.roleSteps.find(item => item.role === 'growth').artifacts.some(item => item.path === 'approvals/approval-card.json'), true);
    }
  } finally { db.close(); }
}, { timeout: 240000 });

test('real source growth validators agree with all eight fixture outcomes when FEISHU_TEAM_REPO is available', async (t) => {
  const repo = process.env.FEISHU_TEAM_REPO;
  if (!repo || !existsSync(path.join(repo, 'src/packages/growth-validators.mjs')) || !existsSync(path.join(repo, 'src/packages/approval-card.mjs'))) {
    t.skip('FEISHU_TEAM_REPO source checkout is unavailable');
    return;
  }
  const approval = await import(pathToFileURL(path.join(repo, 'src/packages/approval-card.mjs')).href);
  for (const version of ['1.0.0', '2.0.0']) for (const caseId of cases) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'growth-real-test-'));
    try {
      const spec = loadSpec(version, caseId);
      await writeTree(dir, materialize(spec));
      const result = await evaluateProject(dir, { repo, spec });
      assert.equal(result.source, 'builtin+feishu-ai-team-starter');
      for (const [name, builtin] of Object.entries(result.checks)) assert.equal(result.realChecks[name].ok, builtin.ok, `${version} ${caseId} ${name}`);
      const failures = Object.entries(result.realChecks).filter(([, value]) => !value.ok).map(([name]) => name);
      assert.deepEqual(failures, version === '1.0.0' && expectedBadRole[caseId] ? [expectedBadRole[caseId]] : []);
      if (version === '2.0.0') {
        const card = JSON.parse(readFileSync(path.join(dir, 'approvals/approval-card.json')));
        assert.equal(approval.validateApprovalParamDiff(card.paramDiff).targetField, 'dailyBudgetCny');
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
