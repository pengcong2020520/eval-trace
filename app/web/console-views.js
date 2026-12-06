/** View-only formatting, bilingual i18n dictionary, and console renderers. Every metric comes from an authenticated API response. */

export const I18N = {
  en: {
    'login.eyebrow': 'A small loop. A visible result.',
    'login.headline': 'From a first draft to a better next run.',
    'login.subcopy': "Review an Agent's work, trace the first failure, and turn a useful correction into a repeatable check.",
    'login.noteTitle': 'One workbench. Visible evidence.',
    'login.noteBody': 'Sign in to see the actual runtime, model, billing basis and available evaluation stages. Model keys stay on the server.',
    'login.formTitle': 'Sign in to your workspace',
    'login.formDesc': 'Each account has its own sessions and files. Administrators review feedback and evaluation evidence.',
    'login.account': 'Account',
    'login.password': 'Password',
    'login.submit': 'Open workbench',
    'nav.feedbackRegression': 'Feedback & regression',
    'nav.signOut': 'Sign out',
    'tabs.workbench': 'Workbench',
    'tabs.diagnostics': 'Diagnostics',
    'tabs.evaluation': 'Evaluation',
    'work.sessionsHeading': 'Your sessions',
    'work.newSession': 'New session',
    'work.sessionsSubtitle': 'A separate workspace for your work.',
    'work.searchSessions': 'Search sessions',
    'work.searchPlaceholder': 'Find a session…',
    'work.runtimeUsage': 'RUNTIME & USAGE',
    'work.eyebrow': 'AGENT WORKBENCH',
    'work.startSession': 'Start with a session',
    'work.emptyTitle': 'Follow one scenario, from draft to delivery.',
    'work.emptyDesc': 'The included fixture drafts an outline, pauses for your review, then writes the final artifact. Keep the prefilled demo prompt; unknown requests fail with REPLAY_TAPE_MISSING.',
    'work.recoveryTitle': 'Review before retrying.',
    'work.retryTask': 'Retry task',
    'work.cancelTask': 'Cancel task',
    'work.reviewTitle': 'Your review comes next.',
    'work.reviewDesc': 'The machine step has ended. Human waiting is separate from execution time.',
    'work.revisionLabel': 'Revision instructions',
    'work.revisionPlaceholder': 'What would make this outline more useful?',
    'work.confirmFinish': 'Confirm & finish',
    'work.confirmContinue': 'Confirm & continue',
    'work.reviseOutline': 'Revise outline',
    'work.reviseStep': 'Revise {step}',
    'work.feedbackTitle': 'Did this result help?',
    'work.feedbackDesc': 'Negative feedback creates one review item for this workflow step.',
    'work.feedbackLabel': 'Feedback details',
    'work.feedbackPlaceholder': 'A short reason helps the next reviewer',
    'work.feedbackUp': 'Useful',
    'work.feedbackDown': 'Report a problem',
    'work.promptLabel': 'Task instructions',
    'work.promptPlaceholder': 'Draft a short project brief with goals, constraints, and acceptance checks…',
    'work.exampleRef': 'Example reference',
    'work.upload': 'Upload',
    'work.runTask': 'Run task',
    'work.noSessions': 'No sessions yet. Use + to start.',
    'work.stepOutline': 'Outline & review',
    'work.stepFinal': 'Final artifact',
    'status.ready': 'Ready',
    'status.running': 'Running',
    'status.queued': 'Queued',
    'status.waiting': 'Waiting for review',
    'status.completed': 'Completed',
    'status.cancelled': 'Cancelled',
    'status.failed': 'Failed',
    'status.unconfirmed': 'Needs confirmation',
    'status.needsReview': 'Needs review',
    'artifacts.heading': 'Artifacts',
    'artifacts.subtitle': 'Created files, with content-bound hashes.',
    'artifacts.areaLabel': 'Workspace area',
    'artifacts.rootOutputs': 'outputs/ — delivered files',
    'artifacts.rootDrafts': 'drafts/ — intermediate work',
    'artifacts.rootInputs': 'inputs/uploads/ — read-only references',
    'artifacts.download': 'Download',
    'artifacts.securePreview': 'Secure preview',
    'artifacts.adopt': 'Adopt artifact',
    'artifacts.closePreview': 'Close preview',
    'artifacts.honestyTitle': "What you're seeing",
    'artifacts.empty': 'The final file appears here after confirmation.',
    'diag.eyebrow': 'TRACE DIAGNOSTICS',
    'diag.heading': 'Find the first failure.',
    'diag.subtitle': 'Machine time, tool payload and reasoning availability from your selected session.',
    'diag.refreshTraces': 'Refresh traces',
    'diag.chooseTrace': 'Choose a trace',
    'diag.summaryNote': 'A summary is never presented as raw reasoning.',
    'diag.noTraces': 'No recorded traces in this session.',
    'diag.selectSession': 'Select a session from the workbench first.',
    'diag.needTrace': 'A recorded trace is needed to inspect execution.',
    'diag.waterfallHeading': 'Execution waterfall',
    'diag.waterfallDesc': 'Recorded spans, grouped by parent. Select a row to inspect its reported payload.',
    'diag.fromStart': 'From first recorded start',
    'diag.rangeUnavailable': 'Time range unavailable',
    'diag.durationUnavailable': 'Duration unavailable',
    'diag.contextBloat': '>16KB Context Bloat',
    'diag.truncatedOutput': 'Truncated output',
    'diag.reportedInput': 'Reported input',
    'diag.reportedOutput': 'Reported output',
    'diag.reportedAttrs': 'Reported attributes',
    'diag.noChild': 'No child payload was retained for this trace.',
    'diag.capNote': 'A reported summary is not original raw reasoning. Display is capped at 16,384 characters.',
    'review.eyebrow': 'FEEDBACK → REGRESSION',
    'review.heading': 'Give a failure a useful next step.',
    'review.subtitle': 'A reviewer-approved assertion makes the lesson executable.',
    'review.refreshQueue': 'Refresh queue',
    'review.queueHeading': 'Review queue',
    'review.sortLabel': 'Queue sort',
    'review.sortPriority': 'Priority',
    'review.sortFifo': 'Oldest first',
    'review.saturationLegend': 'Taxonomy saturation change',
    'review.addedNewCategory': 'Added new failure category (resets saturation streak)',
    'review.modifiedCategoryBoundary': 'Modified category boundary (resets saturation streak)',
    'review.feedbackSavedQueued': 'Feedback saved. One review item is queued.',
    'review.feedbackSaved': 'Feedback saved.',
    'review.artifactAdopted': 'Artifact adopted. Edit distance: {distance} · {method}.',
    'review.methodNotSupplied': 'method not supplied',
    'review.exportDownloaded': 'Executable dataset downloaded with server provenance.',
    'review.calibrationSaved': 'Calibration case saved with a human binary verdict and rubric.',
    'review.regressionSaved': 'Regression case saved with an executable L1 assertion.',
    'review.revisionRequired': 'Add revision instructions before revising.',
    'review.verdictRequired': 'Choose a binary verdict.',
    'review.primaryFailureRequired': 'Choose one first failure.',
    'review.rubricRequired': 'A rubric ID, version and instruction are required.',
    'review.assertionRequired': 'Add a required phrase, excluded phrase, or required skill to make this regression specific.',
    'review.noteEyebrow': "REVIEWER'S NOTE",
    'review.selectItem': 'Select a review item',
    'review.modeLabel': 'Review mode',
    'review.modeBlind': 'Blind exploration — taxonomy hidden',
    'review.modeConvergent': 'Convergent review — first failure',
    'review.verdictLegend': 'Binary verdict',
    'review.verdictFail': 'Fail — needs a correction',
    'review.verdictPass': 'Pass — meets the review rule',
    'review.taxonomyLegend': 'First failure — choose exactly one',
    'review.f1': 'F1 · Missing or polluted context',
    'review.f2': 'F2 · Tool/required-skill contract',
    'review.f3': 'F3 · Rules or confirmation boundary',
    'review.f4': 'F4 · Lost state or revision',
    'review.f5': 'F5 · Reasoning with complete inputs',
    'review.secondaryTags': 'Secondary tags',
    'review.secondaryTagsPlaceholder': 'Optional comma-separated tags',
    'review.openNote': 'Open review note',
    'review.openNotePlaceholder': 'Describe the first failure in plain language.',
    'review.correctedOutput': 'Corrected output',
    'review.correctedOutputPlaceholder': 'One reasonable corrected answer, not the only valid wording.',
    'review.destination': 'Destination',
    'review.destRegression': 'Executable regression dataset',
    'review.destCalibration': 'Human-reviewed judge calibration',
    'review.rubricHeading': 'Binary judge rubric',
    'review.rubricId': 'Rubric ID',
    'review.rubricVersion': 'Rubric version',
    'review.rubricInstruction': 'Rubric instruction',
    'review.rubricInstructionPlaceholder': 'One binary rule and what evidence supports Pass or Fail.',
    'review.l1Heading': 'Executable L1 assertion',
    'review.l1Desc': 'Keep the rule specific enough to catch the failure and flexible enough to accept another good answer.',
    'review.mustInclude': 'Output must include',
    'review.mustIncludePlaceholder': 'A required phrase or section',
    'review.mustExclude': 'Output must exclude',
    'review.mustExcludePlaceholder': 'An incorrect or forbidden phrase',
    'review.mustReadSkill': 'Required skill',
    'review.mustReadSkillPlaceholder': 'Optional exact skill name',
    'review.expectedTerminal': 'Expected terminal status:',
    'review.saveRegression': 'Save regression case',
    'review.saveCalibration': 'Save calibration case',
    'review.datasetsHeading': 'Reviewed datasets',
    'review.exportDataset': 'Export reviewed dataset',
    'review.datasetsDesc': 'Saved cases and committed repository assertions are different evidence.',
    'review.emptyQueue': 'No feedback items yet. Report a problem from a completed task.',
    'review.emptyDataset': 'Reviewed assertions will appear here.',
    'review.reviewedItem': 'Reviewed feedback',
    'review.pendingItem': 'Feedback needs a review',
    'triage.saturationHeading': 'Theoretical saturation',
    'triage.converging': 'Converging',
    'triage.saturated': 'SATURATED',
    'triage.streakProgress': 'Convergent streak: {streak} / {target} · Base: {base} / {minBase}',
    'triage.tier1': 'Tier 1 · Known L1 errors',
    'triage.tier2': 'Tier 2 · Anomaly funnel',
    'triage.tier3': 'Tier 3 · Green audit',
    'triage.tier1Auto': 'Auto-filtered engineering failures',
    'triage.tier2Detail': '{pending} pending · {annotated} annotated',
    'triage.sampleGreen': 'Sample Green',
    'triage.sampledMsg': 'Sampled {sampled} green session(s) ({eligible} eligible, {already} already queued).',
    'tdd.verifyBtn': 'Verify Red→Green TDD',
    'tdd.verifying': 'Verifying Red→Green…',
    'tdd.verified': 'verified_red_green · Red→Green verified',
    'tdd.redFailed': 'failed_tdd · Red failed (assertion already passes badcase)',
    'tdd.greenFailed': 'failed_tdd · Green failed (assertion rejected corrected output)',
    'tdd.failed': 'failed_tdd · TDD check failed',
    'tdd.unverified': 'unverified · Not TDD verified',
    'eval.eyebrow': 'EVALUATION',
    'eval.heading': 'Inspect the evidence.',
    'eval.subtitle': 'Evaluation runs and delivery counts come from the server.',
    'eval.refreshBtn': 'Refresh evidence',
    'eval.gatesHeading': 'Evaluation gates',
    'eval.paretoHeading': 'Pareto evidence',
    'eval.flywheelHeading': 'Flywheel & outbox',
    'eval.runStage': 'Run {stage}',
    'eval.running': 'A server run is already in progress.',
    'eval.available': 'Available from the configured harness.',
    'eval.noRuns': 'No evaluation has run yet. Available stages can be started above.',
    'eval.colStage': 'Stage / ID',
    'eval.colStatus': 'Status / source',
    'eval.colSamples': 'Samples',
    'eval.colPassed': 'Passed',
    'eval.colFailed': 'Failed',
    'eval.paretoColCandidate': 'Candidate',
    'eval.paretoColAccuracy': 'Accuracy',
    'eval.paretoColCoverage': 'Coverage',
    'eval.paretoColP95': 'P95',
    'eval.paretoColCost': 'Cost basis',
    'eval.paretoUnavailable': 'Pareto unavailable: {reason}',
    'eval.flywheelEmpty': 'No flywheel counters have been supplied.',
    'rollout.heading': 'Rollout & A/B adoption',
    'rollout.policyHeading': 'Rollout policy',
    'rollout.modeLabel': 'Mode',
    'rollout.weightLabel': 'Canary weight (%)',
    'rollout.experimentLabel': 'Experiment ID',
    'rollout.stableLabel': 'Stable version',
    'rollout.canaryLabel': 'Canary version',
    'rollout.saveBtn': 'Save rollout policy',
    'rollout.haltBtn': 'Emergency Rollback',
    'rollout.factMode': 'Mode',
    'rollout.factWeight': 'Canary weight',
    'rollout.factEpoch': 'Rollback epoch',
    'rollout.factCohort': 'Cohort (stable / canary / whitelist)',
    'rollout.factGuardrails': 'Guardrails',
    'rollout.saved': 'Rollout policy saved ({mode}, canary {weight}%).',
    'rollout.halted': 'Emergency rollback halted canary · rollbackEpoch {epoch} · {elapsed}',
    'ab.heading': 'A/B cohort evidence',
    'ab.simulateBtn': 'Simulate A/B Cohort',
    'ab.liveStatus': 'Live A/B status: {status} ({reasons})',
    'ab.honestyBadge': 'fixture-analysis-only (canPromote: false) — synthetic cohort, cannot promote',
    'ab.pValue': 'Cluster-permutation pValue',
    'ab.difference': 'User-level lift',
    'ab.significant': 'Significant (p < 0.05)',
    'ab.wilson': 'Wilson 95% CI',
    'ab.roi': 'True Token ROI',
    'ab.usersTasks': 'Users / Tasks',
    'ab.costPerAdopted': 'Cost / Adopted',
    'footer.left': 'Eval Trace · Agent workbench',
    'footer.right': 'Inspect the work. Keep the lesson.',
  },
  zh: {
    'login.eyebrow': '一个小闭环，一份可见证据。',
    'login.headline': '从初稿开始，让下一次运行更可靠。',
    'login.subcopy': '审核 Agent 产物，定位首个失效点，把有效修正沉淀为可重复执行的回归断言。',
    'login.noteTitle': '统一工作台，真实证据口径。',
    'login.noteBody': '登录后可查看真实运行模式、模型路由、计费口径与可用评测阶段。模型密钥始终保留在服务端。',
    'login.formTitle': '登录工作区',
    'login.formDesc': '各账号拥有独立会话与工作区文件。管理员可审核反馈并查看评测与灰度证据。',
    'login.account': '账号',
    'login.password': '密码',
    'login.submit': '进入工作台',
    'nav.feedbackRegression': '反馈与回归',
    'nav.signOut': '退出登录',
    'tabs.workbench': '工作台',
    'tabs.diagnostics': '诊断与标注',
    'tabs.evaluation': '评测与灰度',
    'work.sessionsHeading': '会话列表',
    'work.newSession': '新建会话',
    'work.sessionsSubtitle': '按账号隔离的独立工作区。',
    'work.searchSessions': '搜索会话',
    'work.searchPlaceholder': '搜索会话名称…',
    'work.runtimeUsage': '运行态与用量',
    'work.eyebrow': 'AGENT 工作台',
    'work.startSession': '从新建会话开始',
    'work.emptyTitle': '跟随单个场景，完成从草稿到终稿交付。',
    'work.emptyDesc': '内置回放夹具会先生成大纲并暂停等待人工审核，确认后生成最终交付物。保留预填示例指令；未知请求会诚实返回 REPLAY_TAPE_MISSING。',
    'work.recoveryTitle': '重试前请先核查。',
    'work.retryTask': '重试任务',
    'work.cancelTask': '取消任务',
    'work.reviewTitle': '等待你的人工审核',
    'work.reviewDesc': '机器执行步骤已结束，人工等待耗时与机器耗时分开记录。',
    'work.revisionLabel': '修订说明',
    'work.revisionPlaceholder': '填写对当前大纲的修改要求…',
    'work.confirmFinish': '确认并生成终稿',
    'work.confirmContinue': '确认并继续',
    'work.reviseOutline': '修订大纲',
    'work.reviseStep': '修订 {step}',
    'work.feedbackTitle': '这次结果有帮助吗？',
    'work.feedbackDesc': '负向反馈会为当前工作流步骤生成一条去重后的待审记录。',
    'work.feedbackLabel': '反馈详情',
    'work.feedbackPlaceholder': '简短说明问题原因，方便评审定位',
    'work.feedbackUp': '有帮助',
    'work.feedbackDown': '反馈问题',
    'work.promptLabel': '任务指令',
    'work.promptPlaceholder': '撰写一份包含目标、约束和验收标准的项目简报…',
    'work.exampleRef': '示例参考',
    'work.upload': '上传参考',
    'work.runTask': '运行任务',
    'work.noSessions': '暂无会话，点击 + 创建。',
    'work.stepOutline': '大纲与审核',
    'work.stepFinal': '最终交付物',
    'status.ready': '就绪',
    'status.running': '运行中',
    'status.queued': '排队中',
    'status.waiting': '等待审核',
    'status.completed': '已完成',
    'status.cancelled': '已取消',
    'status.failed': '已失败',
    'status.unconfirmed': '待确认',
    'status.needsReview': '需复核',
    'artifacts.heading': '交付产物',
    'artifacts.subtitle': '已生成文件及内容绑定的 SHA-256 哈希。',
    'artifacts.areaLabel': '工作区目录',
    'artifacts.rootOutputs': 'outputs/ — 最终交付文件',
    'artifacts.rootDrafts': 'drafts/ — 中间草稿',
    'artifacts.rootInputs': 'inputs/uploads/ — 只读参考输入',
    'artifacts.download': '下载',
    'artifacts.securePreview': '安全预览',
    'artifacts.adopt': '采纳产物',
    'artifacts.closePreview': '关闭预览',
    'artifacts.honestyTitle': '证据口径说明',
    'artifacts.empty': '确认审核后，最终文件会显示在此处。',
    'diag.eyebrow': '链路诊断',
    'diag.heading': '定位首个失效点。',
    'diag.subtitle': '查看所选会话的五层耗时、工具负载健康度与推理摘要可用性。',
    'diag.refreshTraces': '刷新链路',
    'diag.chooseTrace': '选择一条链路',
    'diag.summaryNote': '系统不会将摘要伪装成原始推理链。',
    'diag.noTraces': '当前会话暂无已记录的链路。',
    'diag.selectSession': '请先在工作台选择一个会话。',
    'diag.needTrace': '需要已记录的链路才能查看执行详情。',
    'diag.waterfallHeading': '执行瀑布图',
    'diag.waterfallDesc': '按父子层级展示已记录 Span，点击任意行查看上报负载。',
    'diag.fromStart': '相对首个记录起点',
    'diag.rangeUnavailable': '时间范围不可用',
    'diag.durationUnavailable': '耗时不可用',
    'diag.contextBloat': '上下文膨胀 >16KB',
    'diag.truncatedOutput': '输出已截断',
    'diag.reportedInput': '上报输入',
    'diag.reportedOutput': '上报输出',
    'diag.reportedAttrs': '上报属性',
    'diag.noChild': '该链路未保留子 Span 负载。',
    'diag.capNote': '上报摘要不等于原始推理链；页面展示截断上限为 16,384 字符。',
    'review.eyebrow': '反馈 → 回归沉淀',
    'review.heading': '把失效转化为可执行回归。',
    'review.subtitle': '经评审确认的断言可进入自动化回归门禁。',
    'review.refreshQueue': '刷新队列',
    'review.queueHeading': '待审队列',
    'review.sortLabel': '队列排序',
    'review.sortPriority': '优先级排序',
    'review.sortFifo': '按时间先后',
    'review.saturationLegend': '分类法饱和度变更',
    'review.addedNewCategory': '新增了失效类别（将重置连续零新增计数）',
    'review.modifiedCategoryBoundary': '调整了现有类别边界（将重置连续零新增计数）',
    'review.feedbackSavedQueued': '反馈已保存，已生成一条待审记录。',
    'review.feedbackSaved': '反馈已保存。',
    'review.artifactAdopted': '产物已采纳。编辑距离：{distance} · {method}。',
    'review.methodNotSupplied': '未提供计算方式',
    'review.exportDownloaded': '已下载带服务端溯源的可执行数据集。',
    'review.calibrationSaved': '校准用例已保存（含人工二元判定与裁判量表）。',
    'review.regressionSaved': '回归用例已保存（含可执行 L1 断言）。',
    'review.revisionRequired': '提交修订前请先填写修订说明。',
    'review.verdictRequired': '请选择二元判定结果。',
    'review.primaryFailureRequired': '请选择一个首个失效归因。',
    'review.rubricRequired': '请完整填写量表 ID、版本与判定指令。',
    'review.assertionRequired': '请至少填写一个必需短语、排除短语或必读技能以构成具体回归断言。',
    'review.noteEyebrow': '评审记录',
    'review.selectItem': '请选择一条待审记录',
    'review.modeLabel': '评审模式',
    'review.modeBlind': '盲审探索 — 隐藏分类法',
    'review.modeConvergent': '收敛评审 — 定位首个失效归因',
    'review.verdictLegend': '二元判定',
    'review.verdictFail': '不通过 — 需要修正',
    'review.verdictPass': '通过 — 符合评审规则',
    'review.taxonomyLegend': '首个失效归因（单选）',
    'review.f1': 'F1 · 上下文缺失或污染',
    'review.f2': 'F2 · 工具或必读技能契约违背',
    'review.f3': 'F3 · 规则或人工确认边界违背',
    'review.f4': 'F4 · 状态或修订丢失',
    'review.f5': 'F5 · 输入完整但推理失误',
    'review.secondaryTags': '次级标签',
    'review.secondaryTagsPlaceholder': '可选，用英文逗号分隔',
    'review.openNote': '开放评审笔记',
    'review.openNotePlaceholder': '用清晰直白的语言描述首个失效点。',
    'review.correctedOutput': '参考修正输出',
    'review.correctedOutputPlaceholder': '给出一个合理的修正答案（并非唯一措辞）。',
    'review.destination': '目标数据集',
    'review.destRegression': '可执行回归数据集 (L1)',
    'review.destCalibration': '人工裁判校准数据集 (L2)',
    'review.rubricHeading': '二元裁判量表',
    'review.rubricId': '量表 ID',
    'review.rubricVersion': '量表版本',
    'review.rubricInstruction': '量表判定指令',
    'review.rubricInstructionPlaceholder': '明确单条二元判定规则及通过/不通过依据。',
    'review.l1Heading': '可执行 L1 断言',
    'review.l1Desc': '规则应足够具体以拦截本次失效，同时保留对其他合理表述的包容度。',
    'review.mustInclude': '输出必须包含',
    'review.mustIncludePlaceholder': '必需短语或章节标题',
    'review.mustExclude': '输出必须排除',
    'review.mustExcludePlaceholder': '错误或禁用表述',
    'review.mustReadSkill': '必读技能名',
    'review.mustReadSkillPlaceholder': '可选，精确技能 ID',
    'review.expectedTerminal': '期望终态：',
    'review.saveRegression': '保存回归用例',
    'review.saveCalibration': '保存校准用例',
    'review.datasetsHeading': '已评审数据集',
    'review.exportDataset': '导出已评审数据集',
    'review.datasetsDesc': '已保存评审用例与仓库已提交回归断言分属不同证据来源。',
    'review.emptyQueue': '暂无待审反馈，可从已完成任务提交问题反馈。',
    'review.emptyDataset': '已保存的断言用例会展示在这里。',
    'review.reviewedItem': '已评审反馈',
    'review.pendingItem': '待评审反馈',
    'triage.saturationHeading': '理论饱和度进度',
    'triage.converging': '收敛中',
    'triage.saturated': '已达理论饱和',
    'triage.streakProgress': '连续零新增收敛：{streak} / {target} · 基数：{base} / {minBase}',
    'triage.tier1': 'Tier 1 · 已知 L1 工程错误',
    'triage.tier2': 'Tier 2 · 隐式与反馈异常聚类',
    'triage.tier3': 'Tier 3 · 成功基线抽检',
    'triage.tier1Auto': '已自动过滤，不进入人工队列',
    'triage.tier2Detail': '{pending} 待审 · {annotated} 已标',
    'triage.sampleGreen': '抽检成功会话',
    'triage.sampledMsg': '已抽检 {sampled} 条成功会话（符合条件 {eligible} 条，已在队列 {already} 条）。',
    'tdd.verifyBtn': '一键红绿 TDD 校验',
    'tdd.verifying': '正在校验红绿 TDD…',
    'tdd.verified': 'verified_red_green · 红绿 TDD 已通过',
    'tdd.redFailed': 'failed_tdd · 红灯未捕获失效（断言过宽）',
    'tdd.greenFailed': 'failed_tdd · 绿灯未通过（断言拒绝修正输出）',
    'tdd.failed': 'failed_tdd · TDD 校验未通过',
    'tdd.unverified': 'unverified · 待 TDD 校验',
    'eval.eyebrow': '评测与灰度',
    'eval.heading': '核查评测与发布证据。',
    'eval.subtitle': '所有评测运行记录、帕累托前沿与灰度状态均直接来自服务端。',
    'eval.refreshBtn': '刷新证据',
    'eval.gatesHeading': '评测闸门',
    'eval.paretoHeading': 'Pareto 前沿证据',
    'eval.flywheelHeading': '飞轮与投递统计',
    'eval.runStage': '运行 {stage}',
    'eval.running': '服务端已有正在执行的评测任务。',
    'eval.available': '当前配置夹具可直接执行。',
    'eval.noRuns': '尚未运行评测，可在上方启动可用阶段。',
    'eval.colStage': '阶段 / ID',
    'eval.colStatus': '状态 / 来源',
    'eval.colSamples': '样本数',
    'eval.colPassed': '通过',
    'eval.colFailed': '失败',
    'eval.paretoColCandidate': '候选版本',
    'eval.paretoColAccuracy': '准确率',
    'eval.paretoColCoverage': '覆盖率',
    'eval.paretoColP95': 'P95 时延',
    'eval.paretoColCost': '有效成本',
    'eval.paretoUnavailable': 'Pareto 前沿暂不可用：{reason}',
    'eval.flywheelEmpty': '服务端暂未上报飞轮计数。',
    'rollout.heading': '灰度发布与 A/B 采纳',
    'rollout.policyHeading': '灰度策略配置',
    'rollout.modeLabel': '发布模式',
    'rollout.weightLabel': '灰度权重 (%)',
    'rollout.experimentLabel': '实验 ID',
    'rollout.stableLabel': '稳定版本',
    'rollout.canaryLabel': '灰度版本',
    'rollout.saveBtn': '保存灰度策略',
    'rollout.haltBtn': '紧急回滚',
    'rollout.factMode': '当前模式',
    'rollout.factWeight': '灰度权重',
    'rollout.factEpoch': '回滚纪元 (rollbackEpoch)',
    'rollout.factCohort': '队列分布（稳定 / 灰度 / 白名单排除）',
    'rollout.factGuardrails': '护栏状态',
    'rollout.saved': '灰度策略已保存（{mode}，灰度 {weight}%）。',
    'rollout.halted': '已执行紧急回滚 · rollbackEpoch {epoch} · {elapsed}',
    'ab.heading': 'A/B 队列统计证据',
    'ab.simulateBtn': '模拟 A/B 队列',
    'ab.liveStatus': '线上 A/B 状态：{status}（{reasons}）',
    'ab.honestyBadge': '仅夹具分析 · fixture-analysis-only (canPromote: false) — 严禁用于晋升发布',
    'ab.pValue': '用户聚类置换检验 pValue',
    'ab.difference': '用户级采纳率差值',
    'ab.significant': '统计显著 (p < 0.05)',
    'ab.wilson': 'Wilson 95% 置信区间',
    'ab.roi': 'True Token ROI',
    'ab.usersTasks': '用户数 / 任务数',
    'ab.costPerAdopted': '单次采纳成本',
    'footer.left': 'Eval Trace · Agent 工作台',
    'footer.right': '审视每一次输出，沉淀可复用的经验。',
  },
};

export function createI18n(storageKey = 'eval_trace_lang') {
  let lang = 'en';
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'zh' || saved === 'en') lang = saved;
  }
  const listeners = new Set();
  function t(key, vars = null) {
    let text = I18N[lang]?.[key] ?? I18N.en[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
    }
    return text;
  }
  function applyStatic(root = typeof document !== 'undefined' ? document : null) {
    if (!root) return;
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    }
    for (const node of root.querySelectorAll('[data-i18n]')) {
      const key = node.getAttribute('data-i18n');
      if (key) node.textContent = t(key);
    }
    for (const node of root.querySelectorAll('[data-i18n-placeholder]')) {
      const key = node.getAttribute('data-i18n-placeholder');
      if (key) node.setAttribute('placeholder', t(key));
    }
    for (const node of root.querySelectorAll('[data-i18n-aria]')) {
      const key = node.getAttribute('data-i18n-aria');
      if (key) node.setAttribute('aria-label', t(key));
    }
    for (const node of root.querySelectorAll('[data-i18n-title]')) {
      const key = node.getAttribute('data-i18n-title');
      if (key) node.setAttribute('title', t(key));
    }
    const toggle = typeof document !== 'undefined' ? document.getElementById('lang-toggle') : null;
    if (toggle) toggle.setAttribute('aria-pressed', String(lang === 'zh'));
  }
  function setLang(next) {
    lang = next === 'zh' ? 'zh' : 'en';
    if (typeof localStorage !== 'undefined') localStorage.setItem(storageKey, lang);
    applyStatic();
    for (const fn of listeners) fn(lang);
  }
  function toggle() { setLang(lang === 'zh' ? 'en' : 'zh'); }
  function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  return { getLang: () => lang, setLang, toggle, t, applyStatic, onChange };
}

export function spanTimeline(spans) {
  const time = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const nodes = spans.map((span, index) => {
    const valid = time(span.startMs) && time(span.endMs) && span.endMs >= span.startMs;
    return { span, index, valid, durationMs: valid ? span.endMs - span.startMs : null, parent: null, note: valid ? '' : 'Timing unavailable or invalid' };
  });
  const byId = new Map();
  for (const node of nodes) if (typeof node.span.spanId === 'string') byId.set(node.span.spanId, [...(byId.get(node.span.spanId) || []), node]);
  for (const node of nodes) {
    if (!node.span.parentSpanId) continue;
    const matches = byId.get(node.span.parentSpanId) || [];
    if (matches.length === 1 && matches[0] !== node) node.parent = matches[0];
    else node.note = [node.note, matches[0] === node ? 'Cyclic parent' : matches.length > 1 ? 'Parent ambiguous' : 'Parent not retained'].filter(Boolean).join(' · ');
  }
  // Break a cycle before walking. No hierarchy is inferred from timestamps.
  for (const node of nodes) {
    const visited = new Set([node]); let ancestor = node.parent;
    while (ancestor && !visited.has(ancestor)) { visited.add(ancestor); ancestor = ancestor.parent; }
    if (ancestor) { node.parent = null; node.note = [node.note, 'Cyclic parent'].filter(Boolean).join(' · '); }
  }
  const valid = nodes.filter((node) => node.valid), startMs = valid.length ? Math.min(...valid.map((node) => node.span.startMs)) : null;
  const endMs = valid.length ? Math.max(...valid.map((node) => node.span.endMs)) : null;
  const extentMs = startMs === null ? null : endMs - startMs;
  const order = (a, b) => (time(a.span.startMs) ? a.span.startMs : Infinity) - (time(b.span.startMs) ? b.span.startMs : Infinity) || a.index - b.index;
  const children = new Map();
  for (const node of nodes) children.set(node.parent, [...(children.get(node.parent) || []), node]);
  const rows = [];
  function visit(parent, depth) {
    for (const node of (children.get(parent) || []).sort(order)) {
      const outside = node.valid && node.parent?.valid && (node.span.startMs < node.parent.span.startMs || node.span.endMs > node.parent.span.endMs);
      rows.push({ ...node, depth, parent: node.parent?.span || null,
        note: [node.note, outside ? 'Outside parent interval' : ''].filter(Boolean).join(' · '),
        offsetMs: node.valid ? node.span.startMs - startMs : null,
        leftPercent: node.valid ? extentMs ? (node.span.startMs - startMs) / extentMs * 100 : 0 : null,
        widthPercent: node.valid ? extentMs ? node.durationMs / extentMs * 100 : 0 : null });
      visit(node, depth + 1);
    }
  }
  visit(null, 0);
  return { rows, startMs, endMs, extentMs };
}

const CONTEXT_BLOAT_BYTES = 16384;
function byteLengthOf(value) {
  if (value === null || value === undefined) return 0;
  const str = typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return ''; } })();
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(str).length : str.length;
}
function inspectSpanHealth(span) {
  const attrs = span?.attributes || {};
  const payload = attrs['tool.payload_bytes'];
  const fed = attrs['tool.fed_bytes'];
  const inputVal = attrs['langfuse.observation.input'] ?? attrs['tool.raw_arguments'];
  const outputVal = attrs['langfuse.observation.output'];
  const inputBytes = byteLengthOf(inputVal);
  const outputBytes = byteLengthOf(outputVal);
  const finish = attrs['gen_ai.response.finish_reasons'];
  const lengthTruncated = finish === 'length' || (Array.isArray(finish) && finish.includes('length'));
  const outputTruncated = lengthTruncated
    || attrs['payload.truncated'] === true
    || attrs['tool.truncated'] === true
    || (typeof payload === 'number' && typeof fed === 'number' && payload > fed)
    || (typeof outputVal === 'string' && outputVal.includes('[TRUNCATED'));
  const bloated = (typeof payload === 'number' && payload > CONTEXT_BLOAT_BYTES)
    || (typeof fed === 'number' && fed > CONTEXT_BLOAT_BYTES)
    || inputBytes > CONTEXT_BLOAT_BYTES
    || outputBytes > CONTEXT_BLOAT_BYTES;
  const maxBytes = Math.max(typeof payload === 'number' ? payload : 0, typeof fed === 'number' ? fed : 0, inputBytes, outputBytes);
  return { bloated, outputTruncated, payload, fed, inputBytes, outputBytes, maxBytes };
}

export function createConsoleViews({ $, app, api, element, notice, i18n, onContextUpdated = null }) {
  let traces = [], selectedTrace = null, evaluationBusy = false;
  let lastWorkbench = null, lastUsage = null, lastTraceSource = null;
  let lastEvalData = null, lastFlywheelData = null, lastRolloutData = null, lastAbLive = null, lastAbSim = null, lastRollback = null;
  let rolloutFormSynced = false;
  const t = (key, vars) => (i18n ? i18n.t(key, vars) : I18N.en[key] || key);
  const isZh = () => i18n?.getLang() === 'zh';

  const scalar = (value) => value === null || value === undefined ? (isZh() ? '不可用' : 'Unavailable') : typeof value === 'number' ? Number.isFinite(value) ? String(value) : (isZh() ? '不可用' : 'Unavailable') : typeof value === 'boolean' ? (value ? (isZh() ? '是' : 'Yes') : (isZh() ? '否' : 'No')) : String(value);
  const money = (value, currency) => typeof value === 'number' && Number.isFinite(value) && currency ? `${currency} ${value}` : (isZh() ? '不可用' : 'Unavailable');
  const reasons = (value) => Array.isArray(value) && value.length ? value.join(' · ') : (isZh() ? '暂未提供结果。' : 'No result has been supplied.');
  const pct = (value) => typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : scalar(null);
  const jsonText = (value) => JSON.stringify(value, (key, item) => /^(authorization|password|api_key|apiKey|access_token|accessToken|secret|cookie)$/i.test(key) ? '[hidden by viewer]' : typeof item === 'string' ? item.replace(/Bearer\s+[A-Za-z0-9._-]{8,}|\bsk-[A-Za-z0-9_-]{12,}/gi, '[redacted]') : item, 2)?.slice(0, 16384) || 'No payload supplied.';

  function facts(target, entries) {
    const list = element('dl', undefined, 'fact-list');
    for (const [label, value] of entries) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); list.append(row); }
    $(target).replaceChildren(list);
  }
  function empty(target, text) { $(target).replaceChildren(element('p', text, 'empty-message')); }
  function table(target, headings, rows) {
    const wrap = element('div', undefined, 'table-wrap'), tbl = element('table', undefined, 'data-table'), head = element('thead'), hr = element('tr'), body = element('tbody');
    for (const title of headings) { const cell = element('th', title); cell.scope = 'col'; hr.append(cell); } head.append(hr);
    for (const values of rows) { const row = element('tr'); values.forEach((value, index) => { const cell = element('td', scalar(value)); cell.dataset.label = headings[index] || ''; row.append(cell); }); body.append(row); }
    tbl.append(head, body); wrap.append(tbl); $(target).replaceChildren(wrap);
  }
  function reset() {
    traces = []; selectedTrace = null;
    lastWorkbench = null; lastUsage = null; lastTraceSource = null;
    lastEvalData = null; lastFlywheelData = null; lastRolloutData = null; lastAbLive = null; lastAbSim = null; lastRollback = null;
    rolloutFormSynced = false;
    for (const id of ['runtime-facts', 'usage-facts', 'model-routing', 'trace-list', 'eval-runs', 'eval-stage-controls', 'flywheel-facts', 'pareto-evidence', 'rollout-facts', 'ab-sim-result']) $(id)?.replaceChildren();
    if ($('rollout-result')) { $('rollout-result').textContent = ''; $('rollout-result').className = 'small'; }
    if ($('ab-live-status')) $('ab-live-status').textContent = '';
    if ($('pareto-source')) $('pareto-source').textContent = scalar(null);
    if ($('rollout-mode-badge')) $('rollout-mode-badge').textContent = 'off';
    $('signed-preview-panel').hidden = true; $('preview-frame').removeAttribute('src');
  }
  function renderContext(workbench, usage = {}) {
    lastWorkbench = workbench; lastUsage = usage;
    app.context = workbench;
    const runtime = workbench.runtime || {}, budget = workbench.budget || {}, total = usage.total || {};
    const replay = workbench.mode === 'replay';
    $('mode-label').textContent = replay
      ? (isZh() ? '确定性回放 · deterministic replay' : 'Deterministic replay')
      : workbench.mode === 'native' ? (isZh() ? 'Native SDK 原生模式' : 'Native SDK') : scalar(workbench.mode);
    $('sidebar-mode').textContent = replay ? (isZh() ? '回放模式' : 'REPLAY MODE') : (isZh() ? '运行模式' : 'RUNTIME MODE');
    $('sidebar-evidence').textContent = replay
      ? (isZh() ? '协议夹具提供可复现的确定性契约结果。' : 'Protocol fixtures provide repeatable contract results.')
      : (isZh() ? '模型、隔离态与计费口径均由服务端如实上报。' : 'Model, isolation and billing state are reported by the server.');
    $('demo-hint').textContent = replay
      ? (isZh() ? '固定回放场景。修改指令需匹配已有磁带，否则诚实报错。' : 'Fixed replay scenario. Editing the prompt requires a matching tape.')
      : app.health?.mode === 'external'
        ? (isZh() ? '由配置的外部 Agent 执行当前任务，服务端权限与预算生效。' : 'The configured external agent executes this task. Server permissions and budgets apply.')
        : (isZh() ? '由配置的 Native SDK 执行当前任务，服务端权限与预算生效。' : 'The configured native SDK executes this task. Server permissions and budgets apply.');
    $('evidence-note').textContent = replay
      ? (isZh() ? '持久化协议夹具。Token 元数据不代表真实账单或线上质量分。' : 'Persisted protocol fixtures. Token metadata is not a live bill or a production quality score.')
      : (isZh() ? '现金花费、标价成本与渠道额度分开记录，订阅额度可能未知。' : 'Cash cost, list cost and provider allowance are separate. Subscription allocation can remain unknown.');
    $('demo-reference').hidden = !replay;
    $('upload').accept = '.md,.txt';
    facts('runtime-facts', [
      [isZh() ? '模式' : 'Mode', workbench.mode],
      [isZh() ? '存储' : 'Storage', workbench.storageMode],
      [isZh() ? '活跃账号 / 并发上限' : 'Active owners / limit', runtime.activeOwners !== undefined && runtime.limit !== undefined ? `${runtime.activeOwners} / ${runtime.limit}` : runtime.activeOwners],
      [isZh() ? '运行隔离' : 'Isolation', runtime.isolation],
    ]);
    facts('usage-facts', [
      [isZh() ? '输入 Token' : 'Input tokens', budget.inputTokens ?? total.inputTokens],
      [isZh() ? '输出 Token' : 'Output tokens', budget.outputTokens ?? total.outputTokens],
      [isZh() ? 'Token 限额' : 'Token limit', budget.limitTokens],
      [isZh() ? '预算占比' : 'Budget percent', budget.percent === null || budget.percent === undefined ? null : `${budget.percent}%`],
      [isZh() ? '估算费用' : 'Estimated cost', money(budget.cashCost ?? total.estimatedCost, budget.currency || total.currency)],
      [isZh() ? '费用来源' : 'Cost source', budget.cashCostSource || budget.source || total.source],
    ]);
    $('model-routing').replaceChildren(
      element('span', `${isZh() ? '模型' : 'Model'}: ${scalar(workbench.selectedModel)}`),
      element('span', `${isZh() ? '路由' : 'Route'}: ${scalar(workbench.modelSource)}`),
      element('span', `Agent: ${scalar(workbench.agent?.version)}`),
    );
    if (workbench.agent?.hash) { const hash = element('span', `Hash: ${workbench.agent.hash.slice(0, 12)}`); hash.title = workbench.agent.hash; $('model-routing').append(hash); }
    $('budget-alert').hidden = !(budget.exceeded || budget.downgraded);
    $('budget-alert').textContent = budget.exceeded
      ? (isZh() ? '预算已耗尽。排队中的任务仍会保留，不会静默丢弃。' : 'Budget exhausted. Queued work remains saved; in-flight work is not presented as a new dispatch.')
      : (isZh() ? '已触发预算降级，服务端自动选择低成本路由。' : 'Budget downgrade active. The server selects the lower-cost route.');
    onContextUpdated?.(workbench);
  }
  async function refreshContext() {
    const token = app.token;
    const [workbench, usage] = await Promise.all([api('/workbench'), api('/usage?period=today')]);
    if (app.token !== token) return;
    renderContext(workbench, usage);
  }
  function traceRow(trace) {
    const button = element('button', undefined, `trace-button${trace.traceId === selectedTrace ? ' active' : ''}`); button.type = 'button';
    button.setAttribute('aria-label', `Inspect trace ${trace.traceId}`);
    const stepLabel = Number.isInteger(trace.stepIndex) ? trace.stepIndex + 1 : 'unknown';
    button.append(
      element('strong', `${isZh() ? '步骤' : 'Step'} ${stepLabel} · ${scalar(trace.reasoningMode || 'unavailable')}`),
      element('small', trace.traceId),
      element('small', `${scalar(trace.elapsedMs)} ms ${isZh() ? '执行' : 'execution'} · ${scalar(trace.queueWaitMs)} ms ${isZh() ? '排队' : 'queue'}`),
      element('small', `${isZh() ? '来源' : 'Source'}: ${scalar(trace.source)}`),
    );
    button.addEventListener('click', () => { selectedTrace = trace.traceId; renderTraces(); }); return button;
  }
  function renderTraces() {
    if (lastTraceSource !== null) $('trace-source').textContent = `${isZh() ? '链路来源' : 'Trace source'}: ${scalar(lastTraceSource)}`;
    $('trace-list').replaceChildren(...traces.map(traceRow));
    if (!traces.length) {
      empty('trace-list', app.threadId ? t('diag.noTraces') : t('diag.selectSession'));
      empty('trace-inspector', t('diag.needTrace'));
      return;
    }
    const trace = traces.find((row) => row.traceId === selectedTrace) || traces[0]; selectedTrace = trace.traceId;
    const panel = $('trace-inspector');
    const stepNum = Number.isInteger(trace.stepIndex) ? trace.stepIndex + 1 : 'unknown';
    panel.replaceChildren(element('h2', isZh() ? `步骤 ${stepNum} 执行详情` : `Step ${stepNum} execution`), element('p', `Trace ${trace.traceId}`, 'small muted'));
    const spans = Array.isArray(trace.snapshot?.spans) ? trace.snapshot.spans : [];
    const timeline = spanTimeline(spans), details = new Map();

    // 5-layer timing & token summary across spans
    let toolMs = 0, hasToolMs = false, firstTtft = null;
    let totalIn = 0, totalCached = 0, totalOut = 0, totalReasoning = 0, hasTokens = false;
    let bloatCount = 0, truncCount = 0;
    for (const row of timeline.rows) {
      const attrs = row.span.attributes || {};
      const type = attrs['langfuse.observation.type'] || 'span';
      if (type === 'tool' && typeof row.durationMs === 'number') { toolMs += row.durationMs; hasToolMs = true; }
      if (firstTtft === null && typeof attrs['latency.ttft_ms'] === 'number' && Number.isFinite(attrs['latency.ttft_ms'])) firstTtft = attrs['latency.ttft_ms'];
      for (const [k, add] of [['gen_ai.usage.input_tokens', (v) => { totalIn += v; }], ['gen_ai.usage.cached_input_tokens', (v) => { totalCached += v; }], ['gen_ai.usage.output_tokens', (v) => { totalOut += v; }], ['gen_ai.usage.reasoning_tokens', (v) => { totalReasoning += v; }]]) {
        if (typeof attrs[k] === 'number' && Number.isFinite(attrs[k])) { add(attrs[k]); hasTokens = true; }
      }
      const health = inspectSpanHealth(row.span);
      if (health.bloated) bloatCount++;
      if (health.outputTruncated) truncCount++;
    }
    const strip = element('div', undefined, 'trace-summary-strip');
    strip.append(
      element('span', `${isZh() ? '排队' : 'Queue'}: ${trace.queueWaitMs ?? '—'} ms`),
      element('span', `${isZh() ? '机器执行' : 'Exec'}: ${trace.elapsedMs ?? '—'} ms`),
      element('span', `TTFT: ${firstTtft ?? '—'} ms`),
      element('span', `${isZh() ? '工具耗时' : 'Tools'}: ${hasToolMs ? `${toolMs} ms` : '—'}`),
    );
    if (hasTokens) strip.append(element('span', `Tokens: ${totalIn} in (${totalCached} cached) / ${totalOut} out${totalReasoning ? ` / ${totalReasoning} reason` : ''}`));
    if (bloatCount > 0) strip.append(element('span', `${t('diag.contextBloat')} ×${bloatCount}`, 'badge badge-danger'));
    if (truncCount > 0) strip.append(element('span', `${t('diag.truncatedOutput')} ×${truncCount}`, 'badge badge-warn'));
    panel.append(strip);

    const meta = element('dl', undefined, 'fact-list');
    for (const [label, value] of [
      [isZh() ? '机器执行耗时 (ms)' : 'Machine execution, ms', trace.elapsedMs],
      [isZh() ? '队列等待耗时 (ms)' : 'Queue wait, ms', trace.queueWaitMs],
      [isZh() ? '推理表示方式' : 'Reasoning representation', trace.reasoningMode || 'unavailable'],
      [isZh() ? '快照是否截断' : 'Snapshot truncated', trace.truncated],
      [isZh() ? '来源' : 'Source', trace.source],
    ]) { const row = element('div', undefined, 'fact-row'); row.append(element('dt', label), element('dd', scalar(value))); meta.append(row); }
    panel.append(meta);
    if (trace.links?.length) {
      const links = element('div', undefined, 'button-row');
      for (const link of trace.links) {
        const button = element('button', `${isZh() ? '上一链路' : 'Previous trace'} ${String(link.traceId || '').slice(0, 8)}`, 'button quiet');
        button.type = 'button';
        button.addEventListener('click', () => { if (traces.some((row) => row.traceId === link.traceId)) { selectedTrace = link.traceId; renderTraces(); } else notice(isZh() ? '所关联的历史链路不在当前会话快照中。' : 'That linked trace is not in the loaded session snapshot.'); });
        links.append(button);
      }
      panel.append(links);
    }
    if (!spans.length) panel.append(element('p', t('diag.noChild'), 'empty-message'));
    if (spans.length) {
      const section = element('section', undefined, 'trace-waterfall'); section.setAttribute('aria-label', t('diag.waterfallHeading'));
      section.append(element('h3', t('diag.waterfallHeading')), element('p', t('diag.waterfallDesc'), 'small muted'));
      const axis = element('div', undefined, 'waterfall-axis');
      axis.append(element('span', t('diag.fromStart')), element('span', timeline.extentMs === null ? t('diag.rangeUnavailable') : `0–${timeline.extentMs} ms`)); section.append(axis);
      const list = element('ol', undefined, 'waterfall-list');
      for (const row of timeline.rows) {
        const span = row.span, attrs = span.attributes || {}, type = attrs['langfuse.observation.type'] || 'span';
        const health = inspectSpanHealth(span);
        const item = element('li'), button = element('button', undefined, 'waterfall-row'); button.type = 'button';
        button.dataset.spanIndex = String(row.index); button.setAttribute('aria-controls', `trace-span-${row.index}`); button.setAttribute('aria-pressed', 'false');
        const label = element('span', undefined, 'waterfall-label'); label.style.paddingInlineStart = `${Math.min(row.depth, 6) * 10}px`;
        label.append(
          element('strong', `${type} · ${span.name || 'unnamed'}`),
          element('small', row.durationMs === null ? t('diag.durationUnavailable') : `${row.durationMs} ms · starts +${row.offsetMs} ms`),
        );
        if (span.parentSpanId) label.append(element('small', `${isZh() ? '父节点' : 'Parent'}: ${row.parent?.name || span.parentSpanId}`));
        if (row.note) label.append(element('small', row.note, 'waterfall-warning'));
        const spanIn = attrs['gen_ai.usage.input_tokens'], spanOut = attrs['gen_ai.usage.output_tokens'];
        if (typeof spanIn === 'number' || typeof spanOut === 'number') {
          label.append(element('small', `Tokens: ${spanIn ?? '—'} in / ${spanOut ?? '—'} out`));
        }
        if (health.bloated || health.outputTruncated) {
          const badges = element('span', undefined, 'waterfall-badges');
          if (health.bloated) badges.append(element('span', t('diag.contextBloat'), 'badge badge-danger'));
          if (health.outputTruncated) badges.append(element('span', t('diag.truncatedOutput'), 'badge badge-warn'));
          label.append(badges);
        }
        const track = element('span', undefined, 'waterfall-track'); track.setAttribute('aria-hidden', 'true');
        if (row.valid) {
          const bar = element('span', undefined, `waterfall-bar${row.durationMs === 0 ? ' point' : ''}${span.status === 'ERROR' || health.bloated ? ' error' : ''}`);
          bar.style.left = `${row.leftPercent}%`; bar.style.width = `${row.widthPercent}%`; track.append(bar);
        } else track.append(element('span', isZh() ? '不可用' : 'Unavailable', 'waterfall-unavailable'));
        button.append(label, track); item.append(button); list.append(item);
        button.addEventListener('click', () => {
          for (const other of list.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
          const detail = details.get(row.index); detail.open = true;
          const summary = detail.querySelector('summary'); summary.focus({ preventScroll: true }); detail.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        });
      }
      section.append(list); panel.append(section);
    }
    for (const row of timeline.rows) {
      const span = row.span;
      const attrs = span.attributes || {};
      const health = inspectSpanHealth(span);
      const detail = element('details', undefined, `trace-child${health.bloated || health.outputTruncated ? ' bloated' : ''}`);
      detail.id = `trace-span-${row.index}`; details.set(row.index, detail);
      const type = attrs['langfuse.observation.type'] || 'span';
      const summary = element('summary', `${type} · ${span.name || 'unnamed'} · ${scalar(span.status)}`);
      if (health.bloated) summary.append(document.createTextNode(' '), element('span', t('diag.contextBloat'), 'badge badge-danger'));
      if (health.outputTruncated) summary.append(document.createTextNode(' '), element('span', t('diag.truncatedOutput'), 'badge badge-warn'));
      detail.append(summary);
      const list = element('dl', undefined, 'fact-list');
      const factEntries = [
        [isZh() ? '耗时 (ms)' : 'Duration, ms', row.durationMs],
        ['TTFT, ms', attrs['latency.ttft_ms']],
        [isZh() ? '负载字节' : 'Payload bytes', health.payload ?? (health.maxBytes || null)],
        [isZh() ? '注入字节' : 'Fed bytes', health.fed],
        [isZh() ? '推理模式' : 'Reasoning mode', attrs['gen_ai.reasoning.mode'] || 'unavailable'],
      ];
      if (attrs['gen_ai.usage.input_tokens'] !== undefined) factEntries.push([isZh() ? '输入 Token' : 'Input tokens', attrs['gen_ai.usage.input_tokens']]);
      if (attrs['gen_ai.usage.cached_input_tokens'] !== undefined) factEntries.push([isZh() ? '缓存命中 Token' : 'Cached input tokens', attrs['gen_ai.usage.cached_input_tokens']]);
      if (attrs['gen_ai.usage.output_tokens'] !== undefined) factEntries.push([isZh() ? '输出 Token' : 'Output tokens', attrs['gen_ai.usage.output_tokens']]);
      if (attrs['gen_ai.usage.reasoning_tokens'] !== undefined) factEntries.push([isZh() ? '推理 Token' : 'Reasoning tokens', attrs['gen_ai.usage.reasoning_tokens']]);
      for (const [label, value] of factEntries) { const frow = element('div', undefined, 'fact-row'); frow.append(element('dt', label), element('dd', scalar(value))); list.append(frow); }
      detail.append(list);
      const columns = element('div', undefined, 'context-columns');
      for (const [title, value] of [[t('diag.reportedInput'), attrs['langfuse.observation.input'] ?? attrs['tool.raw_arguments']], [t('diag.reportedOutput'), attrs['langfuse.observation.output']]]) { const column = element('div'); column.append(element('h3', title), element('pre', typeof value === 'string' ? value.slice(0, 16384) : jsonText(value))); columns.append(column); }
      detail.append(columns, element('p', t('diag.capNote'), 'small muted'));
      const raw = element('details', undefined, 'run-detail'); raw.append(element('summary', t('diag.reportedAttrs')), element('pre', jsonText(attrs))); detail.append(raw); panel.append(detail);
    }
  }
  async function refreshTraces() {
    if (!app.threadId) { traces = []; lastTraceSource = null; renderTraces(); return; }
    const thread = app.threadId, token = app.token;
    try {
      const data = await api(`/traces?threadId=${encodeURIComponent(thread)}`);
      if (token !== app.token || thread !== app.threadId) return;
      traces = data.traces || [];
      if (!traces.some((trace) => trace.traceId === selectedTrace)) selectedTrace = traces[0]?.traceId || null;
      lastTraceSource = data.source || traces[0]?.source;
      renderTraces();
    } catch (error) {
      if (token !== app.token) return;
      empty('trace-list', `${isZh() ? '诊断数据不可用' : 'Diagnostics unavailable'}: ${error.message}`);
      empty('trace-inspector', isZh() ? '未生成替代链路。' : 'No substitute trace has been generated.');
    }
  }
  async function queueContext(item) {
    const data = await api(`/admin/queue/${encodeURIComponent(item.queueId || item.id)}`);
    return data.item || data;
  }

  function renderEvaluation(data) {
    lastEvalData = data;
    $('eval-source').textContent = scalar(data.source || data.runs?.at(-1)?.source);
    const runs = data.runs || [], capabilities = data.capabilities || {};
    $('eval-stage-controls').replaceChildren();
    for (const stage of ['L1', 'security', 'L2', 'L3']) {
      const capability = capabilities[stage] || {}, control = element('div', undefined, 'stage-control'), button = element('button', t('eval.runStage', { stage }), 'button secondary'); button.type = 'button';
      const running = runs.some((run) => run.stage === stage && ['queued', 'running'].includes(run.status));
      button.disabled = capability.available !== true || running;
      control.append(button, element('p', running ? t('eval.running') : capability.available === true ? t('eval.available') : reasons(capability.reasonCodes)));
      button.addEventListener('click', async () => { button.disabled = true; try { await api('/admin/evals', { method: 'POST', body: { stage } }); await refreshEvaluation(); } catch (error) { notice(error.message, true); } });
      $('eval-stage-controls').append(control);
    }
    if (!runs.length) empty('eval-runs', t('eval.noRuns'));
    else {
      table('eval-runs', [t('eval.colStage'), t('eval.colStatus'), t('eval.colSamples'), t('eval.colPassed'), t('eval.colFailed')], runs.map((run) => [`${run.stage} · ${run.id}`, `${run.status} · ${scalar(run.source)}`, run.sampleCount, run.passed, run.failed]));
      for (const run of runs) {
        const detail = element('details', undefined, 'run-detail'), cacheHitRate = run.tokenEfficiency?.cacheHitRate;
        detail.append(element('summary', `${isZh() ? '来源与成本明细' : 'Reported provenance and cost'}: ${run.id}`), element('pre', jsonText({
          'Model API calls': run.modelApiCalls ?? 'Unavailable',
          'Native API calls': run.nativeModelApiCalls ?? (run.knownPartialNativeModelApiCalls == null ? 'Unavailable' : `Unavailable; ${run.knownPartialNativeModelApiCalls} observed`),
          'Judge API calls': run.judgeApiCalls ?? 'Unavailable',
          'Cache hit rate': typeof cacheHitRate === 'number' && Number.isFinite(cacheHitRate) ? `${(cacheHitRate * 100).toFixed(1)}%` : 'Unavailable',
          nativeModelApiCallsReasonCodes: run.nativeModelApiCallsReasonCodes || [],
          costBasis: run.costBasis, calibration: run.calibration, versionProvenance: run.versionProvenance, reasonCodes: run.reasonCodes,
        })));
        $('eval-runs').append(detail);
      }
    }
    const paretoPoints = Array.isArray(data.pareto?.candidates) ? data.pareto.candidates : Array.isArray(data.pareto?.points) ? data.pareto.points : null;
    const paretoBadge = $('pareto-source');
    if (data.pareto?.available === true && paretoPoints) {
      const sourceLabel = data.pareto.source === 'live-model' ? 'live-model' : (data.pareto.source || 'fixture-demo');
      if (paretoBadge) {
        paretoBadge.textContent = sourceLabel;
        paretoBadge.className = `source-label ${sourceLabel === 'live-model' ? 'badge-ok' : 'badge-warn'}`;
      }
      table(
        'pareto-evidence',
        [t('eval.paretoColCandidate'), t('eval.paretoColAccuracy'), t('eval.paretoColCoverage'), t('eval.paretoColP95'), t('eval.paretoColCost')],
        paretoPoints.map((point) => [
          point.id,
          point.accuracy,
          point.coverage,
          point.p95LatencySec === undefined ? point.p95LatencyMs === undefined ? null : `${point.p95LatencyMs} ms` : `${point.p95LatencySec} s`,
          point.costPerValidCny === undefined ? point.costPerValidUsd === undefined ? point.costPerValid : `USD ${point.costPerValidUsd}` : `CNY ${point.costPerValidCny}`,
        ]),
      );
    } else {
      const fallbackSrc = data.pareto?.source === 'live-model' ? 'live-model' : 'fixture-demo';
      if (paretoBadge) {
        paretoBadge.textContent = fallbackSrc;
        paretoBadge.className = 'source-label badge-warn';
      }
      empty('pareto-evidence', t('eval.paretoUnavailable', { reason: reasons(data.pareto?.reasonCodes) }));
    }
  }
  function renderFlywheel(data) {
    lastFlywheelData = data;
    $('flywheel-source').textContent = scalar(data.source);
    const rows = [];
    function collect(value, prefix = '', depth = 0) { if (!value || typeof value !== 'object' || depth > 2) return; for (const [key, child] of Object.entries(value)) { if (key === 'source') continue; const label = `${prefix}${key.replace(/([A-Z])/g, ' $1')}`; if (typeof child === 'number' || child === null || typeof child === 'boolean') rows.push([label, child]); else if (child && typeof child === 'object' && !Array.isArray(child)) collect(child, `${label} / `, depth + 1); } }
    collect(data); if (rows.length) facts('flywheel-facts', rows); else empty('flywheel-facts', t('eval.flywheelEmpty'));
  }

  function syncRolloutForm(data, force = false) {
    const active = document.activeElement;
    const editingForm = $('rollout-form')?.contains(active);
    if (!force && (rolloutFormSynced || editingForm)) return;
    const versions = Array.isArray(data.versions) ? data.versions : [];
    const datalist = $('rollout-versions');
    if (datalist) {
      datalist.replaceChildren(...versions.map((v) => { const opt = element('option'); opt.value = v.variant || v.version; return opt; }));
    }
    if ($('rollout-mode')) $('rollout-mode').value = data.mode || 'off';
    if ($('rollout-weight')) $('rollout-weight').value = String(data.canaryWeightPct ?? 0);
    if ($('rollout-experiment')) $('rollout-experiment').value = data.experimentId || '';
    if ($('rollout-stable')) $('rollout-stable').value = data.stableVersion || versions[0]?.variant || '';
    if ($('rollout-canary')) $('rollout-canary').value = data.canaryVersion || versions[1]?.variant || '';
    rolloutFormSynced = true;
  }

  function renderRollout(data, forceSync = false) {
    lastRolloutData = data;
    const badge = $('rollout-mode-badge');
    if (badge) {
      badge.textContent = data.mode || 'off';
      badge.className = `pill ${data.mode && data.mode !== 'off' ? '' : 'subtle'}`;
    }
    const cohort = data.cohort || { stable: 0, canary: 0, whitelistExcluded: 0 };
    const guardrails = data.guardrails || { status: 'unavailable', reasonCodes: [] };
    const guardrailText = `${guardrails.status || 'unavailable'}${guardrails.reasonCodes?.length ? ` (${guardrails.reasonCodes.join(', ')})` : ''}`;
    facts('rollout-facts', [
      [t('rollout.factMode'), data.mode || 'off'],
      [t('rollout.factWeight'), `${data.canaryWeightPct ?? 0}%`],
      [t('rollout.factEpoch'), data.rollbackEpoch ?? 0],
      [t('rollout.factCohort'), `${cohort.stable ?? 0} / ${cohort.canary ?? 0} / ${cohort.whitelistExcluded ?? 0}`],
      [t('rollout.factGuardrails'), guardrailText],
    ]);
    syncRolloutForm(data, forceSync);
    if (lastRollback && $('rollout-result')) {
      const ms = typeof lastRollback.elapsedMs === 'number' ? lastRollback.elapsedMs : 0;
      const elapsed = ms < 1 ? `<1ms (${ms.toFixed(3)} ms)` : `${ms.toFixed(3)} ms`;
      $('rollout-result').textContent = t('rollout.halted', { epoch: lastRollback.rollbackEpoch, elapsed });
      $('rollout-result').className = 'small';
    }
  }

  function renderAbLive(data) {
    lastAbLive = data;
    if (!$('ab-live-status')) return;
    $('ab-live-status').textContent = t('ab.liveStatus', {
      status: data?.status || 'unavailable',
      reasons: data?.reasonCodes?.length ? data.reasonCodes.join(', ') : (isZh() ? '正常' : 'ok'),
    });
  }

  function renderAbSimulation(data) {
    lastAbSim = data;
    const container = $('ab-sim-result');
    if (!container) return;
    container.replaceChildren();
    if (!data) return;
    const ev = data.evidence;
    if (!ev) {
      container.append(element('p', reasons(data.reasonCodes), 'empty-message'));
      return;
    }
    container.append(element('div', t('ab.honestyBadge'), 'honesty-badge'));
    const sig = ev.significance || {};
    const summary = element('dl', undefined, 'fact-list');
    for (const [label, value] of [
      [t('ab.pValue'), typeof sig.pValue === 'number' ? sig.pValue.toFixed(4) : scalar(null)],
      [t('ab.difference'), typeof sig.difference === 'number' ? `${sig.difference >= 0 ? '+' : ''}${(sig.difference * 100).toFixed(1)}%` : scalar(null)],
      [t('ab.significant'), sig.significant],
      ['provenance / canPromote', `${ev.provenance} · canPromote: ${String(ev.canPromote)}`],
    ]) {
      const row = element('div', undefined, 'fact-row');
      row.append(element('dt', label), element('dd', scalar(value)));
      summary.append(row);
    }
    container.append(summary);
    const armGrid = element('div', undefined, 'ab-arm-grid');
    for (const arm of ev.arms || []) {
      const card = element('div', undefined, 'ab-arm-card');
      card.append(element('strong', arm.variant));
      const ci = arm.taskAdoptionInterval;
      const ciText = ci ? `${pct(ci.rate)} [${pct(ci.low)}, ${pct(ci.high)}]` : scalar(null);
      const roiText = typeof arm.roi === 'number' && Number.isFinite(arm.roi) ? `${arm.roi.toFixed(2)}x` : scalar(null);
      const cpaText = typeof arm.costPerAdopted === 'number' && Number.isFinite(arm.costPerAdopted) ? `${arm.currency} ${arm.costPerAdopted.toFixed(3)}` : scalar(null);
      for (const [k, v] of [
        [t('ab.usersTasks'), `${arm.users} / ${arm.tasks}`],
        [t('ab.wilson'), ciText],
        [t('ab.roi'), roiText],
        [t('ab.costPerAdopted'), cpaText],
      ]) {
        const line = element('div', undefined, 'ab-stat-line');
        line.append(element('span', k), element('span', v));
        card.append(line);
      }
      armGrid.append(card);
    }
    container.append(armGrid);
  }

  async function refreshEvaluation() {
    if (app.user?.role !== 'admin' || evaluationBusy) return;
    const token = app.token; evaluationBusy = true;
    try {
      const routes = ['/admin/evals', '/admin/flywheel', '/admin/rollout', '/admin/ab-metrics'];
      const results = await Promise.allSettled(routes.map((route) => api(route)));
      if (token !== app.token) return;
      results.forEach((result, index) => {
        if (index === 0) {
          if (result.status === 'fulfilled') renderEvaluation(result.value);
          else {
            empty('eval-runs', `${routes[0]} unavailable: ${result.reason.message}`);
            $('eval-source').textContent = scalar(null);
            empty('pareto-evidence', t('eval.paretoUnavailable', { reason: result.reason.message }));
            for (const button of $('eval-stage-controls').querySelectorAll('button')) button.disabled = true;
          }
        } else if (index === 1) {
          if (result.status === 'fulfilled') renderFlywheel(result.value);
          else { empty('flywheel-facts', `${routes[1]} unavailable: ${result.reason.message}`); $('flywheel-source').textContent = scalar(null); }
        } else if (index === 2) {
          if (result.status === 'fulfilled') renderRollout(result.value, false);
          else empty('rollout-facts', `${routes[2]} unavailable: ${result.reason.message}`);
        } else if (index === 3) {
          if (result.status === 'fulfilled') renderAbLive(result.value);
          else if ($('ab-live-status')) $('ab-live-status').textContent = `${routes[3]} unavailable: ${result.reason.message}`;
        }
      });
    } finally { evaluationBusy = false; }
  }

  $('rollout-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveBtn = $('rollout-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    lastRollback = null;
    try {
      const mode = $('rollout-mode').value;
      const weight = Math.max(0, Math.min(100, Math.trunc(Number($('rollout-weight').value || 0))));
      const versions = Array.isArray(lastRolloutData?.versions) ? lastRolloutData.versions : [];
      let experimentId = $('rollout-experiment').value.trim();
      let stableVersion = $('rollout-stable').value.trim();
      let canaryVersion = $('rollout-canary').value.trim();
      if (mode !== 'off') {
        if (!experimentId) { experimentId = 'exp-canary-01'; $('rollout-experiment').value = experimentId; }
        if (!stableVersion) { stableVersion = versions[0]?.variant || 'doc-architect@1.0.0'; $('rollout-stable').value = stableVersion; }
        if (!canaryVersion) { canaryVersion = versions[1]?.variant || 'doc-architect@2.0.0'; $('rollout-canary').value = canaryVersion; }
      }
      const payload = { mode, canaryWeightPct: weight };
      if (experimentId) payload.experimentId = experimentId;
      if (stableVersion) payload.stableVersion = stableVersion;
      if (canaryVersion) payload.canaryVersion = canaryVersion;
      await api('/admin/rollout', { method: 'POST', body: payload });
      const fresh = await api('/admin/rollout');
      renderRollout(fresh, true);
      if ($('rollout-result')) {
        $('rollout-result').textContent = t('rollout.saved', { mode: fresh.mode, weight: fresh.canaryWeightPct });
        $('rollout-result').className = 'small';
      }
      api('/admin/ab-metrics').then(renderAbLive).catch(() => {});
    } catch (error) {
      if ($('rollout-result')) {
        $('rollout-result').textContent = error.message;
        $('rollout-result').className = 'small error';
      }
    } finally { if (saveBtn) saveBtn.disabled = false; }
  });

  $('rollout-halt-btn')?.addEventListener('click', async () => {
    const btn = $('rollout-halt-btn');
    btn.disabled = true;
    try {
      const result = await api('/admin/rollout/rollback', { method: 'POST', body: {} });
      lastRollback = result;
      const fresh = await api('/admin/rollout');
      renderRollout(fresh, true);
    } catch (error) {
      if ($('rollout-result')) {
        $('rollout-result').textContent = error.message;
        $('rollout-result').className = 'small error';
      }
    } finally { btn.disabled = false; }
  });

  $('ab-simulate-btn')?.addEventListener('click', async () => {
    const btn = $('ab-simulate-btn');
    btn.disabled = true;
    try {
      const result = await api('/admin/ab-metrics/simulate', { method: 'POST', body: {} });
      renderAbSimulation(result);
    } catch (error) {
      empty('ab-sim-result', error.message);
    } finally { btn.disabled = false; }
  });

  function rerender() {
    if (lastWorkbench) renderContext(lastWorkbench, lastUsage || {});
    renderTraces();
    if (lastEvalData) renderEvaluation(lastEvalData);
    if (lastFlywheelData) renderFlywheel(lastFlywheelData);
    if (lastRolloutData) renderRollout(lastRolloutData, false);
    if (lastAbLive) renderAbLive(lastAbLive);
    if (lastAbSim) renderAbSimulation(lastAbSim);
  }

  $('refresh-traces').addEventListener('click', refreshTraces);
  $('refresh-evaluation').addEventListener('click', refreshEvaluation);
  return { reset, refreshContext, refreshTraces, refreshEvaluation, rerender, queueContext, jsonText, scalar };
}
