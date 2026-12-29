import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { calibrateJudge } from '../app/eval/calibration.mjs';
import { createBinaryJudge } from '../app/eval/judge.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';

// Synthetic protocol responses only. No service, model, human labels or release samples.
const judge = { baseUrl: 'http://judge.invalid/v1', apiKey: 'synthetic-protocol-only',
  model: 'test-judge', modelRevision: 'test-judge-v1' };
const rubric = { id: 'test-answer', version: '1', instruction: 'Check for a complete answer.' };
const review = { source: 'human-review', reviewerId: 'synthetic-review', reviewedAt: '2026-01-01T00:00:00Z' };
const dataset = [{ id: 'test-one', source: 'human-reviewed', review, prompt: 'Synthetic question',
  revisions: ['First change', 'Second change'], mustRetainAcrossRevisions: ['answer'],
  l1Assertions: { expectedStatus: 'completed', mustInclude: ['answer'] } }];

export async function protocolCalibration() {
  let calls = 0;
  const fetchImpl = async (url, options) => {
    if (url !== judge.baseUrl + '/chat/completions') throw new Error('Unexpected judge request');
    const pair = JSON.parse(JSON.parse(options.body).messages[0].content);
    const score = text => ({ pass: text.includes('answer'), evidenceQuotes: [text] });
    calls++;
    return Response.json({ id: 'synthetic-vote-' + randomUUID(), model: judge.model, system_fingerprint: judge.modelRevision,
      choices: [{ message: { content: JSON.stringify({ A: score(pair.A), B: score(pair.B) }) } }],
      usage: { prompt_tokens: 3, completion_tokens: 1 } });
  };
  const binary = createBinaryJudge(judge, { fetchImpl });
  const records = [];
  for (let i = 0; i < 50; i++) {
    const input = 'Synthetic calibration ' + i, humanPass = i < 25;
    const candidateOutput = humanPass ? 'answer' : 'incomplete';
    const judgment = await binary.evaluatePair({ input, candidateOutput, baselineOutput: 'answer', rubric });
    records.push({ id: 'test-' + i, input, candidateOutput, humanPass, review, judgment });
  }
  const calibration = calibrateJudge(records, { ...judge, rubric });
  calls = 0;
  return { calibration, fetchImpl, count: () => calls };
}

export async function liveFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'eval-trace-bindings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stable = 'synthetic@1.0.0', candidate = 'synthetic@2.0.0';
  const save = (name, value) => writeFile(join(root, name), JSON.stringify(value));
  await save('catalogue.json', { schemaVersion: '2.0', agentId: 'synthetic', stable, candidate,
    variants: { [stable]: '1.json', [candidate]: '2.json' } });
  for (const version of [1, 2]) {
    await save(version + '.json', { schemaVersion: '2.0', agent: { id: 'synthetic', version: version + '.0.0' },
      role: 'role.md', skills: [{ id: 'test', path: version + '.md' }], tools: ['skill_read'],
      scenes: { quality: { maxOutputTokens: 100 } }, workflow: { steps: [{ id: 'draft', confirm: true }, { id: 'deliver' }] },
      execution: { sandbox: 'read-only', nativeShell: false, nativeFileWrite: false, approvalPolicy: 'never' } });
    await writeFile(join(root, version + '.md'), 'Synthetic skill ' + version);
  }
  await writeFile(join(root, 'role.md'), 'Synthetic role');
  const state = { catalogue: loadVersionedCatalogue({ root }), model: 'test-generator-v1', alter: null };
  async function replace(arm) {
    await writeFile(join(root, arm === 'baseline' ? '1.md' : '2.md'), 'Changed skill');
    state.catalogue = loadVersionedCatalogue({ root });
  }
  const protocol = await protocolCalibration();
  const sessions = new Map();
  const fetchImpl = async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const body = options.body && JSON.parse(options.body);
    if (pathname === '/v1/chat/completions') return protocol.fetchImpl(url, options);
    if (pathname === '/health') return Response.json({ mode: 'native', evidenceMode: 'live-model',
      availableVariants: [stable, candidate], capabilities: { isolatedTrials: true } });
    if (pathname === '/auth/login') return Response.json({ token: 'synthetic-' + randomUUID() });
    if (pathname === '/admin/eval-trials') return Response.json({ id: randomUUID(),
      username: 'eval_trial_' + randomUUID().replaceAll('-', ''), password: 'synthetic-only' });
    if (pathname === '/sessions') return Response.json({ id: randomUUID() });
    if (pathname === '/messages') {
      const variant = options.headers['x-eval-agent-variant'];
      sessions.set(body.threadId, { variant, taskId: body.clientMessageId, round: 0, turns: [] });
    }
    if (pathname === '/tasks/revise') sessions.get(body.threadId).round++;
    if (pathname === '/state') {
      const id = searchParams.get('threadId'), session = sessions.get(id);
      const { taskId, variant, round, turns } = session;
      const selectedModel = state.model;
      const turn = { taskId, elapsedMs: 5, tools: [], variant, agentHash: state.catalogue.hashFor(variant), selectedModel,
        usage: { inputTokens: 1, outputTokens: 2, estimatedCost: 0.01, currency: 'CNY', source: 'live-model',
          priced: true, pricingSource: 'configured-model-rates', variant, selectedModel } };
      state.alter?.(turn, round);
      turns.push(turn);
      return Response.json({ session: { id, turns }, queue: { jobs: [{ id: taskId, reviseCount: round,
        status: round < 2 ? 'waiting' : 'completed', text: 'Synthetic answer', artifacts: [] }] } });
    }
    return Response.json({ accepted: true });
  };
  const app = { baseUrl: 'http://app.invalid', adminPassword: 'synthetic-only' };
  const config = { app, judge, baselineVariant: stable, candidateVariant: candidate,
    rubricPath: join(root, 'rubric.json'), calibrationPath: join(root, 'calibration.json'),
    baselinePath: join(root, 'baseline.json'), datasetPath: join(root, 'dataset.json'),
    judgePricing: { currency: 'CNY', inputPerMillion: 1, cachedInputPerMillion: 1, outputPerMillion: 1 } };
  const report = await runEvaluation({ ...app, dataset, mode: 'live', variant: stable, fetchImpl });
  await save('baseline.json', { variant: stable, datasetSha256: report.datasetSha256, report });
  await save('rubric.json', rubric);
  await save('calibration.json', protocol.calibration);
  await save('dataset.json', dataset);
  return { root, config, fetchImpl, state, replace, judgeCalls: protocol.count };
}
