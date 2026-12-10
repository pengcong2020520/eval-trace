import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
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

function runAdapter(version, caseId, step, overrides = {}) {
  const env = { ...process.env, FEISHU_TEAM_EVAL_MODE: 'replay', ...overrides };
  delete env.FEISHU_TEAM_REPO;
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
  assert.throws(() => caseIdFromPrompt('missing case'), /missing/);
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
      }
      if (caseId === cases[2] && version === '2.0.0') {
        const html = readFileSync(path.join(dir, 'creative/variants-preview.html'), 'utf8');
        const creative = JSON.parse(readFileSync(path.join(dir, 'creative/variants.json')));
        assert.match(html, /aspect-ratio:9\/16/);
        assert.match(html, /safe-area/);
        assert.doesNotMatch(html, /<script[^>]+src=|https?:\/\//);
        assert.equal(new Set(creative.variants.map(item => JSON.stringify(item.dedupSeed))).size, 3);
        assert.ok(creative.variants.every(item => !/绝对免费|降三高/.test(JSON.stringify(item))));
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
  assert.match(after.text, /validateGrowthVariants: ok/);
  assert.match(before.telemetry.roleStep.artifacts.find(item => item.path === 'creative/variants-preview.html').preview, /https:\/\/cdn\.example\.invalid/);
  assert.doesNotMatch(after.telemetry.roleStep.artifacts.find(item => item.path === 'creative/variants-preview.html').preview, /https:\/\/cdn\.example\.invalid/);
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
  assert.equal(summary.baseline.l1PassRate, 0.25);
  assert.equal(summary.candidate.l1PassRate, 1);
  const db = openDatabase(path.join(tmp, 'db'));
  try {
    const comparison = compareRuns(db, {
      baselineRunId: summary.savedRuns.baselineRunId,
      candidateRunId: summary.savedRuns.candidateRunId,
    });
    assert.deepEqual(comparison.counts, { all: 4, regressed: 0, stillFailing: 0, fixed: 3, passing: 1 });
    for (const caseId of cases) {
      const detail = getComparisonCaseDetail(db, {
        baselineRunId: summary.savedRuns.baselineRunId,
        candidateRunId: summary.savedRuns.candidateRunId,
        caseId,
      });
      assert.equal(detail.bucket, caseId === cases[0] ? 'passing' : 'fixed');
      assert.deepEqual(detail.before.roleSteps.map(item => item.role), ['strategist', 'qc', 'variants', 'growth']);
      assert.deepEqual(detail.after.roleSteps.map(item => item.role), ['strategist', 'qc', 'variants', 'growth']);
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
