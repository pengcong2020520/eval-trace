import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import serviceExample from '../examples/consultation/service.json' with { type: 'json' };
import evaluationExample from '../examples/consultation/evaluation.json' with { type: 'json' };
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createConversationEvaluator } from '../app/eval/conversations/batch.mjs';
import { createDialogueSupport } from '../app/eval/conversations/support.mjs';
import { digest } from '../app/eval/conversations/panel.mjs';

const profile = {
  repeat: 4,
  reviewers: 3,
  scale: { min: 0, max: 100, pass: 80 },
  quoteMin: 2,
  requireChecks: true,
  rubric: 'Check whether the depot is named and the answer can be acted on.',
  dimensions: [
    { id: 'depot', label: 'Depot name' },
    { id: 'action', label: 'Next action', category: 'use' },
  ],
  topics: {
    delivery: {
      goal: 'Where do I collect my parcel?',
      checks: [{ id: 'mentions', label: 'Mentions collection', lastMatches: 'Collect', unlessUser: 'cancel' }],
      receipt: {
        checkId: 'received',
        identityKey: 'shipment',
        ownerKey: 'shipment_id',
        include: ['mail.*'],
        steps: [{ kind: 'mail.sent', where: { delivered: true }, textKey: 'body' }],
      },
    },
    canceled: { goal: 'No reply when canceled.', silent: true },
  },
};
const reviewers = ['judge-1', 'judge-2', 'judge-3'];
const engine = createConversationEvaluator(profile);
function fixture(trial, cohort = 'green') {
  const text = 'Collect your parcel at North depot.';
  const sample = {
    caseId: 'lookup',
    trial,
    cohort,
    sessionId: cohort + trial,
    topic: 'delivery',
    l1: [['received', false]],
    chat: [
      { role: 'user', text: 'Where do I collect it?' },
      { role: 'assistant', pos: 1, text },
    ],
    channelEvidence: {
      shipment: 'A',
      events: [
        { id: 'e' + trial, kind: 'mail.sent', shipment_id: 'A', seq: 1, payload: { delivered: true, body: text } },
      ],
    },
  };
  const records = reviewers.map((model) => ({
    model,
    receipt: digest([sample.sessionId, model]),
    input: engine.inputHash(sample),
    quote: 'North depot',
    why: 'Named the pickup location',
    scores: [80, 97],
  }));
  return { sample, records };
}

test('operator profiles drive the task, dimensions, thresholds, event keys, panel size and repetition plan', () => {
  const rows = ['green', 'violet'].flatMap((group) => [1, 2, 3, 4].map((n) => fixture(n, group)));
  const audit = engine.audit({ rows, reviewers });
  assert.equal(audit.sessions.length, 8);
  assert.equal(audit.scope, 'diagnostic_only');
  for (const result of audit.sessions) {
    assert.deepEqual(
      result.gates.map((g) => g.status),
      ['passed', 'passed', 'passed'],
    );
    assert.equal(result.evidence.length, 3);
    const { output } = result.evidence[0].span;
    assert.deepEqual(output.dimensions, ['depot', 'action']);
    assert.deepEqual(output.scale, profile.scale);
    assert.equal(output.ratings[0].score, 80);
    assert.equal(result.checks.find((x) => x.id === 'depot').dimension, 'depot');
    assert.deepEqual(
      result.checks.find((x) => x.id === 'action'),
      { id: 'action', label: 'Next action', dimension: 'action', category: 'use', passed: true },
    );
  }
  for (const record of rows[0].records) record.scores[0] = 79;
  const revised = engine.assessBatch(rows.slice(0, 7), reviewers);
  assert.equal(revised[0].decision.status, 'failed');
  assert.equal(revised[3].gates[2].status, 'failed');
  assert.equal(revised[4].gates[2].status, 'unknown');
  assert.equal(
    engine.compareLabels(revised, [
      { sessionId: 'green1', input: revised[0].input, dimension: 'depot', score: 72 },
    ])[0].binary,
    true,
  );
});

test('a row cannot bypass the configured receipts, substitute the rubric, or reuse votes after an edit', () => {
  const row = fixture(1);
  row.sample.l1[0][1] = true;
  row.sample.profile = { requireChecks: false };
  delete row.sample.channelEvidence;
  const [rejected] = engine.assessBatch([row], reviewers);
  assert.equal(rejected.decision.l1, false);
  const failed = engine.consensusChecks(rejected).find((check) => check.passed === false);
  assert.equal(failed.dimension, 'prerequisite');
  assert.equal(failed.category, undefined);
  const configured = createConversationEvaluator({
    ...profile,
    prerequisite: { id: 'shipment', label: 'Shipment receipt', category: 'delivery' },
  });
  assert.notEqual(configured.version, engine.version);
  const [custom] = configured.assessBatch([row], reviewers);
  assert.ok(
    configured
      .consensusChecks(custom)
      .some((check) => check.dimension === 'shipment' && check.category === 'delivery' && check.passed === false),
  );
  const changed = structuredClone(profile);
  changed.scale.pass = 81;
  const other = createConversationEvaluator(changed);
  changed.scale.pass = 80;
  assert.notEqual(other.version, engine.version);
  assert.equal(other.assessBatch([fixture(1)], reviewers)[0].decision.l2, null);
  assert.equal(engine.assessBatch([fixture(1)], reviewers)[0].decision.l2, true);
  assert.throws(() => engine.assessBatch([fixture(5)], reviewers), /INVALID_ATTEMPT/);
  assert.throws(() => engine.assessBatch([fixture(1)], reviewers.slice(1)), /REVIEW_PANEL_REQUIRED/);
});

test('bad profiles and duplicate criteria fail before processing a batch', () => {
  for (const change of [
    (p) => (p.repeat = 0),
    (p) => (p.reviewers = 0),
    (p) => (p.scale.pass = 110),
    (p) => (p.run = 'ignored'),
    (p) => (p.dimensions[0].id = 'completed'),
    (p) => (p.prerequisite = { id: 'depot', label: 'Collision' }),
    (p) => (p.dimensions[0].category = 'invalid-role'),
    (p) => p.topics.delivery.checks.push(p.topics.delivery.checks[0]),
    (p) => (p.topics.delivery.checks[0].lastMatches = '('),
    (p) => (p.topics.delivery.receipt.identityKey = ''),
    (p) => (p.topics.delivery.receipt = null),
  ]) {
    const invalid = structuredClone(profile);
    change(invalid);
    assert.throws(() => createConversationEvaluator(invalid), /INVALID_CONVERSATION_PROFILE/);
  }
});

test('offline CLI accepts a separate trusted profile and never prints private errors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-profile-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, 'plan.json');
  writeFileSync(path, JSON.stringify(profile));
  const run = (args, input) =>
    spawnSync(process.execPath, ['scripts/assess-conversations.mjs', ...args], {
      encoding: 'utf8',
      input: JSON.stringify(input),
    });
  const valid = run([path], { reviewers, rows: [fixture(1)], profile: { repeat: 1 } });
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).sessions[0].gates[2].status, 'unknown');
  const invalid = run([], { profile, privateValue: 'do not echo' });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'INVALID_CONVERSATION_PROFILE_OR_BATCH\n');
});

test('service context uses only the selected memory, vocabulary and risk policies', () => {
  const tools = createDialogueSupport({
    memory: { limit: 1, priorities: ['depot'] },
    firstStage: 'intake',
    fields: { style: 'style', request: 'request', turn: 'action' },
    style: 'brief',
    topics: {
      parcel: { request: 'Name it', first: 'Ask for reference', continued: 'Use reference', facts: 'known' },
    },
    risks: { parcel: [{ code: 'NO_REF', require: 'reference' }] },
  });
  const needs = ['South depot', 'other'].map((value, i) => ({ value, evidence_ref: 's' + i, topic: 'parcel' }));
  assert.deepEqual(tools.retain(needs), [needs[0]]);
  assert.deepEqual(tools.guide({}, { topic: 'parcel', stage: 'follow-up', needs }), {
    style: 'brief',
    request: 'Name it',
    action: 'Use reference',
    known: ['South depot', 'other'],
  });
  assert.equal(tools.risk('parcel', 'No number'), 'NO_REF');
  assert.equal(tools.risk('different', 'No number'), null);
});

test('shared scoring, trace and server code do not contain the consultation example profile', () => {
  const markers = [
    'examples/consultation/',
    'eval/consultation/',
    serviceExample.provider.model,
    ...serviceExample.memory.priorities,
    ...Object.values(serviceExample.topics).map((topic) => topic.request),
    ...Object.values(evaluationExample.topics).map((topic) => topic.goal),
  ].filter((marker) => typeof marker === 'string' && marker.length >= 6);
  for (const directory of ['app/eval/conversations', 'app/core', 'app/server', 'web/src']) {
    for (const file of readdirSync(directory, { recursive: true })) {
      if (!/\.(mjs|tsx?)$/.test(file)) continue;
      const source = readFileSync(join(directory, file), 'utf8');
      for (const marker of markers) assert.ok(!source.includes(marker), file + ' embeds consultation logic');
    }
  }
});
