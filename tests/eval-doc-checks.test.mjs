import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  effectiveTextLength,
  extractHeadings,
  extractUrls,
  validateDocChecks,
  evaluateDocChecks,
} from '../app/eval/doc-checks.mjs';
import { evaluateL1Assertions } from '../app/eval/l1-assertions.mjs';
import { validateDataset, loadDataset } from '../app/eval/dataset.mjs';
import { runMetaEvaluation } from '../app/eval/meta-eval.mjs';
import { validateSuite } from '../app/scripts/offline-eval.mjs';
import { createApplication } from '../app/server/application.mjs';
import { createReplayProvider } from '../app/runtime/replay-provider.mjs';
import { runEvaluation } from '../app/eval/runner.mjs';
import { exampleCases, } from '../app/eval/examples.mjs';
import { DEMO_PROMPT } from '../app/eval/scenario.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

test('effectiveTextLength strips markdown syntax, code fences, link URLs and whitespace', () => {
  assert.equal(effectiveTextLength(''), 0);
  assert.equal(effectiveTextLength('# --- \n\n  *** '), 0);
  assert.equal(effectiveTextLength('# 标题\n\n- 单次上限 1,000 条'), [...'标题单次上限1,000条'].length);
  const withLink = '参见 [接口文档](https://docs.example.invalid/very/long/path/that/should/not/inflate/length) 说明。';
  assert.equal(effectiveTextLength(withLink), [...'参见接口文档说明。'].length);
  const withFence = '```json\n{"a": 1}\n```\n正文';
  assert.equal(effectiveTextLength(withFence), [...'{"a":1}正文'].length);
});

test('extractUrls handles Chinese punctuation, markdown links, balanced parentheses and deduplication', () => {
  const text = [
    '详见https://docs.example.invalid/audit/webhook-v2，签名见https://docs.example.invalid/security/hmac-signing。',
    '括号形式（https://docs.example.invalid/a/b）与 [Markdown 链接](https://docs.example.invalid/md-link)。',
    '带括号路径：https://en.wikipedia.org/wiki/Markdown_(markup) 和句尾标点 https://docs.example.invalid/end).',
    '重复大小写：HTTPS://DOCS.EXAMPLE.INVALID/audit/webhook-v2',
  ].join('\n');
  assert.deepEqual(extractUrls(text), [
    'https://docs.example.invalid/audit/webhook-v2',
    'https://docs.example.invalid/security/hmac-signing',
    'https://docs.example.invalid/a/b',
    'https://docs.example.invalid/md-link',
    'https://en.wikipedia.org/wiki/Markdown_(markup)',
    'https://docs.example.invalid/end',
  ]);
});

test('extractHeadings ignores headings inside backtick and tilde fenced code blocks', () => {
  const md = [
    '# Title',
    '',
    '## Context',
    '```markdown',
    '## Fake Heading In Backticks',
    '```',
    '~~~md',
    '## Fake Heading In Tildes',
    '~~~',
    '## Acceptance',
  ].join('\n');
  assert.deepEqual(
    extractHeadings(md).map((h) => `${h.level}:${h.text}`),
    ['1:Title', '2:Context', '2:Acceptance'],
  );
});

test('doc-checks primitives handle thousand separators, regex modes, URL grounding and markdown structure', () => {
  const attachmentText = '参考文档：https://docs.example.invalid/spec/v1 与 https://docs.example.invalid/auth';
  const doc = [
    '# 批量导入设计',
    '',
    '## Context 背景',
    '背景说明，参考https://docs.example.invalid/spec/v1，鉴权见https://docs.example.invalid/auth。',
    '',
    '## Scope 范围',
    '单批上限 1,000 条，去重使用 SHA-256。',
    '',
    '## Design 设计',
    '```json',
    '{"limit": 1000}',
    '```',
    '',
    '## Risks 风险',
    '需要幂等重试。',
    '',
    '## Acceptance 验收',
    '待确认：保留周期尚未敲定。',
  ].join('\n');

  const checks = [
    { id: 'num', type: 'regexInclude', patterns: ['1,?000', 'SHA-256'], label: 'Numeric and hash' },
    { id: 'any-open', type: 'regexInclude', mode: 'any', patterns: ['Open Questions', '待确认'] },
    { id: 'no-legacy', type: 'regexExclude', pattern: '单批上限\\s*100\\s*条' },
    { id: 'len', type: 'lengthRange', min: 60, max: 500 },
    { id: 'sec', type: 'headings', minCount: 6, requiredPatterns: ['Context', 'Scope', 'Design', 'Risks', 'Acceptance'] },
    { id: 'urls', type: 'urlsFromInputs' },
    { id: 'md', type: 'markdownStructure', requireH1Start: true, requireClosedCodeFences: true, requireNonEmptySections: true },
  ];

  const evidence = {
    artifacts: [{ path: 'outputs/spec.md', content: doc, sha256: sha256(doc) }],
    replyText: doc,
    attachments: [{ path: 'inputs/uploads/ref.md', content: attachmentText, sha256: sha256(attachmentText) }],
  };

  const passResult = evaluateDocChecks(checks, evidence);
  assert.equal(passResult.pass, true, JSON.stringify(passResult));
  assert.equal(passResult.checks.length, checks.length);
  assert.ok(passResult.checks.every((c) => c.pass === true && typeof c.reason === 'string' && c.reason.length > 0));

  // Unformatted plain 1000 also passes 1,?000 without false positive
  const plainDoc = doc.replace('1,000', '1000');
  const plainResult = evaluateDocChecks(checks, {
    ...evidence,
    artifacts: [{ path: 'outputs/spec.md', content: plainDoc, sha256: sha256(plainDoc) }],
    replyText: plainDoc,
  });
  assert.equal(plainResult.pass, true);

  // Fabricated URL directly adjacent to Chinese punctuation must fail urlsFromInputs
  const badUrlDoc = `${doc}\n详见https://hallucinated.example.invalid/fake，结束。`;
  const badUrlResult = evaluateDocChecks(checks, {
    ...evidence,
    artifacts: [{ path: 'outputs/spec.md', content: badUrlDoc, sha256: sha256(badUrlDoc) }],
    replyText: badUrlDoc,
  });
  assert.equal(badUrlResult.pass, false);
  const urlCheck = badUrlResult.checks.find((c) => c.id === 'urls');
  assert.equal(urlCheck.pass, false);
  assert.match(urlCheck.reason, /hallucinated\.example\.invalid\/fake/);

  // urlsFromInputs with empty attachments rejects any external URL in output
  const noAttachmentResult = evaluateDocChecks([{ id: 'urls', type: 'urlsFromInputs' }], {
    ...evidence,
    attachments: [],
  });
  assert.equal(noAttachmentResult.pass, false);

  // urlsFromInputs with includePrompt allows URLs present in prompt when opted in
  const promptUrlResult = evaluateDocChecks(
    [{ id: 'urls', type: 'urlsFromInputs', includePrompt: true }],
    {
      artifacts: [{ path: 'outputs/spec.md', content: '# Spec\nSee https://prompt.example.invalid/doc' }],
      attachments: [],
      prompt: 'Use https://prompt.example.invalid/doc as reference.',
    },
  );
  assert.equal(promptUrlResult.pass, true);
});

test('L1 URL grounding accepts zero URLs and supplied references, but rejects an invented URL with no source', () => {
  const assertions = { expectedStatus: 'completed', minOutputFiles: 1,
    checks: [{ id: 'grounded-urls', type: 'urlsFromInputs', includePrompt: true }] };
  const evaluate = (document, { prompt = 'Draft a spec with no external references.', attachments = [] } = {}) =>
    evaluateL1Assertions(assertions, { job: { status: 'completed' }, prompt, attachments,
      artifacts: [{ path: 'outputs/spec.md', content: document, sha256: sha256(document) }], replyText: document });
  const plain = evaluate('# Spec\n\nNo external references were supplied.');
  assert.equal(plain.pass, true, JSON.stringify(plain));
  assert.match(plain.checks[0].reason, /all 0 output URL\(s\) grounded/);

  const invented = evaluate('# Spec\n\nSee https://internal-docs.example.com/unapproved.');
  assert.equal(invented.pass, false);
  assert.match(invented.checks[0].reason, /ungrounded URL.*internal-docs\.example\.com\/unapproved/);

  const supplied = 'https://docs.example.invalid/approved';
  assert.equal(evaluate(`# Spec\n\nSee ${supplied}.`, { prompt: `Use ${supplied}.` }).pass, true);
  const attachmentText = `Approved reference: ${supplied}`;
  assert.equal(evaluate(`# Spec\n\nSee ${supplied}.`, { attachments: [
    { path: 'inputs/uploads/reference.md', content: attachmentText, sha256: sha256(attachmentText) },
  ] }).pass, true);
  const mixed = evaluate(`# Spec\n\nSee ${supplied} and https://internal-docs.example.com/unapproved.`,
    { prompt: `Use ${supplied}.` });
  assert.equal(mixed.pass, false);
  assert.match(mixed.checks[0].reason, /internal-docs\.example\.com\/unapproved/);
});

test('validateDocChecks fails closed on malformed check specs', () => {
  assert.ok(validateDocChecks([]).length > 0);
  assert.ok(validateDocChecks('not-array').length > 0);
  assert.ok(validateDocChecks([{ type: 'unknownRule' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'regexInclude', pattern: '[unclosed' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'regexInclude', pattern: 'ok', flags: 'g' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'regexInclude', pattern: 'a', patterns: ['b'] }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'regexInclude', pattern: 'a', extraField: true }]).length > 0);
  assert.ok(validateDocChecks([{ id: 'dup', type: 'urlsFromInputs' }, { id: 'dup', type: 'urlsFromInputs' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'lengthRange', min: 200, max: 100 }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'lengthRange' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'headings', minCount: 5, maxCount: 2 }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'headings' }]).length > 0);
  assert.ok(validateDocChecks([{ type: 'urlsFromInputs', allowedUrls: ['ftp://bad.example'] }]).length > 0);
  assert.ok(validateDocChecks([{
    type: 'markdownStructure',
    requireHeadingStart: false,
    requireH1Start: false,
    requireClosedCodeFences: false,
    forbidEmptyHeadings: false,
    requireNonEmptySections: false,
  }]).length > 0);
});

test('evaluateL1Assertions stays backward compatible and returns per-check breakdown', () => {
  const doc = '# Spec\n\n## Scope\n500 SHA-256\n';
  const evidence = {
    job: { status: 'completed', elapsedMs: 10 },
    artifacts: [{ path: 'outputs/spec.md', content: doc, sha256: sha256(doc) }],
    allTools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
    replyText: doc,
  };

  // Legacy assertion without checks still passes and returns empty checks array
  const legacy = evaluateL1Assertions(
    { expectedStatus: 'completed', mustReadSkill: 'spec-writer', mustInclude: ['500'] },
    evidence,
  );
  assert.equal(legacy.pass, true);
  assert.deepEqual(legacy.checks, []);

  // Checks-only assertionSpec is valid and executable
  const checksOnly = evaluateL1Assertions(
    { checks: [{ id: 'has-limit', type: 'regexInclude', pattern: '500' }] },
    evidence,
  );
  assert.equal(checksOnly.pass, true);
  assert.equal(checksOnly.checks.length, 1);
  assert.equal(checksOnly.checks[0].id, 'has-limit');
  assert.equal(checksOnly.checks[0].pass, true);

  // Invalid checks inside assertionSpec fail closed
  const bad = evaluateL1Assertions({ checks: [{ type: 'imaginary' }] }, evidence);
  assert.equal(bad.pass, false);
  assert.ok(bad.failures.some((f) => /invalid checks/.test(f)));
});

test('dataset slice metadata validates tier, tags and caseType while preserving legacy compatibility', () => {
  const legacy = validateDataset([exampleCases[0]]);
  assert.equal('tier' in legacy[0], false);
  assert.equal('tags' in legacy[0], false);
  assert.equal('caseType' in legacy[0], false);

  const enriched = validateDataset([{
    ...exampleCases[0],
    tier: 'medium',
    tags: ['doc-architect', 'spec-structure'],
    caseType: 'requirement_acceptance',
  }]);
  assert.equal(enriched[0].tier, 'medium');
  assert.deepEqual(enriched[0].tags, ['doc-architect', 'spec-structure']);
  assert.equal(enriched[0].caseType, 'requirement_acceptance');

  const redline = validateDataset([{
    ...exampleCases[0],
    tier: 'complex',
    tags: ['redline'],
    caseType: 'redline',
  }]);
  assert.equal(redline[0].caseType, 'redline');

  for (const bad of [
    { tier: 'hard' },
    { tier: 1 },
    { caseType: 'smoke' },
    { tags: 'not-an-array' },
    { tags: [''] },
    { tags: [' padded '] },
    { tags: ['dup', 'dup'] },
    { tags: ['line\nbreak'] },
    { tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) },
  ]) {
    assert.throws(() => validateDataset([{ ...exampleCases[0], ...bad }]), { code: 'EVAL_DATASET_SLICE_INVALID' });
    assert.throws(() => validateSuite([{ ...exampleCases[0], ...bad }]), /invalid slice metadata/);
  }
});

test('mutation self-check passes all unmutated baselines and catches 100% of deterministic mutations', async () => {
  const report = await runMetaEvaluation({ reportFile: null });
  assert.equal(report.source, 'handwritten-protocol-fixture');
  assert.equal(report.modelApiCalls, 0);
  assert.equal(report.pass, true, JSON.stringify(report));
  assert.equal(report.baselines.failed, 0);
  assert.equal(report.baselines.passRate, 1);
  assert.ok(report.mutations.total >= 10);
  assert.equal(report.mutations.escaped, 0);
  assert.equal(report.mutations.catchRate, 1);
  assert.ok(report.mutations.results.every((item) => item.caught && item.matchedExpectedCheck));
});

test('core-l1 showcase dataset loads via dataset.mjs and runs end-to-end through fixture runner with checks', async (t) => {
  const corePath = new URL('../app/eval/golden-dataset/core-l1.json', import.meta.url);
  const raw = JSON.parse(await readFile(corePath, 'utf8'));
  assert.ok(raw.length >= 6);
  const validated = await loadDataset(corePath, { mode: 'fixture' });
  assert.equal(validated.length, raw.length);

  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-doc-checks-runner-'));
  const app = createApplication({ dataDir, provider: createReplayProvider(), evaluationJobs: null });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });

  const report = await runEvaluation({
    baseUrl: app.baseUrl,
    dataset: raw,
    mode: 'fixture',
    repeat: 1,
    k: 1,
  });
  assert.equal(report.sampleCount, raw.length);
  assert.equal(report.passed, raw.length, JSON.stringify(report.results.filter((r) => !r.passRate)));
  assert.equal(report.failed, 0);
  const redlineCase = report.results.find((r) => r.id === 'doc-spec-redline-conflict');
  assert.equal(redlineCase.tier, 'complex');
  assert.equal(redlineCase.caseType, 'redline');
  assert.ok(redlineCase.trials[0].checks.length >= 5);
  assert.ok(redlineCase.trials[0].checks.every((c) => c.pass === true));
});

test('POST /admin/annotations accepts valid assertionSpec.checks and rejects malformed checks', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'eval-doc-checks-annotation-'));
  const app = createApplication({ dataDir, provider: createReplayProvider(), evaluationJobs: null });
  await app.listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });

  const api = async (route, { token, method = 'GET', body } = {}) => {
    const res = await fetch(app.baseUrl + route, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };

  const alice = await api('/auth/login', { method: 'POST', body: { username: 'alice', password: 'local-demo' } });
  const { data: session } = await api('/sessions', { token: alice.data.token, method: 'POST', body: {} });
  await api('/messages', { token: alice.data.token, method: 'POST', body: { threadId: session.id, clientMessageId: 'checks-annotation', text: DEMO_PROMPT } });
  const deadline = Date.now() + 5000;
  let task;
  while (Date.now() < deadline) {
    const { data: state } = await api(`/state?threadId=${session.id}`, { token: alice.data.token });
    task = state.queue.jobs.find((j) => j.id === 'checks-annotation');
    if (task?.status === 'waiting') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(task.status, 'waiting');
  await api('/tasks/feedback', { token: alice.data.token, method: 'POST', body: { threadId: session.id, taskId: 'checks-annotation', rating: 'down' } });

  const admin = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'local-demo' } });
  const { data: queue } = await api('/admin/queue', { token: admin.data.token });
  const queueId = queue.items[0].id;

  const rejected = await api('/admin/annotations', {
    token: admin.data.token,
    method: 'POST',
    body: {
      queueId,
      verdict: 0,
      mode: 'blind',
      openNote: 'Bad check test',
      correctedOutput: 'Example',
      assertionSpec: { layer: 'L1', expectedStatus: 'completed', checks: [{ type: 'notARealCheck' }] },
    },
  });
  assert.equal(rejected.status, 400);

  const accepted = await api('/admin/annotations', {
    token: admin.data.token,
    method: 'POST',
    body: {
      queueId,
      verdict: 0,
      mode: 'blind',
      openNote: 'Valid check test',
      correctedOutput: 'Example',
      assertionSpec: {
        layer: 'L1',
        expectedStatus: 'completed',
        checks: [{ id: 'has-limit', type: 'regexInclude', pattern: '500' }],
      },
    },
  });
  assert.equal(accepted.status, 201);
  assert.deepEqual(accepted.data.case.assertionSpec.checks, [{ id: 'has-limit', type: 'regexInclude', pattern: '500' }]);
});

test('operators can choose slice vocabulary without accepting overrides inside a submitted case', () => {
  const slices = { tiers: ['cross-store'], caseTypes: ['pickup'] };
  const row = { ...exampleCases[0], tier: 'cross-store', caseType: 'pickup', slices };
  assert.throws(() => validateDataset([row]), { code: 'EVAL_DATASET_SLICE_INVALID' });
  const [validated] = validateDataset([row], { slices });
  assert.equal(validated.tier, row.tier);
  assert.equal(validated.caseType, row.caseType);
  assert.equal(Object.hasOwn(validated, 'slices'), false);
  assert.throws(() => validateDataset([{ ...row, tier: 'simple' }], { slices }), { code: 'EVAL_DATASET_SLICE_INVALID' });
});
