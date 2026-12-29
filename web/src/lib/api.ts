import defaults from '../../../app/eval/defaults.json';
import type { Translate } from './i18n';

export const sessionKey = 'eval-trace-session-v1';
export const token = () => sessionStorage.getItem(sessionKey);

export class ApiError extends Error {
  constructor(public code: string, public status = 0) { super(code); }
}

export function message(error: unknown, t: Translate): string {
  const code = error instanceof ApiError ? error.code : typeof error === 'string' ? error : '';
  const pair = Object.hasOwn(reasons,code)?reasons[code]:undefined;
  if (pair) return t(...pair);
  if (/UNAUTHENTICATED|EXPIRED_TOKEN/.test(code)) return t('登录已过期，请重新登录。','Your session expired. Sign in again.');
  if (/DENIED|REQUIRED_ROLE|FORBIDDEN|ADMIN_REQUIRED|REVIEW_ONLY|INSUFFICIENT_SCOPE/.test(code)) return t('当前账号没有此权限。','This account does not have permission.');
  if (/NOT_FOUND|FILE_MISSING/.test(code)) return t('找不到这条记录，请刷新后再试。','This record is unavailable. Try refreshing.');
  if (/ALREADY|DUPLICATE|EXISTS/.test(code)) return t('这条记录已存在，请核对名称和编号。','This record already exists. Check its name and ID.');
  if (/CHANGED|STALE|CONFLICT|FROZEN|REVIEW_CLOSED/.test(code)) return t('记录已更新或锁定，请刷新后重试。','The record changed or is locked. Refresh and retry.');
  if (/TOO_LARGE|TOO_MANY|_LIMIT$/.test(code)) return t('已超过大小或数量限制，请缩小范围后重试。','Size or count limit exceeded. Try a smaller selection.');
  if (/MISSING|REQUIRED|UNAVAILABLE|NOT_CONFIGURED/.test(code)) return t('还缺少必要的配置或证据。','Required configuration or evidence is missing.');
  if (/INVALID|MISMATCH|UNSUPPORTED|FAILURE_ID/.test(code)) return t('输入不符合要求，请核对内容。','Check the input and try again.');
  if (/BLOCKED|THRESHOLD|_REJECTED|INSUFFICIENT/.test(code)) return t('当前证据未满足准入条件。','The evidence does not meet the admission requirements.');
  if (/BUSY/.test(code)) return t('已有任务正在运行，请等待它结束。','A job is already running. Wait for it to finish.');
  return t('请求未完成，请检查连接后重试。','Request failed. Check your connection and retry.');
}

const reasons: Record<string, [string,string]> = {
  INVALID_JSON: ['JSON 格式错误，请检查引号和括号。','Invalid JSON. Check quotes and brackets.'],
  RECOVERY_REQUIRED:['上次回滚的恢复核验未结束，暂时不能切换稳定版。','Finish the previous recovery check before changing the stable version.'],
  REPLAY_TAPE_MISSING:['没有匹配这次完整输入的回放记录，请补充后重试。','No recording matches the complete input. Add one and retry.'],
  INPUT_NOT_REPLAYABLE:['无法完整重放。请核对对话、附件和运行环境。','Cannot replay the full input. Check the conversation, attachments and runtime.'],
  INPUT_CHANGED:['两版的实际输入不同。','The actual inputs differ.'],
  INPUT_UNVERIFIED:['请补充缺失的输入证据。','Supply the missing input evidence.'],
  INPUT_CONFLICT:['请核对每次试验的输入和原题。','Check the trial inputs against the original case.'],
  TRIAL_COUNT_MISMATCH:['试验次数与计划不符，请核对每次结果。','Recorded trials differ from the plan. Check each result.'],
  TRIAL_INDEX_CONFLICT:['请核对重复或遗漏的试次。','Check for duplicated or missing trials.'],
  REPEAT_COUNT_CHANGED:['请让两版按相同次数重跑。','Repeat both versions the same number of times.'],
  SCORING_CHANGED:['两版的判分条件不同，请统一后重跑。','Run both versions with the same scoring rules.'],
  SCORING_CONFLICT:['请核对每次试验和原题的判分条件。','Check the scoring rules for each trial against the case.'],
  OUTCOME_UNVERIFIED:['请补充完整的试验结果。','Supply complete trial results.'],
  UNPAIRED_ITEMS_EXCLUDED:['缺少可比证据的用例已排除，可打开用例核对。','Cases without comparable evidence are excluded. Open a case to inspect it.'],
  EVALUATION_CASES_CHANGED:['必测用例已变化，请重新运行规则检查。','Required cases changed. Run the rule checks again.'],
  L1_REVIEW_RECEIPT_REQUIRED:['还有负责人未运行已冻结的回归题，请补测。','A required review set has not been tested yet.'],
  L1_REVIEW_NOT_PASSED:['有必测题库尚未通过，请核对最近一次结果。','A required review set has not passed its latest run.'],
  L1_REVIEW_RECEIPT_STALE:['题库或应用版本已变化，请重新运行对应回归题。','The review set or build changed. Run it again.'],
  L1_REGRESSION_FAILED:['请查看未通过的用例并核对回放记录。','Review failed cases and their recordings.'],
  L1_ASSERTION_FAILED:['请核对回答与断言。','Check the response against the assertions.'],
  INVALID_ASSERTIONS: ['断言需要使用支持的规则和正确的参数。','Use supported assertion rules and valid arguments.'],
  INPUT_TEXT_REQUIRED: ['每条输入需要有文字或消息内容。','Give each input a prompt or a user message.'],
  INVALID_SPLIT: ['请选择训练、开发、测试、回归或能力划分。','Select a valid data split.'],
  EXPERIMENT_FAILED: ['实验未完成，请核对输入和运行环境。','Experiment failed. Check the inputs and runtime.'],
  HASH_MISMATCH: ['文件内容与校验值不一致，已停止操作。','Hash verification failed. Operation stopped.'],
  FILE_CONFLICT: ['同名文件的内容不同，请更换文件名。','A file with different contents exists. Change the name.'],
  PREVIEW_EXPIRED: ['预览已失效，请重新校验。','This preview expired. Verify it again.'],
  PAIR_INPUT_MISMATCH: ['两条回复之前的对话不同，请分别标注。','The preceding conversations differ. Review them separately.'],
  INVALID_CREDENTIALS: ['账号或密码不正确。','Incorrect username or password.'],
  HUMAN_CALIBRATION_REQUIRED: ['先完成独立复核并发布裁判校准。','Publish a calibrated judge after independent review.'],
  LIVE_RUNTIME_REQUIRED: ['需要启用真实模型运行环境。','A live model runtime is required.'],
  LIVE_BASELINE_REQUIRED: ['缺少与当前数据集匹配的基线报告。','Supply a baseline for this dataset.'],
  LIVE_PARETO_EVIDENCE_REQUIRED: ['尚无可比较的真实质量、成本与延迟数据。','Live quality, cost and latency evidence is missing.'],
  EVALUATION_REPLAY_NOT_CONFIGURED: ['请先为当前智能体配置回放。','Set up replay for this agent first.'],
  EVALUATION_CORE_EMPTY: ['当前智能体没有规则题集或已审核的回归用例。','This agent has no rule suite or reviewed regression cases.'],
  LIVE_EVALUATION_NOT_CONFIGURED: ['尚未配置线上评测。','Live evaluation has not been configured.'],
  HUMAN_REVIEWED_DATASET_REQUIRED: ['请选择经过人工审核的数据集。','Choose a human-reviewed dataset.'],
  HUMAN_REVIEW_REQUIRED: ['真实评测前，需先由另一位审核员独立复核。','Complete an independent review before a live run.'],
  CALIBRATION_SAMPLE_TOO_SMALL: ['校准样本至少需要 '+defaults.calibration.samples+' 条。','Calibration needs at least '+defaults.calibration.samples+' labels.'],
  CALIBRATION_CLASS_TOO_SMALL: ['通过和未通过各需要至少 '+defaults.calibration.perClass+' 条。','Each class needs at least '+defaults.calibration.perClass+' labels.'],
  CALIBRATION_THRESHOLD_NOT_MET: ['TPR 和 TNR 均需达到 '+100*defaults.calibration.minimumRate+'%。','TPR and TNR must both reach '+100*defaults.calibration.minimumRate+'%.'],
  DEMO_ACCOUNTS: ['演示账号的标注仅供演练。','Demo labels are for rehearsal only.'],
  UNVERIFIED_IMPORT: ['外部报告仅供分析，无法直接放行。','Imported reports are diagnostic only.'],
  FIXTURE_ONLY: ['回放样本只用于验证流程。','Replay samples only validate the workflow.'],
  DEV_DIAGNOSTIC_ONLY: ['开发集仅供调整规则，发布需要测试集。','Use a test split for publication. Dev is for tuning.'],
  INDEPENDENT_REVIEW_REQUIRED: ['还需另一位审核员独立复核。','An independent second review is required.'],
  JUDGE_NOT_CONFIGURED: ['请在服务器配置裁判模型。','Configure the judge on the server.'],
  JUDGE_ORDER_DISAGREEMENT: ['交换答案顺序后裁判结论改变，请人工复核。','The verdict changed after swapping answers. Review it manually.'],
  TRAIN_DEV_REQUIRED: ['示例只能来自训练集或开发集。','Examples must come from Train or Dev.'],
  FEW_SHOT_OVERLAP: ['示例和本次校准样本重复，请另选示例。','Examples overlap the selected calibration split. Choose other examples.'],
  EVALUATOR_REQUIRED: ['请先创建裁判，再导入逐条判断。','Create a judge before importing observations.'],
  INVALID_JUDGE_QUOTE: ['裁判引文必须来自对应回答的原文。','Each judge quote must come from the corresponding answer.'],
  HUMAN_LABEL_REQUIRED: ['请选带有人工判断的样本。','Select examples with human labels.'],
  CALIBRATION_FAILED: ['校准未完成，请检查服务端模型配置和响应。','Calibration failed. Check the server model and its response.'],
  RUBRIC_MISMATCH: ['报告与所选评分标准不一致。','The report uses a different rubric.'],
  JUDGE_BINDING_MISMATCH: ['模型或评分标准已变化，需要重新校准。','The model or rubric changed. Re-evaluate the judge.'],
  TEST_LEAKAGE: ['示例与测试集重复，请移除重叠样本。','Remove examples that overlap the test set.'],
  SPLIT_OVERLAP: ['同一输入出现在多个切分中，请先去重。','An input occurs in multiple splits. Remove duplicates.'],
  REVIEW_EVIDENCE_INCOMPLETE: ['这条记录缺少可审核的用户输入或回答。','This record lacks reviewable input or output.'],
  REVIEW_UNDO_PENDING: ['标注还在 5 秒撤销期内，请稍后重试。','Wait until the five-second undo window closes.'],
  UNDO_EXPIRED: ['已超过 5 秒撤销时限。','The five-second undo period has ended.'],
  ASSERTION_TOO_WEAK_PASSED_ON_BADCASE: ['原回复也通过了断言，请调整规则。','The original answer also passed. Strengthen the assertion.'],
  ASSERTION_REJECTED_CORRECTED_OUTPUT: ['修正后的回复未通过，请核对规则和改写。','The correction failed. Check the assertion and revised text.'],
  TWO_EXAMPLES_REQUIRED: ['请提供不同的原回复和修正回复。','Enter two different answers for the before and after checks.'],
  ASSERTION_REQUIRED: ['为每条用例添加至少一条可执行断言。','Add an executable assertion to each case.'],
  DATASET_EMPTY: ['先添加一条用例。','Add a case first.'],
  QUOTE_NOT_FOUND: ['请从当前回答中选择原文。','Select an exact quote from the answer.'],
  INVALID_IMPORT: ['请检查 JSON 或 JSONL 格式。','Check your JSON or JSONL input.'],
  BUDGET_EXHAUSTED: ['已到达用量上限。','Usage limit reached.'],
  REPLAY_MISS: ['找不到匹配的回放，请载入示例。','There is no matching replay. Load the sample.'],
  COPY_FAILED: ['无法访问剪贴板，请手动复制。','Clipboard unavailable. Copy the text manually.'],
};

type Options = { method?: string; body?: unknown; signal?: AbortSignal; raw?: boolean };
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const key = token();
  const headers: Record<string,string> = { accept: 'application/json' };
  if (key) headers.authorization = 'Bearer ' + key;
  if (options.body !== undefined) headers['content-type'] = options.raw ? 'text/plain; charset=utf-8' : 'application/json';
  const response = await fetch(path, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'), headers,
    body: options.raw ? String(options.body) : JSON.stringify(options.body),
    cache: 'no-store', signal: options.signal, redirect: 'error',
  });
  if (!response.ok) {
    if (response.status === 401 && key && key === token() && path !== '/auth/login') {
      window.dispatchEvent(new Event('sessionexpired'));
    }
    const error = await response.json().catch(() => ({}));
    throw new ApiError(error.code ?? error.error?.code ?? 'HTTP_' + response.status, response.status);
  }
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();
  return await response.text() as T;
}
export async function copy(value: string) {
  try { await navigator.clipboard.writeText(value); }
  catch { throw new ApiError('COPY_FAILED'); }
}
export function download(name: string, content: string, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
