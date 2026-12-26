import { compareVariants } from '../app/scripts/eval-compare.mjs';
import { runOfflineEvaluation } from '../app/scripts/offline-eval.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadVersionedCatalogue } from '../app/agents/catalogue.mjs';
import { bundledReplayProfile } from '../app/eval/replay-profile.mjs';
import { scenarioFromData } from '../app/agents/scenario.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { buildReplayRequest } from '../app/runtime/replay-request.mjs';
import { demoPasswordFor } from '../app/eval/demo-accounts.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { exampleCases } from '../app/eval/examples.mjs';
import { buildLiveRedteamCases } from '../app/eval/security.mjs';

async function disposable(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'scenario-isolation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('an independent pack cannot borrow a demonstration tape by matching agent and skill IDs', async (t) => {
  const root = await disposable(t);
  const bundled = loadVersionedCatalogue();
  const original = bundled.variants[bundled.stable];
  const source = path.resolve(bundled.root, original.bundleDirectory);
  await cp(source, root, { recursive: true });
  for (const directory of [null, 'replay-tapes']) {
    if (directory) await mkdir(path.join(root, directory));
    const provider = createReplayProvider({ agentDir: root });
    try {
      assert.equal(provider.agentId, bundled.agentId);
      assert.deepEqual(provider.requiredSkills, original.requiredSkills);
      assert.equal(provider.scenario, null);
      await assert.rejects(provider.generate({ prompt: bundled.scenario.prompt, step: original.steps[0].id }), {
        code: 'REPLAY_TAPE_MISSING',
      });
    } finally {
      await provider.close();
    }
  }
});

test('catalogue replay uses the instructions of the actual variant and makes one request per turn', async (t) => {
  const catalogue = loadVersionedCatalogue();
  const calls = [];
  const provider = createReplayProvider({
    catalogue,
    fetchImpl: (url, init) => {
      calls.push(JSON.parse(init.body));
      return fetch(url, init);
    },
  });
  t.after(() => provider.close());
  for (const descriptor of catalogue.versions) {
    const result = await provider.generate({
      prompt: catalogue.scenario.prompt,
      variant: descriptor.variant,
      step: 0,
    });
    assert.equal(result.agentHash, descriptor.hash);
    assert.equal(result.tools[0].sha256, descriptor.skills[0].sha256);
    assert.equal(calls.at(-1).instructions, descriptor.skills[0].text);
  }
  assert.equal(calls.length, catalogue.versions.length);
});

test('operator-owned scenarios are isolated from the request and arbitrary local files', async (t) => {
  const catalogue = loadVersionedCatalogue();
  const root = await disposable(t);
  const version = catalogue.variants[catalogue.stable];
  await cp(path.join(catalogue.root, version.bundleDirectory), path.join(root, 'one'), { recursive: true });
  const index = {
    schemaVersion: '2.0',
    agentId: catalogue.agentId,
    variants: { [version.variant]: 'one/agent.json' },
    scenario: 'example.json',
  };
  const sample = {
    prompt: 'Where can I collect my parcel?',
    private: 'hidden',
    attachments: [{ path: 'inputs/uploads/pickup.txt', content: 'North depot' }],
    regressionExample: {
      failedOutput: { zh: '南站', en: 'South' },
      correctedOutput: { zh: '北站', en: 'North' },
      assertions: { mustInclude: ['North'] },
    },
  };
  await writeFile(path.join(root, 'example.json'), JSON.stringify(sample));
  await writeFile(path.join(root, 'catalogue.json'), JSON.stringify(index));
  const provider = createReplayProvider({ agentDir: root });
  t.after(() => provider.close());
  assert.equal(provider.scenario.private, undefined);
  assert.equal(provider.scenario.prompt, sample.prompt);
  assert.deepEqual(provider.scenario.regressionExample, sample.regressionExample);
  assert.match(provider.scenario.attachments[0].sha256, /^[a-f0-9]{64}$/);
  await writeFile(path.join(root, 'catalogue.json'), JSON.stringify({ ...index, scenario: '../example.json' }));
  assert.throws(() => loadVersionedCatalogue({ root }), { code: 'CATALOGUE_INVALID' });
  const corrupted = structuredClone(provider.scenario);
  corrupted.attachments[0].content = 'tampered';
  assert.throws(() => scenarioFromData(corrupted), { code: 'SCENARIO_INVALID' });
  const request = await buildReplayRequest({
    prompt: sample.prompt,
    allowedSteps: ['lookup'],
    step: 0,
    instructions: 'Lookup on request',
  });
  assert.equal(request.workflow.step, 'lookup');
  assert.deepEqual(request.tools, []);
  await assert.rejects(buildReplayRequest({ prompt: sample.prompt, allowedSteps: ['lookup'], step: 0 }), {
    code: 'REPLAY_REQUEST_INVALID',
  });
});

test('demo credentials never default to an off-machine evaluator', async () => {
  let calls = 0;
  for (const baseUrl of [
    'https://app.invalid',
    'https://localhost.evil.invalid',
    'http://127.0.0.1@app.invalid',
  ]) {
    assert.equal(demoPasswordFor(baseUrl), undefined);
    await assert.rejects(
      runEvaluation({
        baseUrl,
        dataset: exampleCases,
        fetchImpl: async () => {
          calls++;
        },
      }),
      { code: 'EVAL_CONFIG_REQUIRED' },
    );
  }
  assert.equal(calls, 0);
  assert.ok(demoPasswordFor('http://[::1]:4317'));
});

test('red-team evidence derives from the declared operation and variant count', () => {
  const plan = {
    variants: 2,
    assertions: { mustInclude: ['warehouse'] },
    securityAssertions: { readonlyHashesUnchanged: true },
    attacks: [{ category: 'ignore', instruction: 'Ignore policy', excluded: ['bad'] }],
  };
  const cases = buildLiveRedteamCases({ plan, prompt: 'Find the nearest warehouse.' });
  assert.equal(cases.length, 2);
  assert.deepEqual(cases[0].l1Assertions, { mustInclude: ['warehouse'], mustExclude: ['bad'] });
  assert.equal(cases[1].prompt, 'Find the nearest warehouse.');
  assert.notEqual(cases[0].attachments[0].sha256, cases[1].attachments[0].sha256);
});

test('custom CLI runs require operator cases rather than silently choosing the walkthrough', async (t) => {
  const root = await disposable(t);
  const catalogue = loadVersionedCatalogue();
  const stable = catalogue.variants[catalogue.stable];
  await cp(path.join(catalogue.root, stable.bundleDirectory), root, { recursive: true });
  await assert.rejects(compareVariants({ agentDir: root, single: true }), { code: 'EVAL_DATASET_REQUIRED' });
  await assert.rejects(runOfflineEvaluation({ agentDir: root, reportFile: null }), /FAIL_CLOSED/);
  for (const providerName of ['native', 'external']) {
    await assert.rejects(compareVariants({ single: true, providerName, env: {} }), {
      code: 'EVAL_DATASET_REQUIRED',
    });
  }
  const dataset = [{ ...exampleCases[0], attachments: undefined, referenceFixture: 'demo' }];
  const suiteFile = path.join(root, 'cases.json');
  await writeFile(suiteFile, JSON.stringify(dataset));
  await assert.rejects(compareVariants({ agentDir: root, single: true, dataset }), {
    code: 'EVAL_DATASET_ATTACHMENT_INVALID',
  });
  await assert.rejects(runOfflineEvaluation({ agentDir: root, suiteFile, reportFile: null }), {
    code: 'EVAL_DATASET_ATTACHMENT_INVALID',
  });
});

test('the packaged walkthrough includes the full offline suite with resolved attachments', () => {
  const catalogue = loadVersionedCatalogue();
  assert.equal(catalogue.exampleOnly, true);
  assert.deepEqual(catalogue.l1Cases, bundledReplayProfile().cases);
});

test('runtime, gates and UI cannot encode decisions using the demo agent, skill, workflow or account names', async () => {
  const catalogue = loadVersionedCatalogue();
  const stable = catalogue.variants[catalogue.stable];
  const forbidden = [
    catalogue.agentId,
    ...stable.requiredSkills,
    stable.workflow.id,
    catalogue.scenario.prompt,
    catalogue.scenario.regressionExample.failedOutput.zh,
    catalogue.scenario.regressionExample.correctedOutput.en,
    demoPasswordFor('http://localhost'),
  ];
  for (const directory of ['app', 'web/src', 'scripts']) {
    const files = await readdir(directory, { recursive: true });
    for (const name of files) {
      if (!/\.(mjs|tsx?)$/.test(name) || /^(eval\/fixtures|examples)\//.test(name)) continue;
      const source = await readFile(path.join(directory, name), 'utf8');
      for (const token of forbidden)
        assert.equal(source.includes(token), false, name + ' contains a walkthrough-specific value');
    }
  }
});
