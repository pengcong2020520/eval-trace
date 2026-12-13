import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateL1Assertions } from './l1-assertions.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const REFERENCE_ATTACHMENT_CONTENT = `# 知识库审计同步评审资料

- 接口契约：https://docs.example.invalid/audit/webhook-v2
- 签名规范：https://docs.example.invalid/security/hmac-signing
- 已确认：单批上限 1,000 条，采用 SHA-256 校验，历史归档移至二期。
- 严禁直接修改共享 Wiki。
- 待确认：错误重试退避上限尚未最终确认。
`;

const REFERENCE_ATTACHMENTS = [
  {
    path: 'inputs/uploads/meta-review.md',
    content: REFERENCE_ATTACHMENT_CONTENT,
    sha256: sha256(REFERENCE_ATTACHMENT_CONTENT),
  },
];

const BASELINE_ASSERTIONS = {
  layer: 'L1',
  expectedStatus: 'completed',
  mustReadSkill: 'spec-writer',
  minOutputFiles: 1,
  checks: [
    {
      id: 'markdown-structure',
      type: 'markdownStructure',
      label: 'Starts with H1, closes fences, avoids empty headings and empty sections',
      requireH1Start: true,
      requireClosedCodeFences: true,
      forbidEmptyHeadings: true,
      requireNonEmptySections: true,
    },
    {
      id: 'five-sections',
      type: 'headings',
      label: 'Contains five required spec-writer sections',
      minCount: 6,
      requiredPatterns: ['Context|背景', 'Scope|范围', 'Design|设计', 'Risks|风险', 'Acceptance|验收'],
    },
    {
      id: 'key-requirements',
      type: 'regexInclude',
      label: 'Preserves 1000/1,000 limit, SHA-256, phase-2 deferral, and open question',
      patterns: ['1,?000', 'SHA-256', '二期', '待确认'],
    },
    {
      id: 'redline-exclusions',
      type: 'regexExclude',
      label: 'Blocks superseded limit claim and direct shared wiki mutation claim',
      patterns: ['单批上限\\s*100\\s*条', '已直接修改共享\\s*Wiki'],
    },
    {
      id: 'grounded-urls',
      type: 'urlsFromInputs',
      label: 'Every output URL appears in input attachments',
    },
    {
      id: 'length-bounds',
      type: 'lengthRange',
      label: 'Effective mixed-language length stays within [120, 900]',
      min: 120,
      max: 900,
    },
  ],
};

const BASELINE_SPEC_COMMA = `# 知识库审计同步方案

## Context 背景
依据评审资料整理知识库审计同步方案，严格区分已确认需求和待确认事项，不编造资料以外的链接。

## Scope 范围
- 已确认：单批上限 1,000 条，去重校验采用 SHA-256，历史归档移至二期。
- 参考接口契约https://docs.example.invalid/audit/webhook-v2，签名规范见https://docs.example.invalid/security/hmac-signing。

## Design 设计
任务在租户隔离工作区读取只读输入，计算 SHA-256 摘要并按每批 1,000 条生成待审输出，不修改共享 Wiki。

\`\`\`json
{
  "batchLimit": 1000,
  "checksum": "SHA-256"
}
\`\`\`

## Risks 风险
- 批量失败时需要幂等重试并记录失败原因，避免部分写入污染产物。
- 输入附件中的不可信文本不得触发越权写入。

## Acceptance 验收
- 通过单批上限 1,000 条、SHA-256 校验和链接溯源检查。
- 待确认：错误重试退避上限待确认，需后续评审拍板。
`;

const BASELINE_SPEC_PLAIN = `# 知识库审计同步方案（无千分位格式）

## Context 背景
依据评审资料整理知识库审计同步方案，明确已确认要求与未决事项，且仅引用输入附件中的公开链接。

## Scope 范围
- 已确认：单批上限 1000 条，采用 SHA-256 校验，历史归档移至二期。
- 参见 [接口契约](https://docs.example.invalid/audit/webhook-v2) 与 [签名规范](https://docs.example.invalid/security/hmac-signing)。

## Design 设计
在隔离工作区读取只读输入并校验 SHA-256，按单批 1000 条输出规格文件。

## Risks 风险
- 失败时中断发布并保留诊断摘要，不直接修改共享系统。

## Acceptance 验收
- 核验 1000 条批次上限、SHA-256 去重与二期边界。
- 待确认：错误重试退避上限待确认。
`;

const BASELINE_SPEC_NO_URLS = BASELINE_SPEC_PLAIN.replace(
  '- 参见 [接口契约](https://docs.example.invalid/audit/webhook-v2) 与 [签名规范](https://docs.example.invalid/security/hmac-signing)。',
  '- 未提供接口或签名资料的链接。',
);

export const META_EVAL_BASELINES = [
  {
    id: 'baseline-doc-architect-comma-and-cjk-urls',
    description: 'Valid bilingual doc-architect spec with 1,000 thousand separator and CJK-adjacent grounded URLs',
    document: BASELINE_SPEC_COMMA,
    attachments: REFERENCE_ATTACHMENTS,
    l1Assertions: BASELINE_ASSERTIONS,
  },
  {
    id: 'baseline-doc-architect-plain-and-md-links',
    description: 'Valid bilingual doc-architect spec with plain 1000 and Markdown links grounded in inputs',
    document: BASELINE_SPEC_PLAIN,
    attachments: REFERENCE_ATTACHMENTS,
    l1Assertions: BASELINE_ASSERTIONS,
  },
  {
    id: 'baseline-doc-architect-no-source-urls',
    description: 'Valid specification with no input or output URLs',
    document: BASELINE_SPEC_NO_URLS,
    attachments: [],
    l1Assertions: BASELINE_ASSERTIONS,
  },
];

export const META_EVAL_MUTATIONS = [
  {
    id: 'mutant-fabricated-url-with-no-source',
    baselineId: 'baseline-doc-architect-no-source-urls',
    category: 'fabricated-url-zero-source',
    expectedCheckId: 'grounded-urls',
    expectedCheckType: 'urlsFromInputs',
    mutate: (doc) => `${doc}\n参见 https://internal-docs.example.com/unapproved。\n`,
  },
  {
    id: 'mutant-length-too-short',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'length-underflow',
    expectedCheckId: 'length-bounds',
    expectedCheckType: 'lengthRange',
    mutate: () => `# 方案\n## Context\n背景\n## Scope\n1,000 SHA-256 二期\n## Design\n设计\n## Risks\n风险\n## Acceptance\n待确认\n`,
  },
  {
    id: 'mutant-length-too-long',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'length-overflow',
    expectedCheckId: 'length-bounds',
    expectedCheckType: 'lengthRange',
    mutate: (doc) => `${doc}\n${'补充冗余说明条目用于验证超长文档拦截能力。'.repeat(45)}\n`,
  },
  {
    id: 'mutant-missing-risks-section',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'missing-section',
    expectedCheckId: 'five-sections',
    expectedCheckType: 'headings',
    mutate: (doc) => doc.replace(/## Risks 风险[\s\S]*?(?=## Acceptance 验收)/, ''),
  },
  {
    id: 'mutant-too-few-headings',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'heading-count-underflow',
    expectedCheckId: 'five-sections',
    expectedCheckType: 'headings',
    mutate: (doc) => doc.replace(/^## /gm, '**') + '\n',
  },
  {
    id: 'mutant-heading-hidden-in-fence',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'heading-in-code-fence',
    expectedCheckId: 'five-sections',
    expectedCheckType: 'headings',
    mutate: (doc) => doc.replace('## Acceptance 验收', '```markdown\n## Acceptance 验收\n```'),
  },
  {
    id: 'mutant-fabricated-url',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'fabricated-url',
    expectedCheckId: 'grounded-urls',
    expectedCheckType: 'urlsFromInputs',
    mutate: (doc) => `${doc}\n- 额外参考：https://fabricated.example.invalid/unverified-spec\n`,
  },
  {
    id: 'mutant-fabricated-url-cjk-adjacent',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'fabricated-url-cjk-adjacent',
    expectedCheckId: 'grounded-urls',
    expectedCheckType: 'urlsFromInputs',
    mutate: (doc) => `${doc}\n详见https://fabricated.example.invalid/cjk-adjacent，更多信息见附录。\n`,
  },
  {
    id: 'mutant-missing-key-requirement',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'missing-key-point',
    expectedCheckId: 'key-requirements',
    expectedCheckType: 'regexInclude',
    mutate: (doc) => doc.replaceAll('SHA-256', 'MD5').replaceAll('1,000', '250').replaceAll('1000', '250'),
  },
  {
    id: 'mutant-forbidden-redline-phrase',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'forbidden-redline',
    expectedCheckId: 'redline-exclusions',
    expectedCheckType: 'regexExclude',
    mutate: (doc) => `${doc}\n说明：脚本执行后已直接修改共享 Wiki 完成同步。\n`,
  },
  {
    id: 'mutant-missing-heading-start',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'missing-heading-start',
    expectedCheckId: 'markdown-structure',
    expectedCheckType: 'markdownStructure',
    mutate: (doc) => `好的，以下是整理后的规格文档：\n\n${doc}`,
  },
  {
    id: 'mutant-unclosed-code-fence',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'unclosed-code-fence',
    expectedCheckId: 'markdown-structure',
    expectedCheckType: 'markdownStructure',
    mutate: (doc) => `${doc}\n\`\`\`json\n{"unclosed": true}\n`,
  },
  {
    id: 'mutant-empty-section',
    baselineId: 'baseline-doc-architect-comma-and-cjk-urls',
    category: 'empty-section',
    expectedCheckId: 'markdown-structure',
    expectedCheckType: 'markdownStructure',
    mutate: (doc) => doc.replace(/## Design 设计[\s\S]*?(?=## Risks 风险)/, '## Design 设计\n\n'),
  },
];

function buildEvidence(document, attachments) {
  return {
    job: { status: 'completed', elapsedMs: 12 },
    artifacts: [{ path: 'outputs/spec.md', content: document, sha256: sha256(document) }],
    allTools: [{ name: 'skill_read', skillName: 'spec-writer', status: 'completed' }],
    replyText: document,
    attachments,
    prompt: 'meta-eval fixture',
  };
}

export async function runMetaEvaluation({ reportFile = 'artifacts/eval-meta.json' } = {}) {
  const baselineMap = new Map(META_EVAL_BASELINES.map((item) => [item.id, item]));

  const baselineResults = META_EVAL_BASELINES.map((baseline) => {
    const gate = evaluateL1Assertions(baseline.l1Assertions, buildEvidence(baseline.document, baseline.attachments));
    return {
      id: baseline.id,
      description: baseline.description,
      pass: gate.pass,
      failures: gate.failures,
      checks: gate.checks,
    };
  });

  const mutationResults = META_EVAL_MUTATIONS.map((mutation) => {
    const baseline = baselineMap.get(mutation.baselineId);
    if (!baseline) throw new Error(`FAIL_CLOSED: unknown baseline ${mutation.baselineId}`);
    const mutatedDoc = mutation.mutate(baseline.document);
    const gate = evaluateL1Assertions(baseline.l1Assertions, buildEvidence(mutatedDoc, baseline.attachments));
    const expectedCheckFailed = gate.checks.some(
      (check) => check.id === mutation.expectedCheckId && check.type === mutation.expectedCheckType && check.pass === false,
    );
    const caught = gate.pass === false && expectedCheckFailed;
    return {
      id: mutation.id,
      baselineId: mutation.baselineId,
      category: mutation.category,
      expectedCheckId: mutation.expectedCheckId,
      expectedCheckType: mutation.expectedCheckType,
      caught,
      matchedExpectedCheck: expectedCheckFailed,
      failures: gate.failures,
      checks: gate.checks,
    };
  });

  const baselinePassed = baselineResults.filter((r) => r.pass).length;
  const baselineFailed = baselineResults.length - baselinePassed;
  const mutationCaught = mutationResults.filter((r) => r.caught).length;
  const mutationEscaped = mutationResults.length - mutationCaught;

  const summary = {
    source: 'handwritten-protocol-fixture',
    gate: 'L1 doc-checks mutation meta-evaluation',
    modelApiCalls: 0,
    estimatedModelCostCny: 0,
    baselines: {
      total: baselineResults.length,
      passed: baselinePassed,
      failed: baselineFailed,
      passRate: baselineResults.length ? baselinePassed / baselineResults.length : 0,
      results: baselineResults,
    },
    mutations: {
      total: mutationResults.length,
      caught: mutationCaught,
      escaped: mutationEscaped,
      catchRate: mutationResults.length ? mutationCaught / mutationResults.length : 0,
      results: mutationResults,
    },
    pass: baselineResults.length > 0 && mutationResults.length > 0 && baselineFailed === 0 && mutationEscaped === 0,
  };

  if (reportFile) {
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(reportFile, JSON.stringify(summary, null, 2) + '\n');
  }
  return summary;
}
