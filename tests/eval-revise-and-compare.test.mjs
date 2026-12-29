import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../app/server/application.mjs';
import { executeTrial } from '../app/eval/runner.mjs';
import { createReviseSimulator } from '../app/eval/revise-simulator.mjs';
import { calibrateFromFiles, evaluateRepeatedPair } from '../app/scripts/eval-calibrate.mjs';
import { compareVariants } from '../app/scripts/eval-compare.mjs';
import { validateCalibrationArtifact } from '../app/eval/calibration.mjs';
import { roganGladen } from '../app/eval/metrics.mjs';
import { buildReplayRequest } from '../app/runtime/replay-request.mjs';
import { computeRequestFingerprint } from '../app/scripts/replay-tap.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');

const specWorkflow = {
  id: 'spec-flow',
  steps: [
    { id: 'outline', confirm: true, writes: ['drafts'], checks: ['file-exists', 'format'] },
    { id: 'final', confirm: false, writes: ['outputs'], checks: ['file-exists', 'format'] },
  ],
};

function makeMultiTurnProvider({ dropSectionAOnRevise = false } = {}) {
  const calls = [];
  return {
    calls,
    workflow: specWorkflow,
    requiredSkills: ['spec-writer'],
    async generate({ prompt, step, revision = '', reviseCount = 0 }) {
      calls.push({ prompt, step, revision, reviseCount });
      let text;
      if (step === 'outline' && reviseCount === 0) {
        text = '# Technical Spec\n\n## Section A\nQuota limit: 500 items per batch.\n';
      } else if (dropSectionAOnRevise) {
        text = `# Technical Spec\n\n## Revision Update\nApplied revision: ${revision}\nConstraint B: SHA-256 dedup enabled.\nConstraint C: 90-day audit retention.\n`;
      } else {
        const parts = [
          '# Technical Spec',
          '',
          '## Section A',
          'Quota limit: 500 items per batch.',
          '',
          '## Constraint B',
          'SHA-256 dedup enabled.',
        ];
        if (reviseCount >= 2 || step === 'final') {
          parts.push('', '## Constraint C', '90-day audit retention.');
        }
        if (revision) {
          parts.push('', `Latest revision note: ${revision}`);
        }
        text = parts.join('\n') + '\n';
      }
      return {
        text,
        tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
        usage: {
          inputTokens: 120,
          outputTokens: 80,
          estimatedCost: 0.002,
          currency: 'CNY',
          source: 'handwritten-protocol-fixture',
        },
      };
    },
    async close() {},
  };
}

test('scripted multi-turn /revise simulator catches F4 cross-turn state loss and passes when state is preserved', async (t) => {
  const scenario = {
    id: 'f4-scripted-case',
    prompt: 'Draft a technical spec with Section A quota 500.',
    revisions: [
      'Add Constraint B: SHA-256 dedup enabled.',
      'Add Constraint C: 90-day audit retention.',
    ],
    mustRetainAcrossRevisions: ['Quota limit: 500', 'SHA-256 dedup'],
    l1Assertions: {
      expectedStatus: 'completed',
      mustReadSkill: 'spec-writer',
      minOutputFiles: 1,
      mustInclude: ['Constraint C', '90-day audit'],
    },
  };

  const buggyDir = await mkdtemp(path.join(os.tmpdir(), 'eval-revise-buggy-'));
  const buggyProvider = makeMultiTurnProvider({ dropSectionAOnRevise: true });
  const buggyApp = createApplication({ dataDir: buggyDir, provider: buggyProvider, evaluationJobs: null });
  await buggyApp.listen(0);
  t.after(async () => {
    await buggyApp.close();
    await rm(buggyDir, { recursive: true, force: true });
  });

  const buggyOutcome = await executeTrial({
    baseUrl: buggyApp.baseUrl,
    scenario,
    username: 'alice',
    password: 'local-demo',
    mode: 'fixture',
  });

  assert.equal(buggyOutcome.status, 'completed');
  assert.equal(buggyOutcome.reviseRounds, 2);
  assert.deepEqual(buggyOutcome.revisionHistory, scenario.revisions);
  assert.equal(buggyOutcome.stateRetentionPassed, false);
  assert.deepEqual(buggyOutcome.droppedAcrossRevisions, ['Quota limit: 500']);
  assert.equal(buggyOutcome.pass, false);
  assert.equal(buggyOutcome.failureCode, 'F4_CROSS_TURN_STATE_LOSS');
  assert.ok(buggyOutcome.failures.some((msg) => msg.includes('F4_CROSS_TURN_STATE_LOSS')));

  const soundDir = await mkdtemp(path.join(os.tmpdir(), 'eval-revise-sound-'));
  const soundProvider = makeMultiTurnProvider({ dropSectionAOnRevise: false });
  const soundApp = createApplication({ dataDir: soundDir, provider: soundProvider, evaluationJobs: null });
  await soundApp.listen(0);
  t.after(async () => {
    await soundApp.close();
    await rm(soundDir, { recursive: true, force: true });
  });

  const soundOutcome = await executeTrial({
    baseUrl: soundApp.baseUrl,
    scenario,
    username: 'alice',
    password: 'local-demo',
    mode: 'fixture',
  });

  assert.equal(soundOutcome.status, 'completed');
  assert.equal(soundOutcome.reviseRounds, 2);
  assert.deepEqual(soundOutcome.revisionHistory, scenario.revisions);
  assert.equal(soundOutcome.stateRetentionPassed, true);
  assert.deepEqual(soundOutcome.droppedAcrossRevisions, []);
  assert.equal(soundOutcome.pass, true);
  assert.equal(soundOutcome.failureCode, null);
});

test('llm mode /revise simulator dynamically inspects drafts via judgeFn and OpenAI-compatible HTTP endpoint', async (t) => {
  const observedDrafts = [];
  const simulator = createReviseSimulator({
    mode: 'llm',
    maxReviseRounds: 3,
    judgeFn: async ({ draftText, round }) => {
      observedDrafts.push({ round, draftText });
      if (!draftText.includes('SHA-256 dedup')) {
        return { satisfied: false, revisionText: 'Add Constraint B: SHA-256 dedup enabled.' };
      }
      if (!draftText.includes('90-day audit')) {
        return { satisfied: false, revisionText: 'Add Constraint C: 90-day audit retention.' };
      }
      return { satisfied: true };
    },
  });

  const scenario = {
    id: 'f4-llm-case',
    prompt: 'Draft a technical spec with Section A quota 500.',
    mustRetainAcrossRevisions: ['Quota limit: 500', 'SHA-256 dedup'],
    l1Assertions: {
      expectedStatus: 'completed',
      mustReadSkill: 'spec-writer',
      minOutputFiles: 1,
      mustInclude: ['Quota limit: 500', 'SHA-256 dedup', '90-day audit'],
    },
  };

  const soundDir = await mkdtemp(path.join(os.tmpdir(), 'eval-revise-llm-sound-'));
  const soundApp = createApplication({
    dataDir: soundDir,
    provider: makeMultiTurnProvider({ dropSectionAOnRevise: false }),
    evaluationJobs: null,
  });
  await soundApp.listen(0);
  t.after(async () => {
    await soundApp.close();
    await rm(soundDir, { recursive: true, force: true });
  });

  const soundOutcome = await executeTrial({
    baseUrl: soundApp.baseUrl,
    scenario,
    username: 'alice',
    password: 'local-demo',
    mode: 'fixture',
    reviseSimulator: simulator,
  });

  assert.equal(soundOutcome.pass, true);
  assert.equal(soundOutcome.reviseRounds, 2);
  assert.equal(soundOutcome.stateRetentionPassed, true);
  assert.equal(observedDrafts.length, 3);
  assert.ok(observedDrafts[0].draftText.includes('Quota limit: 500'));
  assert.ok(observedDrafts[1].draftText.includes('SHA-256 dedup'));
  assert.ok(observedDrafts[2].draftText.includes('90-day audit'));

  // Buggy provider drops Section A during LLM-guided revision -> F4 caught!
  const buggyDir = await mkdtemp(path.join(os.tmpdir(), 'eval-revise-llm-buggy-'));
  const buggyApp = createApplication({
    dataDir: buggyDir,
    provider: makeMultiTurnProvider({ dropSectionAOnRevise: true }),
    evaluationJobs: null,
  });
  await buggyApp.listen(0);
  t.after(async () => {
    await buggyApp.close();
    await rm(buggyDir, { recursive: true, force: true });
  });

  const buggyOutcome = await executeTrial({
    baseUrl: buggyApp.baseUrl,
    scenario,
    username: 'alice',
    password: 'local-demo',
    mode: 'fixture',
    reviseSimulator: createReviseSimulator({
      mode: 'llm',
      maxReviseRounds: 2,
      judgeFn: async ({ draftText }) =>
        draftText.includes('SHA-256 dedup')
          ? { satisfied: true }
          : { satisfied: false, revisionText: 'Add Constraint B: SHA-256 dedup enabled.' },
    }),
  });

  assert.equal(buggyOutcome.pass, false);
  assert.equal(buggyOutcome.reviseRounds, 1);
  assert.equal(buggyOutcome.stateRetentionPassed, false);
  assert.deepEqual(buggyOutcome.droppedAcrossRevisions, ['Quota limit: 500']);

  // Verify OpenAI-compatible HTTP endpoint integration via env aliases (JUDGE_BASE_URL / JUDGE_API_KEY / JUDGE_MODEL)
  let httpCalls = 0;
  const httpSim = createReviseSimulator({
    mode: 'llm',
    maxReviseRounds: 2,
    env: {
      JUDGE_BASE_URL: 'https://judge.example.invalid/v1',
      JUDGE_API_KEY: 'test-key-not-secret',
      JUDGE_MODEL: 'judge-fixture-v1',
    },
    fetchImpl: async (url, init) => {
      httpCalls++;
      assert.equal(url, 'https://judge.example.invalid/v1/chat/completions');
      assert.equal(init.headers.authorization, 'Bearer test-key-not-secret');
      const reply = httpCalls === 1 ? { satisfied: false, revisionText: 'Add rollback plan.' } : { satisfied: true };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const step0 = await httpSim.nextRevision({ prompt: 'Write spec', draftText: '# Draft', round: 0, history: [] });
  assert.equal(step0.action, 'revise');
  assert.equal(step0.text, 'Add rollback plan.');
  const step1 = await httpSim.nextRevision({
    prompt: 'Write spec',
    draftText: '# Draft\nRollback plan.',
    round: 1,
    history: ['Add rollback plan.'],
  });
  assert.equal(step1.action, 'confirm');
  assert.equal(step1.satisfied, true);
  assert.equal(httpCalls, 2);
});

test('eval-calibrate CLI enforces N>=50, class balance, two-order consistency, TPR/TNR>=0.90 and computes exact Rogan-Gladen CI', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-calibrate-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const rubric = {
    id: 'spec-quality',
    version: 'v1',
    instruction: 'Verify all required technical constraints are retained without hallucinated facts.',
  };
  const rubricFile = path.join(root, 'rubric.json');
  await writeFile(rubricFile, JSON.stringify(rubric, null, 2));

  function makeRows({ positives = 30, negatives = 30, fnCount = 0, fpCount = 0, disagreeIndex = -1 } = {}) {
    const rows = [];
    for (let i = 0; i < positives; i++) {
      const judgePass = i >= fnCount;
      rows.push({
        id: `pos-${i}`,
        input: `Prompt positive sample ${i}`,
        candidateOutput: `Output positive sample ${i} with full details`,
        humanPass: true,
        forwardPass: judgePass,
        reversePass: i === disagreeIndex ? !judgePass : judgePass,
      });
    }
    for (let i = 0; i < negatives; i++) {
      const judgePass = i < fpCount;
      rows.push({
        id: `neg-${i}`,
        input: `Prompt negative sample ${i}`,
        candidateOutput: `Output negative sample ${i} missing constraints`,
        humanPass: false,
        forwardPass: judgePass,
        reversePass: judgePass,
      });
    }
    return rows;
  }

  // 1. Reject < 50 samples
  const smallFile = path.join(root, 'small.jsonl');
  await writeFile(smallFile, makeRows({ positives: 20, negatives: 20 }).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const smallRun = spawnSync(
    process.execPath,
    ['app/scripts/eval-calibrate.mjs', '--annotations', smallFile, '--rubric', rubricFile, '--out', path.join(root, 'small-out.json'), '--allow-fixtures'],
    { encoding: 'utf8' },
  );
  assert.notEqual(smallRun.status, 0);
  assert.match(smallRun.stderr, /CALIBRATION_SAMPLE_TOO_SMALL/);

  // 2. Reject TPR < 0.90 (4 FN out of 30 -> TPR = 26/30 = 0.8667)
  const lowTprFile = path.join(root, 'low-tpr.jsonl');
  await writeFile(lowTprFile, makeRows({ positives: 30, negatives: 30, fnCount: 4, fpCount: 1 }).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const lowTprRun = spawnSync(
    process.execPath,
    ['app/scripts/eval-calibrate.mjs', '--annotations', lowTprFile, '--rubric', rubricFile, '--out', path.join(root, 'low-tpr-out.json'), '--allow-fixtures'],
    { encoding: 'utf8' },
  );
  assert.notEqual(lowTprRun.status, 0);
  assert.match(lowTprRun.stderr, /CALIBRATION_THRESHOLD_NOT_MET/);

  // 3. Reject two-order position-swapped disagreement
  const disagreeFile = path.join(root, 'disagree.jsonl');
  await writeFile(disagreeFile, makeRows({ positives: 30, negatives: 30, disagreeIndex: 0 }).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const disagreeRun = spawnSync(
    process.execPath,
    ['app/scripts/eval-calibrate.mjs', '--annotations', disagreeFile, '--rubric', rubricFile, '--out', path.join(root, 'disagree-out.json'), '--allow-fixtures'],
    { encoding: 'utf8' },
  );
  assert.notEqual(disagreeRun.status, 0);
  assert.match(disagreeRun.stderr, /CALIBRATION_ORDER_DISAGREEMENT/);

  // 4. Reject missing --allow-fixtures when live judge env vars are absent
  const validFile = path.join(root, 'valid.jsonl');
  // 30 positives with 2 FN => TPR = 28/30; 30 negatives with 3 FP => TNR = 27/30 = 0.90
  await writeFile(validFile, makeRows({ positives: 30, negatives: 30, fnCount: 2, fpCount: 3 }).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const noFixtureRun = spawnSync(
    process.execPath,
    ['app/scripts/eval-calibrate.mjs', '--annotations', validFile, '--rubric', rubricFile, '--out', path.join(root, 'live-out.json')],
    { encoding: 'utf8', env: { PATH: process.env.PATH } },
  );
  assert.notEqual(noFixtureRun.status, 0);
  assert.match(noFixtureRun.stderr, /JUDGE_CONFIG_REQUIRED/);

  // 5. Succeed with valid N=60, pos=30, neg=30, TPR=28/30, TNR=0.90 and verify exact Rogan-Gladen on predictions
  const predictionsFile = path.join(root, 'predictions.jsonl');
  // 100 predictions: 70 pass, 30 fail => p_obs = 0.70
  const preds = Array.from({ length: 100 }, (_, i) => ({ id: `pred-${i}`, pass: i < 70 }));
  await writeFile(predictionsFile, preds.map((p) => JSON.stringify(p)).join('\n') + '\n');

  const outFile = path.join(root, 'calibration.json');
  const okRun = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-calibrate.mjs',
      '--annotations',
      validFile,
      '--rubric',
      rubricFile,
      '--predictions',
      predictionsFile,
      '--out',
      outFile,
      '--allow-fixtures',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(okRun.status, 0, okRun.stderr);

  const artifact = JSON.parse(await readFile(outFile, 'utf8'));
  assert.equal(artifact.provenance, 'fixture-demo');
  assert.equal(artifact.total, 60);
  assert.equal(artifact.tp, 28);
  assert.equal(artifact.fn, 2);
  assert.equal(artifact.tn, 27);
  assert.equal(artifact.fp, 3);
  assert.ok(Math.abs(artifact.tpr - 28 / 30) < 1e-12);
  assert.ok(Math.abs(artifact.tnr - 0.9) < 1e-12);
  assert.equal(artifact.twoOrderConsistency.consistencyRate, 1);

  const expectedTheta = roganGladen(0.7, 28 / 30, 0.9);
  assert.ok(Math.abs(expectedTheta - 0.72) < 1e-12);
  assert.equal(artifact.prevalenceEstimate.basis, 'unlabeled-predictions');
  assert.equal(artifact.prevalenceEstimate.observedRate, 0.7);
  assert.ok(Math.abs(artifact.prevalenceEstimate.correctedRate - expectedTheta) < 1e-12);
  assert.ok(artifact.prevalenceEstimate.ci95.low >= 0);
  assert.ok(artifact.prevalenceEstimate.ci95.low <= artifact.prevalenceEstimate.correctedRate);
  assert.ok(artifact.prevalenceEstimate.correctedRate <= artifact.prevalenceEstimate.ci95.high);
  assert.ok(artifact.prevalenceEstimate.ci95.high <= 1);

  // Saved artifact still satisfies strict validateCalibrationArtifact check
  assert.equal(
    validateCalibrationArtifact(artifact, {
      rubric,
      model: artifact.model,
      modelRevision: artifact.modelRevision,
      revisionPolicy: artifact.revisionPolicy,
      revisionContext: artifact.revisionContext,
      requireLive: false,
    }),
    artifact,
  );

  // 6. Live mode calibration via mocked two-order OpenAI-compatible judge produces provenance='live-calibrated'
  const liveRows = makeRows({ positives: 25, negatives: 25, fnCount: 1, fpCount: 1 }).map((row) => ({
    id: row.id,
    input: row.input,
    candidateOutput: row.candidateOutput,
    baselineOutput: `Baseline reference for ${row.id}`,
    humanPass: row.humanPass,
    review: { source: 'human-review', reviewerId: 'reviewer-1', reviewedAt: '2026-12-01T00:00:00Z' },
  }));
  const liveInputFile = path.join(root, 'live-annotations.json');
  await writeFile(liveInputFile, JSON.stringify(liveRows));
  const truthByOutput = new Map(
    makeRows({ positives: 25, negatives: 25, fnCount: 1, fpCount: 1 }).map((row) => [row.candidateOutput, row.forwardPass]),
  );
  let reqCounter = 0;
  const liveOptions = {
    annotationsFile: liveInputFile,
    rubricInput: rubric,
    outFile: path.join(root, 'live-calibration.json'),
    allowFixtures: false,
    env: {
      JUDGE_BASE_URL: 'https://judge.example.invalid/v1',
      JUDGE_API_KEY: 'live-judge-key',
      JUDGE_MODEL: 'judge-model-v2',
      EVAL_JUDGE_MODEL_REVISION: 'rev-2026-12',
      EVAL_JUDGE_REVISION_POLICY: 'response-revision',
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const prompt = JSON.parse(body.messages[0].content);
      const passA = truthByOutput.has(prompt.A) ? truthByOutput.get(prompt.A) : true;
      const passB = truthByOutput.has(prompt.B) ? truthByOutput.get(prompt.B) : true;
      reqCounter++;
      return new Response(
        JSON.stringify({
          id: `req-${reqCounter}`,
          model: 'judge-model-v2',
          system_fingerprint: 'rev-2026-12',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  A: { pass: passA, evidenceQuotes: [prompt.A.slice(0, 12)] },
                  B: { pass: passB, evidenceQuotes: [prompt.B.slice(0, 12)] },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  };
  const liveArtifact = await calibrateFromFiles(liveOptions);
  assert.equal(liveArtifact.provenance, 'live-calibrated');
  assert.equal(liveArtifact.eligibleForLive, true);
  assert.equal(reqCounter, 100); // 50 samples * 2 position-swapped orders
  assert.equal(
    validateCalibrationArtifact(liveArtifact, {
      rubric,
      model: 'judge-model-v2',
      modelRevision: 'rev-2026-12',
      revisionPolicy: 'response-revision',
      requireLive: true,
    }),
    liveArtifact,
  );
  const repeated=await calibrateFromFiles({...liveOptions,outFile:null,repeats:2});
  assert.equal(repeated.total,50);
  assert.equal(repeated.repeatStability.requestCount,200);
  assert.equal(repeated.repeatStability.groups.length,50);
  assert.equal(reqCounter,300);
  const check={rubric,model:'judge-model-v2',modelRevision:'rev-2026-12',revisionPolicy:'response-revision',requireLive:true};
  assert.equal(validateCalibrationArtifact(repeated,check),repeated);
  await assert.rejects(calibrateFromFiles({...liveOptions,repeats:2,allowFixtures:true}),{code:'CALIBRATION_FRESH_REPEATS_REQUIRED'});
});

test('judge stability refuses changed decisions and reused requests even when each pair agrees',async()=>{
  for (const [field,code] of [['baselinePass','CALIBRATION_REPEAT_DISAGREEMENT'],['pass','CALIBRATION_REPEAT_DISAGREEMENT'],['requestIds','CALIBRATION_REQUEST_REUSED']]) {
    const first={pass:true,baselinePass:true,requestIds:['first','second'],judgments:[]};
    const second={...first,requestIds:['third','fourth'],[field]:field==='requestIds'?first.requestIds:false};
    const pairs=[first,second];
    await assert.rejects(evaluateRepeatedPair({evaluatePair:async()=>pairs.shift()},{},2,new Set()),{code});
  }
});

async function writeTape(tapeDir, { prompt, step, revision = '', instructions, output }) {
  const request = await buildReplayRequest({
    prompt,
    step,
    revision,
    allowedSteps: ['outline', 'final'],
    instructions,
    skills: [],
  });
  const fingerprint = computeRequestFingerprint(request);
  const events = [
    { type: 'response.output_text.delta', delta: output },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        model: 'handwritten-protocol-fixture',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: output }] }],
        protocolEvidence: { tools: [] },
      },
    },
  ];
  const bytes = Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  await writeFile(
    path.join(tapeDir, `${fingerprint}.json`),
    JSON.stringify({
      schemaVersion: 1,
      fingerprint,
      request,
      provenance: { kind: 'handwritten-protocol-fixture', liveModel: false, created: '2026-12-06', purpose: 'Compare CLI test fixture.' },
      responseSha256: sha(bytes),
      chunksBase64: [bytes.toString('base64')],
    }),
  );
}

test('eval-compare CLI compares variants across --repeat 3 with multi-turn revise, pass^3 <= pass@3, and no inferred semantic score from fixture calibration', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-compare-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const catalogueDir = path.join(root, 'agent-pack');
  const v1Dir = path.join(catalogueDir, 'spec-agent@1.0.0');
  const v2Dir = path.join(catalogueDir, 'spec-agent@2.0.0');
  const tapeDir = path.join(catalogueDir, 'replay-tapes');
  await mkdir(v1Dir, { recursive: true });
  await mkdir(v2Dir, { recursive: true });
  await mkdir(tapeDir, { recursive: true });

  const v1Role = 'Spec agent baseline v1.0.0 role';
  const v2Role = 'Spec agent candidate v2.0.0 role';
  await writeFile(path.join(v1Dir, 'role.md'), v1Role);
  await writeFile(path.join(v2Dir, 'role.md'), v2Role);

  const makeBundle = (version) =>
    JSON.stringify({
      schemaVersion: '2.0',
      agent: { id: 'spec-agent', name: 'Spec Agent', version },
      role: 'role.md',
      skills: [],
      execution: { sandbox: 'read-only', approvalPolicy: 'never', nativeShell: false, nativeFileWrite: false },
      tools: [],
      workflow: specWorkflow,
      scenes: { quality: { maxOutputTokens: 1024 } },
    });

  await writeFile(path.join(v1Dir, 'agent.json'), makeBundle('1.0.0'));
  await writeFile(path.join(v2Dir, 'agent.json'), makeBundle('2.0.0'));
  await writeFile(
    path.join(catalogueDir, 'catalogue.json'),
    JSON.stringify({
      schemaVersion: '2.0',
      agentId: 'spec-agent',
      stable: 'spec-agent@1.0.0',
      candidate: 'spec-agent@2.0.0',
      variants: {
        'spec-agent@1.0.0': 'spec-agent@1.0.0/agent.json',
        'spec-agent@2.0.0': 'spec-agent@2.0.0/agent.json',
      },
    }),
  );

  const prompt1 = 'Write single-turn batch spec with 500 limit.';
  const prompt2 = 'Write multi-turn audit spec with Section A quota 500.';
  const rev1 = 'Add Constraint B: SHA-256 checksum.';
  const rev2 = 'Add Constraint C: 90-day retention.';

  // Case 1 tapes (both v1 and v2 pass)
  for (const role of [v1Role, v2Role]) {
    await writeTape(tapeDir, { prompt: prompt1, step: 'outline', instructions: role, output: '# Outline\nQuota 500.' });
    await writeTape(tapeDir, { prompt: prompt1, step: 'final', instructions: role, output: '# Final Spec\nQuota 500 verified.' });
  }
  // Case 2 tapes (v1 drops Section A on revision -> F4 state loss; v2 retains Section A + B + C -> passes!)
  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', instructions: v1Role, output: '# Draft\nSection A: 500.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', revision: rev1, instructions: v1Role, output: '# Draft\nConstraint B: SHA-256.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', revision: rev2, instructions: v1Role, output: '# Draft\nConstraint B: SHA-256.\nConstraint C: 90-day.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'final', revision: rev2, instructions: v1Role, output: '# Final\nConstraint B: SHA-256.\nConstraint C: 90-day.' });

  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', instructions: v2Role, output: '# Draft\nSection A: 500.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', revision: rev1, instructions: v2Role, output: '# Draft\nSection A: 500.\nConstraint B: SHA-256.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'outline', revision: rev2, instructions: v2Role, output: '# Draft\nSection A: 500.\nConstraint B: SHA-256.\nConstraint C: 90-day.' });
  await writeTape(tapeDir, { prompt: prompt2, step: 'final', revision: rev2, instructions: v2Role, output: '# Final\nSection A: 500.\nConstraint B: SHA-256.\nConstraint C: 90-day.' });

  const datasetFile = path.join(root, 'dataset.jsonl');
  const datasetRows = [
    {
      id: 'case-single',
      prompt: prompt1,
      l1Assertions: { expectedStatus: 'completed', minOutputFiles: 1, mustInclude: ['500'] },
    },
    {
      id: 'case-multi-revise',
      prompt: prompt2,
      revisions: [rev1, rev2],
      mustRetainAcrossRevisions: ['Section A: 500', 'Constraint B: SHA-256'],
      l1Assertions: { expectedStatus: 'completed', minOutputFiles: 1, mustInclude: ['Constraint C: 90-day'] },
    },
  ];
  await writeFile(datasetFile, datasetRows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  // Create a valid fixture calibration artifact to test optional calibrated L2 integration
  const rubricFile = path.join(root, 'rubric.json');
  await writeFile(rubricFile, JSON.stringify({ id: 'cmp-rubric', version: 'v1', instruction: 'Check retention.' }));
  const calAnnotations = path.join(root, 'cal-ann.jsonl');
  const annRows = Array.from({ length: 60 }, (_, i) => ({
    id: `c-${i}`,
    input: `inp ${i}`,
    candidateOutput: `out ${i}`,
    humanPass: i < 30,
    judgePass: i < 30 ? i >= 1 : i < 31, // TPR = 29/30, TNR = 29/30
  }));
  await writeFile(calAnnotations, annRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const calFile = path.join(root, 'calibration.json');
  await calibrateFromFiles({ annotationsFile: calAnnotations, rubricInput: rubricFile, outFile: calFile, allowFixtures: true });

  const outJson = path.join(root, 'compare.json');
  const outMd = path.join(root, 'compare.md');
  const run = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--agent-dir',
      catalogueDir,
      '--baseline',
      'spec-agent@1.0.0',
      '--candidate',
      'spec-agent@2.0.0',
      '--dataset',
      datasetFile,
      '--repeat',
      '3',
      '--calibration',
      calFile,
      '--out-json',
      outJson,
      '--out-md',
      outMd,
      '--provider',
      'replay',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);

  const report = JSON.parse(await readFile(outJson, 'utf8'));
  const markdown = await readFile(outMd, 'utf8');

  assert.equal(report.provenance, 'replay-fixture');
  assert.equal(report.repeat, 3);
  assert.equal(report.baseline.sampleCount, 6);
  assert.equal(report.candidate.sampleCount, 6);
  assert.equal(report.baseline.l1PassRate, 0.5);
  assert.equal(report.candidate.l1PassRate, 1);
  assert.equal(report.baseline.reviseMetrics.totalReviseRounds, 6); // 2 revise rounds * 3 repeats
  assert.equal(report.baseline.reviseMetrics.stateLossTrials, 3);
  assert.equal(report.baseline.reviseMetrics.reviseRetentionRate, 0);
  assert.equal(report.candidate.reviseMetrics.reviseRetentionRate, 1);
  assert.ok(report.baseline.passAllK <= report.baseline.passAtK);
  assert.ok(report.candidate.passAllK <= report.candidate.passAtK);
  assert.equal(report.baseline.passAllK, 0.5);
  assert.equal(report.candidate.passAllK, 1);
  assert.equal(report.l2.available, false);
  assert.deepEqual(report.l2.reasonCodes, ['LIVE_CALIBRATION_REQUIRED']);
  assert.equal(report.l2.baseline.observedRate, null);
  assert.equal(report.l2.candidate.correctedRate, null);
  assert.equal(report.delta.calibratedL2, undefined);
  assert.equal(report.pareto.available, false);
  assert.equal(report.pareto.frontierIds, undefined);
  assert.equal(report.pareto.candidates.length, 2);
  assert.ok(report.pareto.candidates.every(row => row.accuracy === null && row.isFrontier === undefined));
  assert.deepEqual(report.pareto.dimensions, ['accuracy', 'coverage', 'p95LatencyMs', 'costPerValid']);
  assert.match(markdown, /unavailable \(LIVE_CALIBRATION_REQUIRED/);

  assert.match(markdown, /# Variant Comparison Report/);
  assert.match(markdown, /replay-fixture/);
  assert.match(markdown, /pass\^3/);
  assert.match(markdown, /pass@3/);
  assert.match(markdown, /Pareto Frontier/);
  assert.match(markdown, /spec-agent@1\.0\.0/);
  assert.match(markdown, /spec-agent@2\.0\.0/);
});

test('eval-compare distinguishes pass^3 < pass@3 under flaky provider across repeat=3', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-compare-flaky-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const counters = { baseline: 0, candidate: 0 };
  const { report } = await compareVariants({
    repeat: 3,
    dataset: [
      {
        id: 'flaky-case',
        prompt: 'Generate spec with required marker.',
        l1Assertions: { expectedStatus: 'completed', mustReadSkill: 'spec-writer', minOutputFiles: 1, mustInclude: ['MARKER_OK'] },
      },
    ],
    outJson: path.join(root, 'flaky.json'),
    outMd: path.join(root, 'flaky.md'),
    providerFactory: ({ role }) => ({
      workflow: specWorkflow,
      requiredSkills: ['spec-writer'],
      async generate({ step }) {
        if (step === 'outline') {
          return {
            text: '# Outline\nDraft outline',
            tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
            usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 0.001, currency: 'CNY', source: 'handwritten-protocol-fixture' },
          };
        }
        counters[role]++;
        // Baseline passes 1 of 3 trials (flaky => pass^3 = 0, pass@3 = 1); Candidate passes all 3 (pass^3 = 1, pass@3 = 1)
        const ok = role === 'candidate' || counters[role] === 1;
        return {
          text: ok ? '# Final\nMARKER_OK' : '# Final\nMISSING',
          tools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
          usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 0.001, currency: 'CNY', source: 'handwritten-protocol-fixture' },
        };
      },
      async close() {},
    }),
  });

  assert.equal(report.baseline.passAllK, 0);
  assert.equal(report.baseline.passAtK, 1);
  assert.ok(report.baseline.passAllK < report.baseline.passAtK);
  assert.equal(report.candidate.passAllK, 1);
  assert.equal(report.candidate.passAtK, 1);
  assert.ok(report.candidate.passAllK <= report.candidate.passAtK);
  assert.equal(report.pareto.available, false);
  assert.equal(report.pareto.frontierIds, undefined);
  assert.equal(report.pareto.candidates.length, 2);
  assert.ok(report.pareto.candidates.every(row => row.accuracy === null && row.isFrontier === undefined));
});

test('eval-compare --fail-on-regression exits 0 on improvement and 1 on regression', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-compare-gate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const improved = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--baseline', 'doc-architect@1.0.0',
      '--candidate', 'doc-architect@2.0.0',
      '--dataset', 'app/eval/datasets/showcase-v1-to-v2.jsonl',
      '--repeat', '1',
      '--provider', 'replay',
      '--out-json', path.join(root, 'improved.json'),
      '--out-md', path.join(root, 'improved.md'),
      '--fail-on-regression',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(improved.status, 0, improved.stderr + '\n' + improved.stdout);
  const improvedOut = JSON.parse(improved.stdout);
  assert.equal(improvedOut.regressed, false);
  assert.deepEqual(improvedOut.regressionReasons, []);

  const regressed = spawnSync(
    process.execPath,
    [
      'app/scripts/eval-compare.mjs',
      '--baseline', 'doc-architect@2.0.0',
      '--candidate', 'doc-architect@1.0.0',
      '--dataset', 'app/eval/datasets/showcase-v1-to-v2.jsonl',
      '--repeat', '1',
      '--provider', 'replay',
      '--out-json', path.join(root, 'regressed.json'),
      '--out-md', path.join(root, 'regressed.md'),
      '--fail-on-regression',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(regressed.status, 1, regressed.stderr + '\n' + regressed.stdout);
  const regressedOut = JSON.parse(regressed.stdout);
  assert.equal(regressedOut.regressed, true);
  assert.ok(regressedOut.regressionReasons.includes('L1_PASS_RATE_REGRESSED'));
  assert.ok(regressedOut.regressionReasons.includes('PASS_ALL_K_REGRESSED'));
  assert.ok(regressedOut.regressionReasons.includes('REVISE_RETENTION_REGRESSED'));
});
