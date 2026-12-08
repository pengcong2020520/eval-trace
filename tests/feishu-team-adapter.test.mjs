import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { openDatabase } from '../app/data/sqlite-store.mjs';
import { compareRuns, getComparisonCaseDetail } from '../app/server/comparisons.mjs';
import { evaluateProject, loadSpec, materialize, writeTree } from '../scripts/feishu-team-adapter.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const pack = path.join(root, 'examples/feishu-ai-team');
const adapter = path.join(root, 'scripts/feishu-team-adapter.mjs');
const sibling = '/Users/cleverless/codex-harness-wt/talks/feishu-ai-team-starter';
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

test('real contract checker agrees when the sibling repository is present', async (t) => {
  if (!existsSync(path.join(sibling, 'src/flow/validate.mjs'))) {
    t.skip('feishu-ai-team-starter is not checked out');
    return;
  }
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
