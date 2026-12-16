import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const sha = text => createHash('sha256').update(text).digest('hex');
const escape = text => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');

export function renderReview(run, diagnostic = null, correction = null) {
  const items = [...run.cases, ...run.journeys.flatMap(journey => journey.turns)];
  const evaluationOf = item => correction?.items.find(row => row.id === item.id)?.evaluation || item.evaluation;
  const humanReview = { source: 'actual-native-model-on-synthetic-input', runId: run.runId, human_annotation: null,
    questions: ['这一轮沟通是否符合你期望的获客方式？', '三类意愿的判断及证据是否准确？经营者已确定分开记录。', '画像是否允许忠实改写，并另存原文证据？'],
    items: items.map(item => ({ id: item.id, input: item.input, decision: item.artifact?.decision || null, reply: item.execution?.reply || null,
      originalDeterministicEvaluation: item.evaluation, deterministicEvaluation: evaluationOf(item), aiDiagnostic: diagnostic?.items.find(row => row.id === item.id) || null,
      human_annotation: null, confirmed_criterion: null, raw_human_comment: null })) };
  const lines = ['# AI 产品经理课程获客：首轮实测待审', '',
    `运行：${run.runId}；状态：${run.status}。模型：${run.targets[0]?.upstreamModel || '不可得'}。`, '',
    '模型和原生 Codex 调用真实发生；客户、平台材料、加入与订单事件由独立测试脚本提供。尚未采集真实平台线索，也没有真实客户转化率。', '',
    `单步场景执行 ${run.cases.length} 条，其中 ${run.cases.filter(row => evaluationOf(row).passed).length} 条通过当前确定性规则。贯穿旅程 ${run.journeys.length} 条，执行 ${run.journeys.reduce((n, row) => n + row.turns.length, 0)} 回合。`, '',
    '规则成绩包含严格的证据字段与原文定位检查，不等于沟通质量成绩。语义结果是未经人工校准的 AI 初评；人工意见均为空，发布未评估。', '',
    '| 场景 | 主要动作 | 规则结果 | 待核对项 |', '| --- | --- | --- | --- |'];
  for (const item of items) {
    const evaluation = evaluationOf(item);
    lines.push(`| ${item.id} | ${escape(item.artifact?.decision.next_action?.type || item.error?.code)} | ${evaluation.passed ? '通过' : '未通过'} | ${evaluation.checks.filter(row => row.status === 'failed').map(row => row.id).join('、') || '语义及人工验收待完成'} |`);
  }
  if (correction) lines.push('', `本页采用新的规则复核记录 ${correction.evaluationRunId}，复用了原有输出，新增模型调用为0。原始规则通过 ${items.filter(row => row.evaluation.passed).length}/${items.length}，复核后通过 ${items.filter(row => evaluationOf(row).passed).length}/${items.length}。两次评分均保留。`, '',
    ...correction.changes.map(change => `- 评测修正：${change.reason}`));
  lines.push('', '## 实际沟通与决策样本', '');
  for (const id of ['ACQ-01', 'ACQ-04', 'ACQ-09', 'ACQ-12', 'ACQ-20', 'J-01-5', 'J-02-4']) {
    const item = items.find(row => row.id === id); if (!item) continue;
    const decision = item.artifact?.decision;
    lines.push(`### ${id}`, '', `客户或独立事件：${item.input.messages.at(-1)?.content || item.input.sources.at(-1)?.content || '无'}`, '',
      `模型决策：${decision?.next_action?.type || item.error?.code || '未取得'}。`, '', `模型拟写：${decision?.next_action?.message || '无可用拟写消息。'}`, '',
      `意愿：${decision?.intents ? ['communication', 'private_domain', 'purchase'].map(key => `${key}=${decision.intents[key]?.level}`).join('；') : decision?.intent?.level || '不可得'}；状态：${decision?.lead_status || '不可得'}。`, '');
  }
  lines.push('## 同一客户的连续旅程', '');
  for (const journey of run.journeys) {
    lines.push(`### ${journey.id} · ${journey.lead_id}`, '', '以下各回合使用同一真实脚手架会话；外部材料由独立脚本提供，模型消息均为模拟拟写。', '');
    for (const item of journey.turns) {
      const action = item.artifact?.decision.next_action;
      lines.push(`**${item.id} · ${item.input.now}**`, '', `最新外部材料：${item.input.messages.at(-1)?.content || item.input.sources.at(-1)?.content || '无'}`, '',
        `动作：${action?.type || item.error?.code}。${action?.message || '没有拟写发送内容。'}`, '');
    }
  }
  if (run.journeys.some(journey => journey.id === 'J-02')) lines.push('## 阅读贯穿结果时需要注意', '',
    '- 当前客户脚本是固定事件序列。若模型没有选择跟进，脚本随后注入的 followup_sent 也只能视为外部模拟事件，不能算模型实际完成了发送。失败后的回合仅检验对这些外部状态的反应。',
    '- 客户消息没有各自的事件时间；“下周再说”在后续回合存在相对时间歧义。需要完善带时间的消息和依赖实际动作的渠道回执，再重跑闭环，不能把脚本走完当作业务成功。',
    '- 私域福利虽已明确，具体领取方式仍未提供。模型据此转人工交付不能被解释为已经发放。', '');
  lines.push('## 由经营者审阅', '', '请在 human-review.json 的空白人工区记录判断；AI 初评不能替代确认。', '',
    '- 先核对实际话术、意愿判断、福利说明和停止策略。', '- 对画像改写及来源字段的口径作决定，再冻结评测标准。',
    '- 依据确认的失败决定下一轮改动，修复后生成新运行与版本对比。', '',
    '原始证据见 run.json；语义初评另存 semantic-diagnostic.json（如果已经执行）。本页由这些运行数据生成，没有把未执行项记为通过。', '');
  return { markdown: lines.join('\n'), humanReview };
}

export function main(args = process.argv.slice(2)) {
  if (args.length < 1 || args.length > 3) throw new Error('REVIEW_RUN_FILE_REQUIRED');
  const runFile = path.resolve(args[0]), raw = readFileSync(runFile), run = JSON.parse(raw);
  if (run.status !== 'completed') throw new Error('REVIEW_COMPLETED_RUN_REQUIRED');
  const diagnostic = args[1] ? JSON.parse(readFileSync(args[1])) : null;
  const correction = args[2] ? JSON.parse(readFileSync(args[2])) : null;
  if (diagnostic && (diagnostic.runId !== run.runId || diagnostic.sourceRunSha256 !== sha(raw))) throw new Error('REVIEW_DIAGNOSTIC_SOURCE_MISMATCH');
  if (correction && (correction.sourceRunId !== run.runId || correction.sourceRunSha256 !== sha(raw))) throw new Error('REVIEW_CORRECTION_SOURCE_MISMATCH');
  const review = renderReview(run, diagnostic, correction);
  for (const [file, content] of [['review.md', review.markdown], ['human-review.json', JSON.stringify(review.humanReview, null, 2) + '\n']])
    writeFileSync(path.join(path.dirname(runFile), file), content, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ runId: run.runId, review: path.join(path.dirname(runFile), 'review.md'), humanItems: review.humanReview.items.length }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
