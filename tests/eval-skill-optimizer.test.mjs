import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { assertDisjointSplits, createHttpSkillProposer, optimizeSkill, scoreSkillCandidate } from '../app/eval/skill-optimizer.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const scenario = (id, prompt = id) => ({ id, prompt, l1Assertions: {
  expectedStatus: 'completed', mustReadSkill: 'core', mustInclude: ['PASS'],
  checks: [{ id: 'heading', type: 'markdownStructure', requireH1Start: true }],
} });

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eval-trace-opt-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'baseline');
  await mkdir(path.join(agentDir, 'skills', 'core'), { recursive: true });
  await writeFile(path.join(agentDir, 'role.md'), 'Use the core skill.\n');
  await writeFile(path.join(agentDir, 'skills', 'core', 'SKILL.md'), '# Core\nBASE\n');
  await writeFile(path.join(agentDir, 'agent.json'), JSON.stringify({ schemaVersion: '2.0',
    agent: { id: 'optimizable', name: 'Optimizable agent', version: '1.0.0' }, role: 'role.md',
    skills: [{ id: 'core', path: 'skills/core/SKILL.md', required: true }],
    execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
    tools: ['skill_read'], workflow: { id: 'deliver', steps: [{ id: 'deliver', confirm: false,
      writes: ['outputs'], checks: ['file-exists', 'format'] }] },
    scenes: { quality: { maxOutputTokens: 1024 } },
  }, null, 2));
  return { root, agentDir };
}

function mockTrials(decide) {
  return async ({ packDir, cases }) => {
    const skillText = loadVersionedCatalogue({ root: packDir }).variants['optimizable@1.0.0'].skills[0].text;
    return { source: 'deterministic-test-fixture', rows: cases.map((item) => {
      const output = decide(skillText, item) ? '# Result\nPASS\n' : '# Result\nneeds work\n';
      return { id: item.id, evidence: { job: { status: 'completed' },
        artifacts: [{ path: 'outputs/result.md', content: output, sha256: sha(output) }],
        allTools: [{ name: 'skill_read', skillName: 'core', status: 'completed' }], replyText: '' } };
    }) };
  };
}

test('disjointness rejects repeated IDs and whitespace-normalized prompt or attachment inputs', () => {
  const train = [scenario('train', 'Draft  a  note')];
  const val = [scenario('val', 'Evaluate another note')];
  const holdout = [scenario('holdout', 'Evaluate final note')];
  assert.equal(typeof assertDisjointSplits(train, val, holdout).holdout, 'string');
  assert.throws(() => assertDisjointSplits(train, [scenario('train', 'Different input')], holdout),
    { code: 'DATA_LEAKAGE_DETECTED' });
  assert.throws(() => assertDisjointSplits(train, val, [scenario('other', 'Draft a\n note')]),
    { code: 'DATA_LEAKAGE_DETECTED' });
  const attachment = (id, prompt, content) => ({ ...scenario(id, prompt), attachments: [
    { path: 'inputs/uploads/a.md', content, sha256: sha(content) },
  ] });
  assert.throws(() => assertDisjointSplits([attachment('one', 'Read source', 'A   B')], val,
    [attachment('two', 'Read  source', 'A\nB')]), { code: 'DATA_LEAKAGE_DETECTED' });
  assert.throws(() => assertDisjointSplits([], val, holdout), { code: 'EVAL_DATASET_EMPTY' });
});

test('holdout rejects a val-perfect overfit and never enters proposal context', async (t) => {
  const { root, agentDir } = await fixture(t);
  const train = [scenario('train-a')], val = [scenario('val-a')], holdout = [scenario('holdout-a')];
  const seen = [];
  const reportPath = path.join(root, 'receipt.json');
  const outDir = path.join(root, 'exports');
  await assert.rejects(optimizeSkill({ agentDir, skillId: 'core', train, val, holdout,
    maxRounds: 1, candidatesPerRound: 1, reportPath, outDir,
    trialRunner: mockTrials((skill, item) => skill.includes('VAL_ONLY') ? item.id === 'val-a' : item.id !== 'val-a'),
    proposeCandidates: async (context) => { seen.push(JSON.stringify(context)); return ['# Core\nVAL_ONLY\n']; },
  }), (error) => {
    assert.equal(error.code, 'HOLDOUT_GATE_REJECTED');
    assert.equal(error.receipt.scores.winner.val, 1);
    assert.equal(error.receipt.scores.winner.holdout, 0);
    assert.equal(error.receipt.scores.baseline.holdout, 1);
    return true;
  });
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0], /holdout-a/);
  assert.equal((await readFile(reportPath, 'utf8')).includes('HOLDOUT_GATE_REJECTED'), true);
  await assert.rejects(readFile(path.join(outDir, 'optimizable@1.0.1', 'agent.json')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(agentDir, 'skills', 'core', 'SKILL.md'), 'utf8'), '# Core\nBASE\n');
});

test('val improvement passing holdout exports a loadable version, receipt and unified patch', async (t) => {
  const { root, agentDir } = await fixture(t);
  const train = [scenario('train-a')], val = [scenario('val-a')], holdout = [scenario('holdout-a')];
  const outDir = path.join(root, 'exports'), reportPath = path.join(root, 'reports', 'opt.json');
  const candidate = '# Core\nBASE\nAlways produce PASS.\n';
  const result = await optimizeSkill({ agentDir, skillId: 'core', train, val, holdout,
    maxRounds: 1, outDir, reportPath,
    trialRunner: mockTrials((skill, item) => item.id === 'train-a' || skill.includes('Always produce PASS.')),
    proposeCandidates: async ({ failures, demos, count }) => {
      assert.equal(count, 2);
      assert.equal(failures.length, 0);
      assert.equal(demos.length, 1);
      return [candidate, '# Core\nBASE\nStill weak.\n'];
    },
  });
  assert.equal(result.receipt.scores.baseline.val, 0);
  assert.equal(result.receipt.scores.winner.val, 1);
  assert.equal(result.receipt.scores.winner.holdout, 1);
  assert.equal(result.receipt.gate.passed, true);
  const exported = result.receipt.exportedPackDir;
  assert.equal(exported, path.join(outDir, 'optimizable@1.0.1'));
  const loaded = loadVersionedCatalogue({ root: exported });
  assert.equal(loaded.stable, 'optimizable@1.0.1');
  assert.equal(loaded.variants[loaded.stable].skills[0].text, candidate);
  assert.equal(await readFile(path.join(agentDir, 'skills', 'core', 'SKILL.md'), 'utf8'), '# Core\nBASE\n');
  const receipt = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(receipt.splitCounts.holdout, 1);
  assert.equal(receipt.history.length, 2);
  const patch = await readFile(path.join(root, 'reports', 'SKILL.md.patch'), 'utf8');
  assert.match(patch, /^--- a\/skills\/core\/SKILL\.md\n\+\+\+ b\/skills\/core\/SKILL\.md\n@@ /);
  assert.match(patch, /\+Always produce PASS\./);
  const patchRoot = path.join(root, 'patch-check');
  await mkdir(patchRoot);
  await mkdir(path.join(patchRoot, 'skills', 'core'), { recursive: true });
  await writeFile(path.join(patchRoot, 'skills', 'core', 'SKILL.md'), '# Core\nBASE\n');
  const check = spawnSync('git', ['apply', '--check', path.join(root, 'reports', 'SKILL.md.patch')],
    { cwd: patchRoot, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('L1 failure is a hard zero even if a judge would pass', async (t) => {
  const { agentDir } = await fixture(t);
  let calls = 0;
  const result = await scoreSkillCandidate({ agentDir, skillId: 'core', skillText: '# Core\nBASE\n',
    cases: [scenario('case-a')], trialRunner: mockTrials(() => false),
    judge: { evaluatePair: async () => { calls++; return { pass: true }; } },
    rubric: { id: 'rubric' }, calibration: { id: 'calibration' } });
  assert.equal(result.score, 0);
  assert.equal(calls, 0);
});

test('calibrated judge contributes a one only for explicit pass true', async (t) => {
  const { agentDir } = await fixture(t);
  const observed = [];
  const common = { agentDir, skillId: 'core', skillText: '# Core\nBASE\n',
    cases: [scenario('case-a')], trialRunner: mockTrials(() => true),
    rubric: { id: 'rubric' }, calibration: { artifactSha256: 'calibration-hash' } };
  const judge = { evaluatePair: async (input) => { observed.push(input); return { pass: 1 }; } };
  assert.equal((await scoreSkillCandidate({ ...common, judge })).score, 0);
  judge.evaluatePair = async (input) => { observed.push(input); return { pass: true }; };
  assert.equal((await scoreSkillCandidate({ ...common, judge })).score, 1);
  assert.equal(observed.length, 2);
  assert.equal(observed[0].admission, 'release');
});

test('optimizer runs real isolated external-provider trials against each disposable pack', async (t) => {
  const { agentDir } = await fixture(t);
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const skill = payload.agent.skills.find((item) => item.id === 'core').text;
    const passes = payload.prompt === 'train-a' || skill.includes('Always produce PASS.');
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ text: passes ? '# Result\nPASS\n' : '# Result\nneeds work\n',
      tools: [{ name: 'skill_read', skillName: 'core', status: 'completed' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previous = process.env.EXTERNAL_AGENT_URL;
  process.env.EXTERNAL_AGENT_URL = `http://127.0.0.1:${server.address().port}/agent`;
  t.after(async () => {
    if (previous === undefined) delete process.env.EXTERNAL_AGENT_URL;
    else process.env.EXTERNAL_AGENT_URL = previous;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const result = await optimizeSkill({ agentDir, skillId: 'core',
    train: [scenario('train-a')], val: [scenario('val-a')], holdout: [scenario('holdout-a')],
    providerName: 'external', maxRounds: 1, candidatesPerRound: 1,
    proposeCandidates: async () => ['# Core\nBASE\nAlways produce PASS.\n'] });
  assert.deepEqual(result.receipt.scores.baseline, { train: 1, val: 0, holdout: 0 });
  assert.deepEqual(result.receipt.scores.winner, { train: 1, val: 1, holdout: 1 });
  assert.equal(result.receipt.source, 'external-agent');
});

test('CLI exits nonzero for missing arguments, empty splits and leaked cases before gateway setup', async (t) => {
  const { root, agentDir } = await fixture(t);
  const script = 'app/scripts/eval-optimize.mjs';
  const run = (extra) => spawnSync(process.execPath, [script, '--agent-dir', agentDir, '--skill-id', 'core', ...extra],
    { encoding: 'utf8', env: { ...process.env, AGENT_GATEWAY_URL: '', AGENT_GATEWAY_KEY: '', CODEX_MODEL: '' } });
  const missing = run([]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /OPTIMIZER_ARGS_REQUIRED/);
  const trainFile = path.join(root, 'train.json'), valFile = path.join(root, 'val.json');
  const holdoutFile = path.join(root, 'holdout.json');
  await writeFile(trainFile, JSON.stringify([scenario('train-a')]));
  await writeFile(valFile, JSON.stringify([]));
  await writeFile(holdoutFile, JSON.stringify([scenario('holdout-a')]));
  const args = ['--train', trainFile, '--val', valFile, '--holdout', holdoutFile];
  const empty = run(args);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /EVAL_DATASET_EMPTY/);
  await writeFile(valFile, JSON.stringify([scenario('val-a', 'train-a')]));
  const leaked = run(args);
  assert.equal(leaked.status, 1);
  assert.match(leaked.stderr, /DATA_LEAKAGE_DETECTED/);
});

test('tie-breaking prefers shorter SKILL.md and skips redundant train re-scoring on non-improving rounds', async (t) => {
  const { agentDir } = await fixture(t);
  const train = [scenario('train-a')], val = [scenario('val-a')], holdout = [scenario('holdout-a')];
  let trainCalls = 0;
  const trialRunner = async ({ packDir, cases }) => {
    if (cases[0].id === 'train-a') trainCalls++;
    const skillText = loadVersionedCatalogue({ root: packDir }).variants['optimizable@1.0.0'].skills[0].text;
    return { source: 'deterministic-test-fixture', rows: cases.map((item) => {
      const output = skillText.includes('SHORT') || skillText.includes('LONGER') ? '# Result\nPASS\n' : '# Result\nneeds work\n';
      return { id: item.id, evidence: { job: { status: 'completed' },
        artifacts: [{ path: 'outputs/result.md', content: output, sha256: sha(output) }],
        allTools: [{ name: 'skill_read', skillName: 'core', status: 'completed' }], replyText: '' } };
    }) };
  };
  const result = await optimizeSkill({ agentDir, skillId: 'core', train, val, holdout,
    maxRounds: 2, candidatesPerRound: 2, trialRunner,
    proposeCandidates: async ({ round }) => round === 1
      ? ['# Core\nLONGER_CANDIDATE_TEXT\n', '# Core\nSHORT\n']
      : ['# Core\nSTILL_LONGER_TEXT_1\n', '# Core\nSTILL_LONGER_TEXT_2\n'],
  });
  assert.equal(result.skillText, '# Core\nSHORT\n');
  // Round 0 baseline train + Round 1 improvement train; Round 2 did not improve so train is not re-run.
  assert.equal(trainCalls, 2);
});

test('HTTP skill proposer parses candidates and rejects invalid, duplicate or credential-leaking payloads', async () => {
  const okFetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ candidates: [{ skillText: '# A\n' }, { skillText: '# B\n' }] }) } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const proposer = createHttpSkillProposer({ optimizerUrl: 'https://example.invalid/v1',
    optimizerApiKey: 'test-key-secret', optimizerModel: 'test-model', fetchImpl: okFetch });
  const list = await proposer({ currentSkill: '# Base\n', failures: [], demos: [], round: 1, count: 2 });
  assert.deepEqual(list, ['# A\n', '# B\n']);

  await assert.rejects(proposer({ currentSkill: 'leak test-key-secret', failures: [], demos: [], round: 1, count: 2 }),
    { code: 'OPTIMIZER_INPUT_CONTAINS_CREDENTIAL' });

  const dupProposer = createHttpSkillProposer({ optimizerUrl: 'https://example.invalid/v1',
    optimizerApiKey: 'test-key-secret', optimizerModel: 'test-model',
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ candidates: [{ skillText: '# Same\n' }, { skillText: '# Same\n' }] }) } }],
    }), { status: 200 }) });
  await assert.rejects(dupProposer({ currentSkill: '# Base\n', failures: [], demos: [], round: 1, count: 2 }),
    { code: 'OPTIMIZER_PROPOSER_RESPONSE_INVALID' });

  const errProposer = createHttpSkillProposer({ optimizerUrl: 'https://example.invalid/v1',
    optimizerApiKey: 'test-key-secret', optimizerModel: 'test-model',
    fetchImpl: async () => new Response('nope', { status: 502 }) });
  await assert.rejects(errProposer({ currentSkill: '# Base\n', failures: [], demos: [], round: 1, count: 1 }),
    { code: 'OPTIMIZER_PROPOSER_HTTP_FAILED' });
});

test('L2 judge handles candidates that rescue empty baseline outputs without failing', async (t) => {
  const { agentDir } = await fixture(t);
  const judgeCalls = [];
  const result = await scoreSkillCandidate({ agentDir, skillId: 'core', skillText: '# Core\nFIXED\n',
    cases: [scenario('case-a')], trialRunner: mockTrials(() => true),
    baselineOutputs: new Map([['case-a', '']]),
    judge: { evaluatePair: async (input) => { judgeCalls.push(input); return { pass: true }; } },
    rubric: { id: 'rubric' }, calibration: { artifactSha256: 'calibration-hash' } });
  assert.equal(result.score, 1);
  assert.equal(judgeCalls.length, 1);
  assert.equal(judgeCalls[0].baselineOutput, '# Result\nPASS\n');
});

test('multi-variant catalogue optimizes stable variant and exports standalone pack', async (t) => {
  const { root, agentDir } = await fixture(t);
  const catalogueRoot = path.join(root, 'catalogue');
  const v1 = path.join(catalogueRoot, 'optimizable@1.0.0');
  const v2 = path.join(catalogueRoot, 'optimizable@2.0.0');
  await mkdir(path.join(v1, 'skills', 'core'), { recursive: true });
  await mkdir(path.join(v2, 'skills', 'core'), { recursive: true });
  const role = await readFile(path.join(agentDir, 'role.md'), 'utf8');
  const manifestV1 = JSON.parse(await readFile(path.join(agentDir, 'agent.json'), 'utf8'));
  const manifestV2 = structuredClone(manifestV1);
  manifestV2.agent.version = '2.0.0';
  await writeFile(path.join(v1, 'role.md'), role);
  await writeFile(path.join(v1, 'skills', 'core', 'SKILL.md'), '# Core\nBASE\n');
  await writeFile(path.join(v1, 'agent.json'), JSON.stringify(manifestV1, null, 2));
  await writeFile(path.join(v2, 'role.md'), role);
  await writeFile(path.join(v2, 'skills', 'core', 'SKILL.md'), '# Core\nV2\n');
  await writeFile(path.join(v2, 'agent.json'), JSON.stringify(manifestV2, null, 2));
  await writeFile(path.join(catalogueRoot, 'catalogue.json'), JSON.stringify({
    schemaVersion: '2.0', agentId: 'optimizable', stable: 'optimizable@1.0.0', candidate: 'optimizable@2.0.0',
    variants: { 'optimizable@1.0.0': 'optimizable@1.0.0/agent.json', 'optimizable@2.0.0': 'optimizable@2.0.0/agent.json' },
  }, null, 2));
  const outDir = path.join(root, 'cat-exports');
  const result = await optimizeSkill({ agentDir: catalogueRoot, skillId: 'core',
    train: [scenario('train-a')], val: [scenario('val-a')], holdout: [scenario('holdout-a')],
    maxRounds: 1, candidatesPerRound: 1, outDir,
    trialRunner: mockTrials((skill) => skill.includes('V2')),
    proposeCandidates: async () => ['# Core\nV2\n'],
  });
  const loaded = loadVersionedCatalogue({ root: result.receipt.exportedPackDir });
  assert.equal(loaded.stable, 'optimizable@1.0.1');
  assert.equal(loaded.variants[loaded.stable].skills[0].text, '# Core\nV2\n');
});

test('CLI exits nonzero on holdout rejection and zero on holdout admission', async (t) => {
  const { root, agentDir } = await fixture(t);
  let proposeText = '# Core\nVAL_ONLY\n';
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/chat/completions') {
      response.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ candidates: [{ skillText: proposeText }] }) } }],
      }));
      return;
    }
    const skill = payload.agent.skills.find((item) => item.id === 'core').text;
    const passes = skill.includes('GOOD') || (skill.includes('VAL_ONLY') && payload.prompt === 'val-a');
    response.end(JSON.stringify({ text: passes ? '# Result\nPASS\n' : '# Result\nneeds work\n',
      tools: [{ name: 'skill_read', skillName: 'core', status: 'completed' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const trainFile = path.join(root, 'train.json'), valFile = path.join(root, 'val.json');
  const holdoutFile = path.join(root, 'holdout.json');
  await writeFile(trainFile, JSON.stringify([scenario('train-a')]));
  await writeFile(valFile, JSON.stringify([scenario('val-a')]));
  await writeFile(holdoutFile, JSON.stringify([scenario('holdout-a')]));
  const env = { ...process.env, AGENT_GATEWAY_URL: `${base}/v1`, AGENT_GATEWAY_KEY: 'local-test-key',
    CODEX_MODEL: 'local-test-model', EXTERNAL_AGENT_URL: `${base}/agent` };
  const commonArgs = ['app/scripts/eval-optimize.mjs', '--agent-dir', agentDir, '--skill-id', 'core',
    '--train', trainFile, '--val', valFile, '--holdout', holdoutFile, '--provider', 'external',
    '--max-rounds', '1', '--candidates', '1', '--min-holdout', '0.90'];

  const runCliAsync = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (status) => resolve({ status, stdout, stderr }));
  });

  const rejected = await runCliAsync([...commonArgs, '--report', path.join(root, 'reject.json'),
    '--out-dir', path.join(root, 'reject-out')]);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /HOLDOUT_GATE_REJECTED/);

  proposeText = '# Core\nGOOD\n';
  const admitted = await runCliAsync([...commonArgs, '--report', path.join(root, 'admit.json'),
    '--out-dir', path.join(root, 'admit-out')]);
  assert.equal(admitted.status, 0, admitted.stderr);
  const summary = JSON.parse(admitted.stdout);
  assert.equal(summary.gate.passed, true);
  assert.equal(summary.exportedPackDir, path.join(root, 'admit-out', 'optimizable@1.0.1'));
});
