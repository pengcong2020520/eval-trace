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
    'artifacts.edit': 'Compare your edited version',
    'artifacts.editHelp': 'Edit the text before adopting. Only the first distance is recorded. The original file stays unchanged.',
    'review.duplicateAdoption': 'Already adopted. Showing the first receipt.',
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
    'review.sliceOptions': 'Optional dataset slices',
    'review.caseTier': 'Difficulty',
    'review.unspecified': 'Unspecified',
    'review.simple': 'Simple',
    'review.medium': 'Medium',
    'review.complex': 'Complex',
    'review.caseType': 'Case type',
    'review.acceptance': 'Requirement acceptance',
    'review.redline': 'Red line',
    'review.sliceTags': 'Slice tags, separated by commas',
    'review.exportTarget': 'Export content',
    'review.exportAll': 'All reviewed cases',
    'review.openBlind': 'Open blind review',
    'review.exportCalibration': 'Calibration candidates for independent review',
    'review.exportOptimization': 'Optimization splits',
    'review.exportVersion': 'Dataset version',
    'review.tooSmall': 'At least three unique regression inputs are required.',
    'review.reviewSensitive': 'Remove sensitive information from the source before exporting.',
    'review.exportDownloaded': 'Reviewed data downloaded.',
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
    'review.modeBlind': 'Blind exploration — input and output only',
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
    'triage.samplingPolicy': 'Automatic {rate}% per stratum · {auto} automatic · {manual} manual',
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
    'rollout.ops': 'Open operations',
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
    'compare.heading': 'Version comparison · Before vs After',
    'compare.subtitle': 'Compare two evaluation snapshots side by side and turn regressions into triage items.',
    'compare.importBtn': 'Import comparison JSON',
    'compare.refreshBtn': 'Refresh comparison',
    'compare.importTitle': 'Import eval-compare or eval-run JSON',
    'compare.importDesc': 'Upload a JSON file generated by eval:compare or paste a valid eval-compare / eval-run payload.',
    'compare.chooseFile': 'Choose JSON file',
    'compare.jsonPayloadLabel': 'JSON payload',
    'compare.jsonPlaceholder': '{"kind":"eval-compare", ...}',
    'compare.importSubmit': 'Import into SQLite',
    'compare.cancel': 'Cancel',
    'compare.close': 'Close',
    'compare.importEmpty': 'Choose a JSON file or paste JSON before importing.',
    'compare.importInvalidJson': 'Invalid JSON syntax: {error}',
    'compare.importSuccessPair': 'Imported baseline and candidate runs into SQLite.',
    'compare.importSuccessSingle': 'Imported evaluation run into SQLite.',
    'compare.emptyTitle': 'No comparison runs stored yet',
    'compare.emptyDesc': 'Run eval:compare with --save-db to save Baseline vs Candidate snapshots into SQLite, or import a JSON file above.',
    'compare.singleRunHint': 'Only 1 run stored ({label}). Import or save another run to compare two versions.',
    'compare.baselineLabel': 'Before · Baseline',
    'compare.candidateLabel': 'After · Candidate',
    'compare.swapBtn': '⇄ Swap',
    'compare.compatDataset': 'Dataset {dataset} · {count} shared cases · k={k}',
    'compare.compatProvenanceSame': 'Provenance aligned ({provenance})',
    'compare.compatProvenanceDiff': 'Warning: Provenance mismatch ({before} vs {after}) — do not treat replay fixtures as live model gains.',
    'compare.compatDatasetDiff': 'Warning: Dataset mismatch (baseline-only: {baseOnly}, candidate-only: {candOnly}) — comparing {shared} shared cases.',
    'compare.kpiL1PassRate': 'L1 Pass Rate',
    'compare.kpiPassAllK': 'Stable pass^k',
    'compare.kpiChangeDist': 'Change Distribution',
    'compare.kpiP95Latency': 'P95 Latency',
    'compare.kpiCostTokens': 'Cost & Tokens',
    'compare.reviseRetention': 'Revise retention: {before} → {after}',
    'compare.unpriced': 'unpriced',
    'compare.tokensLabel': 'Tokens',
    'compare.distRegressed': 'Regressed',
    'compare.distFixed': 'Fixed',
    'compare.distStillFailing': 'Still Failing',
    'compare.distPassing': 'Passing',
    'compare.filterAll': 'All',
    'compare.filterRegressed': 'Regressed',
    'compare.filterFixed': 'Fixed',
    'compare.filterStillFailing': 'Still Failing',
    'compare.filterPassing': 'Passing',
    'compare.roleFilterLabel': 'Filter by role',
    'compare.allRoles': 'All roles',
    'compare.unreviewedOnly': 'Unreviewed only',
    'compare.colStatus': 'Status',
    'compare.colCase': 'Case',
    'compare.colFailures': 'Failures B → A',
    'compare.colElapsedDelta': 'Elapsed Δ',
    'compare.colTokensCostDelta': 'Tokens / Cost Δ',
    'compare.colReview': 'Review',
    'compare.noMatchingCases': 'No cases match the current filters.',
    'compare.badgeRegressed': 'PASS→FAIL',
    'compare.badgeFixed': 'FAIL→PASS',
    'compare.badgeStillFailing': 'FAIL→FAIL',
    'compare.badgePassing': 'PASS→PASS',
    'compare.reviewImproved': 'Improved',
    'compare.reviewRegressed': 'Regressed',
    'compare.reviewNeedsWork': 'Needs work',
    'compare.reviewSame': 'No change',
    'compare.reviewUnreviewed': 'Unreviewed',
    'compare.roleAll': 'Full Pipeline Summary',
    'compare.roleProduct': 'Product',
    'compare.roleDesigner': 'Designer',
    'compare.roleDeveloper': 'Developer',
    'compare.roleWalkthrough': 'Walkthrough',
    'compare.artifactLabel': 'Artifact preview',
    'compare.artifactCaseOutput': 'Case output',
    'compare.artifactStepOutput': 'Role output',
    'compare.viewSplit': 'Side-by-side',
    'compare.viewDiff': 'Line Diff',
    'compare.assertionsHeading': 'Aligned Assertions',
    'compare.assertionColCheck': 'Check',
    'compare.assertionColBefore': 'Before',
    'compare.assertionColAfter': 'After',
    'compare.noAssertions': 'No structured assertions recorded for this case.',
    'compare.failuresLabel': 'Reported failures',
    'compare.sideBefore': 'Before',
    'compare.sideAfter': 'After',
    'compare.noOutput': 'No output recorded for this selection.',
    'compare.videoBlindNext': 'Blind review on next video case',
    'compare.blindHeading': 'Blind video review · A/B',
    'compare.blindLoading': 'Preparing anonymous A/B media…',
    'compare.blindProgress': 'Score every MP4 to unlock labels ({scored}/{total}).',
    'compare.blindReveal': 'Reveal run labels',
    'compare.videoVariant': 'Variant {id}',
    'compare.videoMissing': 'No MP4 for this variant in this run.',
    'compare.videoCover': 'Cover for {id}',
    'compare.videoDuration': 'Duration',
    'compare.videoClips': 'Clips',
    'compare.videoEdl': 'EDL summary',
    'compare.videoQc': 'QC measurements',
    'compare.videoQcCheck': 'Check',
    'compare.videoQcRaw': 'Raw value',
    'compare.videoQcVerdict': 'Verdict',
    'compare.videoCost': 'Cost',
    'compare.videoCostSource': 'Cost source',
    'compare.videoScore': 'Score (1–5)',
    'compare.videoComment': 'Comment',
    'compare.videoCommentPlaceholder': 'What worked or what needs a better cut?',
    'compare.videoSaveScore': 'Save MP4 score',
    'compare.videoSaved': 'Saved by {reviewer} · {time}{blind}',
    'compare.videoBlindBadge': ' · blind',
    'compare.videoNotScored': 'Not scored yet',
    'compare.videoSummary': 'Mean {mean} · lowest {lowest} · QC BLOCK {blocked} · scored {scored}/{total}',
    'compare.videoIncomplete': 'Partial ratings; no improvement claim.',
    'compare.videoMediaError': 'Media unavailable: {error}',
    'compare.skillsLabel': 'Skills',
    'compare.toolsLabel': 'Tools',
    'compare.truncatedBadge': 'Truncated',
    'compare.bloatBadge': 'Context bloat ×{count}',
    'compare.diffSummary': '+{added} added · -{removed} removed · {same} unchanged',
    'compare.diffIdentical': 'No line differences between Before and After.',
    'compare.diffTooLarge': 'Output exceeds the {cap}-line diff cap; showing side-by-side summary instead.',
    'compare.diffExpandAll': 'Full file',
    'compare.diffChangesOnly': 'Changes only',
    'compare.diffFoldedLines': '··· {count} unchanged lines hidden (click to expand) ···',
    'compare.decisionLabel': 'Maintainer verdict',
    'compare.decImproved': '✓ Improved',
    'compare.decRegressed': '× Regressed',
    'compare.decNeedsWork': '⚑ Needs work',
    'compare.decSame': '— No change',
    'compare.primaryFailureLabel': 'Primary failure',
    'compare.failureNone': 'None',
    'compare.noteLabel': 'Review note',
    'compare.notePlaceholder': 'Record what improved, regressed, or still needs work…',
    'compare.enqueueTriage': 'Sync to review triage queue',
    'compare.saveReview': 'Save review',
    'compare.saveAndNext': 'Save & next',
    'compare.decisionRequired': 'Select a verdict before saving.',
    'compare.noteRequired': 'Add a short review note before saving.',
    'compare.reviewSaved': 'Review saved ({decision}).',
    'compare.reviewSavedQueued': 'Review saved ({decision}) and synced to triage queue ({queueId}).',
    'compare.loadingCase': 'Loading case comparison…',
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
    'artifacts.edit': '对比修改稿',
    'artifacts.editHelp': '在此修改后点击采纳。只记录首次采纳的编辑距离，原文件保持不变。',
    'review.duplicateAdoption': '已采纳过，以下为首次采纳记录。',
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
    'review.sliceOptions': '数据集切片（可选）',
    'review.caseTier': '难度',
    'review.unspecified': '未指定',
    'review.simple': '简单',
    'review.medium': '中等',
    'review.complex': '复杂',
    'review.caseType': '用例类型',
    'review.acceptance': '需求验收',
    'review.redline': '红线',
    'review.sliceTags': '切片标签，用逗号分隔',
    'review.exportTarget': '导出内容',
    'review.exportAll': '全部已评审记录',
    'review.openBlind': '打开盲审标注台',
    'review.exportCalibration': '校准候选集（待独立复核）',
    'review.exportOptimization': '优化集（训练、验证、留出）',
    'review.exportVersion': '数据集版本',
    'review.tooSmall': '至少需要 3 条不同的回归输入才能划分。',
    'review.reviewSensitive': '检测到敏感信息，请先处理源数据再导出。',
    'review.exportDownloaded': '已下载评审数据。',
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
    'review.modeBlind': '盲审探索 — 仅展示输入和输出',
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
    'triage.samplingPolicy': '每层抽样 {rate}% · 自动 {auto} 条 · 手动 {manual} 条',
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
    'rollout.ops': '打开运营台',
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
    'compare.heading': '版本对比 · 修改前 vs 修改后',
    'compare.subtitle': '并排对比两次评测快照，快速定位回归并将坏例一键写入待审队列。',
    'compare.importBtn': '导入对比 JSON',
    'compare.refreshBtn': '刷新对比',
    'compare.importTitle': '导入 eval-compare 或 eval-run JSON',
    'compare.importDesc': '上传 eval:compare 生成的 JSON 文件，或直接粘贴合法的 eval-compare / eval-run 负载。',
    'compare.chooseFile': '选择 JSON 文件',
    'compare.jsonPayloadLabel': 'JSON 负载',
    'compare.jsonPlaceholder': '{"kind":"eval-compare", ...}',
    'compare.importSubmit': '导入到 SQLite',
    'compare.cancel': '取消',
    'compare.close': '关闭',
    'compare.importEmpty': '请先选择 JSON 文件或粘贴 JSON 内容。',
    'compare.importInvalidJson': 'JSON 语法无效：{error}',
    'compare.importSuccessPair': '已成功导入修改前与修改后两条评测记录。',
    'compare.importSuccessSingle': '已成功导入单条评测记录。',
    'compare.emptyTitle': '暂无可对比的评测记录',
    'compare.emptyDesc': '通过 --save-db 运行 eval:compare 将修改前/修改后快照存入 SQLite，或在上方导入对比 JSON 文件。',
    'compare.singleRunHint': '当前仅保存了 1 条评测记录（{label}）。请再导入或保存一条记录以对比两个不同版本。',
    'compare.baselineLabel': '修改前 Baseline',
    'compare.candidateLabel': '修改后 Candidate',
    'compare.swapBtn': '⇄ 互换',
    'compare.compatDataset': '评测集 {dataset} · {count} 条共有用例 · k={k}',
    'compare.compatProvenanceSame': '来源口径一致（{provenance}）',
    'compare.compatProvenanceDiff': '警告：证据来源不一致（{before} vs {after}）——切勿将回放夹具结果等同于真模型收益。',
    'compare.compatDatasetDiff': '警告：评测集不一致（仅修改前：{baseOnly}，仅修改后：{candOnly}）——当前仅对比 {shared} 条共有用例。',
    'compare.kpiL1PassRate': 'L1 通过率',
    'compare.kpiPassAllK': '稳定通过 pass^k',
    'compare.kpiChangeDist': '变化分布',
    'compare.kpiP95Latency': 'P95 延迟',
    'compare.kpiCostTokens': '成本与 Token',
    'compare.reviseRetention': '修订保持率：{before} → {after}',
    'compare.unpriced': '未计价 (unpriced)',
    'compare.tokensLabel': 'Token 用量',
    'compare.distRegressed': '回归',
    'compare.distFixed': '修复',
    'compare.distStillFailing': '仍失败',
    'compare.distPassing': '稳过',
    'compare.filterAll': '全部',
    'compare.filterRegressed': '已回归',
    'compare.filterFixed': '已修复',
    'compare.filterStillFailing': '仍失败',
    'compare.filterPassing': '稳过',
    'compare.roleFilterLabel': '按角色筛选',
    'compare.allRoles': '全部角色',
    'compare.unreviewedOnly': '仅看未评',
    'compare.colStatus': '状态',
    'compare.colCase': '用例',
    'compare.colFailures': '失败项 B→A',
    'compare.colElapsedDelta': '耗时 Δ',
    'compare.colTokensCostDelta': 'Token / 费用 Δ',
    'compare.colReview': '人工判定',
    'compare.noMatchingCases': '当前筛选条件下暂无匹配用例。',
    'compare.badgeRegressed': 'PASS→FAIL',
    'compare.badgeFixed': 'FAIL→PASS',
    'compare.badgeStillFailing': 'FAIL→FAIL',
    'compare.badgePassing': 'PASS→PASS',
    'compare.reviewImproved': '变好',
    'compare.reviewRegressed': '变差',
    'compare.reviewNeedsWork': '仍需改进',
    'compare.reviewSame': '无变化',
    'compare.reviewUnreviewed': '未评',
    'compare.roleAll': '全链路摘要',
    'compare.roleProduct': '产品经理',
    'compare.roleDesigner': '设计师',
    'compare.roleDeveloper': '程序员',
    'compare.roleWalkthrough': '走查',
    'compare.artifactLabel': '产物预览',
    'compare.artifactCaseOutput': '用例输出正文',
    'compare.artifactStepOutput': '角色输出正文',
    'compare.viewSplit': '左右并排',
    'compare.viewDiff': '行级 Diff',
    'compare.assertionsHeading': '逐项对齐断言',
    'compare.assertionColCheck': '检查项',
    'compare.assertionColBefore': '修改前',
    'compare.assertionColAfter': '修改后',
    'compare.noAssertions': '该用例未记录结构化断言。',
    'compare.failuresLabel': '失败明细',
    'compare.sideBefore': '修改前 Before',
    'compare.sideAfter': '修改后 After',
    'compare.noOutput': '当前视角暂无输出内容。',
    'compare.videoBlindNext': '下一条视频用例启用盲评',
    'compare.blindHeading': '视频盲评 · A/B',
    'compare.blindLoading': '正在准备匿名 A/B 媒体…',
    'compare.blindProgress': '全部 MP4 评分后才显示运行标签（{scored}/{total}）。',
    'compare.blindReveal': '显示运行标签',
    'compare.videoVariant': '版本 {id}',
    'compare.videoMissing': '该运行没有此版本的 MP4。',
    'compare.videoCover': '{id} 的封面',
    'compare.videoDuration': '时长',
    'compare.videoClips': '片段数',
    'compare.videoEdl': 'EDL 摘要',
    'compare.videoQc': 'QC 原始测量',
    'compare.videoQcCheck': '检查项',
    'compare.videoQcRaw': '原始值',
    'compare.videoQcVerdict': '判定',
    'compare.videoCost': '费用',
    'compare.videoCostSource': '费用来源',
    'compare.videoScore': '评分（1–5）',
    'compare.videoComment': '评论',
    'compare.videoCommentPlaceholder': '说明亮点或必须修改的剪点',
    'compare.videoSaveScore': '保存 MP4 评分',
    'compare.videoSaved': '{reviewer} 于 {time} 保存{blind}',
    'compare.videoBlindBadge': ' · 盲评',
    'compare.videoNotScored': '尚未评分',
    'compare.videoSummary': '均分 {mean} · 最低 {lowest} · QC 阻断 {blocked} · 已评分 {scored}/{total}',
    'compare.videoIncomplete': '评分未齐，不判断哪次运行更好。',
    'compare.videoMediaError': '媒体不可用：{error}',
    'compare.skillsLabel': '技能',
    'compare.toolsLabel': '工具调用',
    'compare.truncatedBadge': '已截断',
    'compare.bloatBadge': '上下文膨胀 ×{count}',
    'compare.diffSummary': '新增 +{added} 行 · 删除 -{removed} 行 · 未变 {same} 行',
    'compare.diffIdentical': '修改前与修改后文本完全一致，无行级差异。',
    'compare.diffTooLarge': '文本超过 {cap} 行安全上限，已降级为左右并排视图以防页面卡顿。',
    'compare.diffExpandAll': '展开全文',
    'compare.diffChangesOnly': '仅看差异上下文',
    'compare.diffFoldedLines': '··· 折叠 {count} 行未变内容（点击展开） ···',
    'compare.decisionLabel': '维护者判定',
    'compare.decImproved': '✓ 修改后变好',
    'compare.decRegressed': '× 修改后变差',
    'compare.decNeedsWork': '⚑ 仍需改进',
    'compare.decSame': '— 无明显变化',
    'compare.primaryFailureLabel': '归因',
    'compare.failureNone': '无',
    'compare.noteLabel': '评审批注',
    'compare.notePlaceholder': '记录修改后变好/变差的原因或仍需改进的细节…',
    'compare.enqueueTriage': '同步写入待审队列',
    'compare.saveReview': '保存判定',
    'compare.saveAndNext': '保存并下一条',
    'compare.decisionRequired': '保存前请先选择一个判定结果。',
    'compare.noteRequired': '保存前请先填写简短评审批注。',
    'compare.reviewSaved': '判定已保存（{decision}）。',
    'compare.reviewSavedQueued': '判定已保存（{decision}），并已同步写入待审队列（{queueId}）。',
    'compare.loadingCase': '正在加载用例对比详情…',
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

const MAX_LCS_DIFF_LINES = 600;

/** Bounded pure-JS line-level LCS diff with graceful fallback when inputs exceed the safe line cap. */
export function computeLineDiff(beforeText, afterText, maxLines = MAX_LCS_DIFF_LINES) {
  const a = beforeText ? String(beforeText).split(/\r?\n/) : [];
  const b = afterText ? String(afterText).split(/\r?\n/) : [];
  const n = a.length, m = b.length;
  if (n > maxLines || m > maxLines || n * m > maxLines * maxLines) {
    return { fallback: true, cap: maxLines, lines: [], added: 0, removed: 0, same: 0 };
  }
  const cols = m + 1;
  const dp = new Int32Array((n + 1) * cols);
  for (let i = n - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
      else dp[rowOffset + j] = dp[nextRowOffset + j] >= dp[rowOffset + j + 1] ? dp[nextRowOffset + j] : dp[rowOffset + j + 1];
    }
  }
  const lines = [];
  let i = 0, j = 0, added = 0, removed = 0, same = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
      same++; i++; j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      lines.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null });
      removed++; i++;
    } else {
      lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      added++; j++;
    }
  }
  while (i < n) { lines.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null }); removed++; i++; }
  while (j < m) { lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 }); added++; j++; }
  return { fallback: false, cap: maxLines, lines, added, removed, same };
}

/** Group diff lines into visible change hunks (+/- contextLines) and foldable unchanged spans. */
export function buildDiffHunks(lines, contextLines = 3) {
  if (!Array.isArray(lines) || !lines.length) return { foldable: false, blocks: [] };
  const changed = [];
  let unchangedCount = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx].type !== 'same') changed.push(idx);
    else unchangedCount++;
  }
  if (!changed.length || unchangedCount <= 8) {
    return { foldable: false, blocks: [{ kind: 'lines', lines }] };
  }
  const ranges = [];
  for (const idx of changed) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const prev = ranges.at(-1);
    if (prev && start <= prev.end + 2) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }
  const blocks = [];
  let cursor = 0;
  let foldId = 0;
  let hasFold = false;
  for (const range of ranges) {
    if (range.start > cursor) {
      const gap = lines.slice(cursor, range.start);
      if (gap.length >= 2) {
        blocks.push({ kind: 'fold', id: foldId++, count: gap.length, lines: gap });
        hasFold = true;
      } else {
        blocks.push({ kind: 'lines', lines: gap });
      }
    }
    blocks.push({ kind: 'lines', lines: lines.slice(range.start, range.end + 1) });
    cursor = range.end + 1;
  }
  if (cursor < lines.length) {
    const tail = lines.slice(cursor);
    if (tail.length >= 2) {
      blocks.push({ kind: 'fold', id: foldId++, count: tail.length, lines: tail });
      hasFold = true;
    } else {
      blocks.push({ kind: 'lines', lines: tail });
    }
  }
  return { foldable: hasFold, blocks };
}

export function createConsoleViews({ $, app, api, element, notice, i18n, onContextUpdated = null }) {
  const blindStorageKey = 'eval-trace-blind-review-id';
  let standardCardChildren = null;
  let standardEvaluationChildren = null;
  let traces = [], selectedTrace = null, evaluationBusy = false;
  let lastWorkbench = null, lastUsage = null, lastTraceSource = null;
  let lastEvalData = null, lastFlywheelData = null, lastRolloutData = null, lastAbLive = null, lastAbSim = null, lastRollback = null;
  let rolloutFormSynced = false;
  const cmp = {
    runs: [],
    runsSignature: '',
    baselineRunId: null,
    candidateRunId: null,
    bucket: 'all',
    role: 'all',
    unreviewedOnly: false,
    comparison: null,
    selectedCaseId: null,
    caseDetail: null,
    caseRole: 'all',
    artifactPath: '__output__',
    viewMode: 'side-by-side',
    diffFolded: true,
    expandedFolds: new Set(),
    reviewDecision: null,
    reviewDirty: false,
    compareSeq: 0,
    caseSeq: 0,
    blindRequested: false,
    blindStarting: false,
    blindReviewId: null,
    blindDetail: null,
    mediaGrants: new Map(),
    mediaGrantPromises: new Map(),
  };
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
    restoreStandardCard();
    traces = []; selectedTrace = null;
    lastWorkbench = null; lastUsage = null; lastTraceSource = null;
    lastEvalData = null; lastFlywheelData = null; lastRolloutData = null; lastAbLive = null; lastAbSim = null; lastRollback = null;
    rolloutFormSynced = false;
    cmp.runs = []; cmp.runsSignature = ''; cmp.baselineRunId = null; cmp.candidateRunId = null;
    cmp.bucket = 'all'; cmp.role = 'all'; cmp.unreviewedOnly = false; cmp.comparison = null;
    cmp.selectedCaseId = null; cmp.caseDetail = null; cmp.caseRole = 'all'; cmp.artifactPath = '__output__';
    cmp.viewMode = 'side-by-side'; cmp.diffFolded = true; cmp.expandedFolds = new Set(); cmp.reviewDecision = null; cmp.reviewDirty = false;
    cmp.compareSeq++; cmp.caseSeq++;
    cmp.blindRequested = false; cmp.blindStarting = false; cmp.blindReviewId = null; cmp.blindDetail = null;
    cmp.mediaGrants.clear(); cmp.mediaGrantPromises.clear();
    if ($('compare-blind-next')) $('compare-blind-next').checked = false;
    for (const id of ['runtime-facts', 'usage-facts', 'model-routing', 'trace-list', 'eval-runs', 'eval-stage-controls', 'flywheel-facts', 'pareto-evidence', 'rollout-facts', 'ab-sim-result', 'compare-empty', 'compare-compat-banner', 'compare-kpi-grid', 'compare-bucket-filters', 'compare-case-matrix', 'compare-role-tabs', 'compare-assertions', 'compare-diff-stage']) $(id)?.replaceChildren();
    if ($('compare-body')) $('compare-body').hidden = true;
    if ($('compare-empty')) $('compare-empty').hidden = true;
    if ($('compare-drawer')) $('compare-drawer').hidden = true;
    if ($('compare-import-panel')) $('compare-import-panel').hidden = true;
    if ($('compare-import-json')) $('compare-import-json').value = '';
    if ($('compare-import-filename')) $('compare-import-filename').textContent = '';
    if ($('compare-import-status')) $('compare-import-status').textContent = '';
    if ($('compare-review-note')) $('compare-review-note').value = '';
    if ($('compare-review-status')) $('compare-review-status').textContent = '';
    if ($('compare-unreviewed-only')) $('compare-unreviewed-only').checked = false;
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
  async function queueContext(item, blind = false) {
    const data = await api(`/admin/queue/${encodeURIComponent(item.queueId || item.id)}${blind ? '?view=blind' : ''}`);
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
    if ($('rollout-mode')) {
      $('rollout-mode').value = data.mode || 'off';
      for (const option of $('rollout-mode').options) {
        option.disabled = option.value === 'full' || (data.gated && option.value !== 'off');
      }
    }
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

  // ─── Before-vs-After Comparison Console ───

  function fmtShortTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDuration(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
    return Math.abs(ms) >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  }
  function fmtDurationDelta(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
    const sign = ms > 0 ? '+' : ms < 0 ? '-' : '';
    const abs = Math.abs(ms);
    return abs >= 1000 ? `${sign}${(abs / 1000).toFixed(2)}s` : `${sign}${Math.round(abs)}ms`;
  }
  function fmtTokens(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));
  }
  function fmtTokensDelta(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const sign = value > 0 ? '+' : value < 0 ? '-' : '';
    const abs = Math.abs(value);
    return `${sign}${abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : String(Math.round(abs))} tok`;
  }
  function fmtCost(amount, currency) {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    const prefix = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : (currency ? `${currency} ` : '');
    const decimals = Math.abs(amount) > 0 && Math.abs(amount) < 0.01 ? 4 : 3;
    return `${prefix}${amount.toFixed(decimals)}`;
  }
  function fmtPp(delta) {
    if (typeof delta !== 'number' || !Number.isFinite(delta)) return '—';
    const pp = delta * 100;
    const arrow = pp > 0.001 ? '▲ +' : pp < -0.001 ? '▼ ' : '';
    return `${arrow}${pp.toFixed(1)} pp`;
  }
  function fmtPctChange(before, after) {
    if (typeof before !== 'number' || !Number.isFinite(before) || typeof after !== 'number' || !Number.isFinite(after)) return '—';
    if (before === 0) return after === 0 ? '0.0%' : '—';
    const change = ((after - before) / Math.abs(before)) * 100;
    const arrow = change > 0.05 ? '▲ +' : change < -0.05 ? '▼ ' : '';
    return `${arrow}${change.toFixed(1)}%`;
  }
  function deltaTone(delta, { lowerIsBetter = false } = {}) {
    if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) < 1e-9) return 'cmp-delta-neutral';
    const good = lowerIsBetter ? delta < 0 : delta > 0;
    return good ? 'cmp-delta-good' : 'cmp-delta-bad';
  }
  function roleDisplayName(role) {
    if (role === 'all') return t('compare.roleAll');
    if (role === 'product') return t('compare.roleProduct');
    if (role === 'designer') return t('compare.roleDesigner');
    if (role === 'developer') return t('compare.roleDeveloper');
    if (role === 'walkthrough') return t('compare.roleWalkthrough');
    return role;
  }
  function bucketMeta(bucket) {
    if (bucket === 'regressed') return { text: t('compare.badgeRegressed'), cls: 'badge cmp-badge-regressed' };
    if (bucket === 'fixed') return { text: t('compare.badgeFixed'), cls: 'badge cmp-badge-fixed' };
    if (bucket === 'stillFailing') return { text: t('compare.badgeStillFailing'), cls: 'badge cmp-badge-failing' };
    return { text: t('compare.badgePassing'), cls: 'badge cmp-badge-passing' };
  }
  function reviewBadgeMeta(review) {
    const decision = review?.decision || null;
    if (decision === 'improved') return { text: t('compare.reviewImproved'), cls: 'badge badge-ok' };
    if (decision === 'regressed') return { text: t('compare.reviewRegressed'), cls: 'badge badge-danger' };
    if (decision === 'needs_work') return { text: t('compare.reviewNeedsWork'), cls: 'badge badge-warn' };
    if (decision === 'same') return { text: t('compare.reviewSame'), cls: 'badge badge-info' };
    return { text: t('compare.reviewUnreviewed'), cls: 'badge badge-info cmp-badge-unreviewed' };
  }
  function pickDefaultRunPair(runs) {
    if (!runs.length) return { baselineId: null, candidateId: null };
    if (runs.length === 1) return { baselineId: runs[0].id, candidateId: runs[0].id };
    for (let i = 0; i < runs.length - 1; i++) {
      for (let j = i + 1; j < runs.length; j++) {
        if (runs[j].agentId === runs[i].agentId && runs[j].datasetSha256 === runs[i].datasetSha256) {
          return { baselineId: runs[j].id, candidateId: runs[i].id };
        }
      }
    }
    return { baselineId: runs[1].id, candidateId: runs[0].id };
  }
  function visibleMatrixCases() {
    const cases = Array.isArray(cmp.comparison?.cases) ? cmp.comparison.cases : [];
    return cmp.unreviewedOnly ? cases.filter((item) => !item.review) : cases;
  }

  function renderRunSelectors() {
    const baseSel = $('compare-baseline-select');
    const candSel = $('compare-candidate-select');
    if (!baseSel || !candSel) return;
    const makeOptions = () => cmp.runs.map((run) => {
      const opt = element('option');
      opt.value = run.id;
      const parts = [run.label || run.variant || run.id, run.provenance];
      if (run.gitRef) parts.push(run.gitRef);
      const time = fmtShortTime(run.createdAt);
      if (time) parts.push(time);
      opt.textContent = parts.join(' · ');
      return opt;
    });
    baseSel.replaceChildren(...makeOptions());
    candSel.replaceChildren(...makeOptions());
    if (cmp.baselineRunId) baseSel.value = cmp.baselineRunId;
    if (cmp.candidateRunId) candSel.value = cmp.candidateRunId;
  }

  function renderCompatBanner() {
    const banner = $('compare-compat-banner');
    if (!banner || !cmp.comparison) return;
    banner.replaceChildren();
    const { baseline, candidate, compatibility } = cmp.comparison;
    const warn = compatibility.sameDataset === false || compatibility.provenanceMismatch === true;
    banner.className = `compare-compat-banner${warn ? ' warn' : ''}`;

    const infoLine = element('div', undefined, 'compare-compat-line');
    const datasetName = baseline.datasetId || baseline.datasetSha256?.slice(0, 10) || 'dataset';
    const kText = baseline.repeatK === candidate.repeatK ? String(baseline.repeatK) : `${baseline.repeatK}→${candidate.repeatK}`;
    infoLine.append(element('span', t('compare.compatDataset', { dataset: datasetName, count: compatibility.sharedCount, k: kText })));

    const provCls = (prov) => prov === 'live-model' ? 'badge badge-ok' : prov === 'external-agent' ? 'badge badge-info' : 'badge badge-warn';
    if (compatibility.provenanceMismatch) {
      infoLine.append(element('span', baseline.provenance, provCls(baseline.provenance)), element('span', '⇄', 'muted'), element('span', candidate.provenance, provCls(candidate.provenance)));
    } else {
      infoLine.append(element('span', t('compare.compatProvenanceSame', { provenance: baseline.provenance }), provCls(baseline.provenance)));
    }
    banner.append(infoLine);

    if (cmp.runs.length === 1) {
      banner.append(element('p', t('compare.singleRunHint', { label: baseline.label }), 'small compare-compat-note'));
    }
    if (compatibility.sameDataset === false) {
      banner.append(element('p', t('compare.compatDatasetDiff', {
        baseOnly: compatibility.baselineOnlyIds?.length || 0,
        candOnly: compatibility.candidateOnlyIds?.length || 0,
        shared: compatibility.sharedCount ?? 0,
      }), 'small compare-compat-warn-text'));
    }
    if (compatibility.provenanceMismatch === true) {
      banner.append(element('p', t('compare.compatProvenanceDiff', {
        before: baseline.provenance,
        after: candidate.provenance,
      }), 'small compare-compat-warn-text'));
    }
  }

  function renderKpiGrid() {
    const grid = $('compare-kpi-grid');
    if (!grid || !cmp.comparison) return;
    grid.replaceChildren();
    const { kpiDelta, counts } = cmp.comparison;

    const addKpi = (title, main, deltaText, deltaCls, sub = null, testId = null) => {
      const card = element('div', undefined, 'compare-kpi-card');
      if (testId) card.dataset.testid = testId;
      card.append(element('span', title, 'compare-kpi-label'), element('strong', main, 'compare-kpi-value'));
      if (deltaText !== null) card.append(element('span', deltaText, `compare-kpi-delta ${deltaCls || 'cmp-delta-neutral'}`));
      if (sub) card.append(element('small', sub, 'muted compare-kpi-sub'));
      grid.append(card);
    };

    // 1. L1 Pass Rate
    addKpi(
      t('compare.kpiL1PassRate'),
      `${pct(kpiDelta.l1PassRate?.before)} → ${pct(kpiDelta.l1PassRate?.after)}`,
      fmtPp(kpiDelta.l1PassRate?.delta),
      deltaTone(kpiDelta.l1PassRate?.delta),
      null,
      'kpi-l1-pass-rate',
    );

    // 2. Stable pass^k
    const revise = kpiDelta.reviseRetentionRate;
    const reviseSub = revise && (revise.before !== null || revise.after !== null)
      ? t('compare.reviseRetention', { before: pct(revise.before), after: pct(revise.after) })
      : null;
    addKpi(
      t('compare.kpiPassAllK'),
      `${pct(kpiDelta.passAllK?.before)} → ${pct(kpiDelta.passAllK?.after)}`,
      fmtPp(kpiDelta.passAllK?.delta),
      deltaTone(kpiDelta.passAllK?.delta),
      reviseSub,
      'kpi-pass-all-k',
    );

    // 3. Change Distribution
    const distCard = element('div', undefined, 'compare-kpi-card');
    distCard.dataset.testid = 'kpi-change-dist';
    distCard.append(element('span', t('compare.kpiChangeDist'), 'compare-kpi-label'));
    const distGrid = element('div', undefined, 'compare-dist-grid');
    for (const [label, val, cls] of [
      [t('compare.distRegressed'), counts.regressed ?? 0, (counts.regressed || 0) > 0 ? 'cmp-delta-bad' : 'cmp-delta-neutral'],
      [t('compare.distFixed'), (counts.fixed || 0) > 0 ? `+${counts.fixed}` : '0', (counts.fixed || 0) > 0 ? 'cmp-delta-good' : 'cmp-delta-neutral'],
      [t('compare.distStillFailing'), counts.stillFailing ?? 0, (counts.stillFailing || 0) > 0 ? 'cmp-delta-warn' : 'cmp-delta-neutral'],
      [t('compare.distPassing'), counts.passing ?? 0, 'cmp-delta-neutral'],
    ]) {
      const chip = element('span', undefined, 'compare-dist-item');
      chip.append(element('span', `${label} `, 'muted'), element('strong', String(val), cls));
      distGrid.append(chip);
    }
    distCard.append(distGrid);
    grid.append(distCard);

    // 4. P95 Latency
    addKpi(
      t('compare.kpiP95Latency'),
      `${fmtDuration(kpiDelta.p95LatencyMs?.before)} → ${fmtDuration(kpiDelta.p95LatencyMs?.after)}`,
      fmtPctChange(kpiDelta.p95LatencyMs?.before, kpiDelta.p95LatencyMs?.after),
      deltaTone(kpiDelta.p95LatencyMs?.delta, { lowerIsBetter: true }),
      null,
      'kpi-p95-latency',
    );

    // 5. Cost & Tokens
    const costBefore = fmtCost(kpiDelta.totalCost?.before, kpiDelta.currency?.before);
    const costAfter = fmtCost(kpiDelta.totalCost?.after, kpiDelta.currency?.after);
    const hasCost = costBefore !== null || costAfter !== null;
    const bTok = (typeof kpiDelta.totalInputTokens?.before === 'number' && typeof kpiDelta.totalOutputTokens?.before === 'number')
      ? kpiDelta.totalInputTokens.before + kpiDelta.totalOutputTokens.before
      : null;
    const aTok = (typeof kpiDelta.totalInputTokens?.after === 'number' && typeof kpiDelta.totalOutputTokens?.after === 'number')
      ? kpiDelta.totalInputTokens.after + kpiDelta.totalOutputTokens.after
      : null;
    const tokLine = (bTok !== null || aTok !== null)
      ? `${t('compare.tokensLabel')}: ${fmtTokens(bTok)} → ${fmtTokens(aTok)} (${fmtPctChange(bTok, aTok)})`
      : null;
    addKpi(
      t('compare.kpiCostTokens'),
      hasCost ? `${costBefore ?? t('compare.unpriced')} → ${costAfter ?? t('compare.unpriced')}` : t('compare.unpriced'),
      hasCost ? fmtPctChange(kpiDelta.totalCost?.before, kpiDelta.totalCost?.after) : '—',
      hasCost ? deltaTone(kpiDelta.totalCost?.delta, { lowerIsBetter: true }) : 'cmp-delta-neutral',
      tokLine,
      'kpi-cost-tokens',
    );
  }

  function renderFilterBar() {
    const bucketWrap = $('compare-bucket-filters');
    const roleSelect = $('compare-role-filter');
    if (!bucketWrap || !roleSelect || !cmp.comparison) return;
    const counts = cmp.comparison.counts || {};
    bucketWrap.replaceChildren();
    const buckets = [
      ['all', t('compare.filterAll'), counts.all ?? 0],
      ['regressed', t('compare.filterRegressed'), counts.regressed ?? 0],
      ['fixed', t('compare.filterFixed'), counts.fixed ?? 0],
      ['stillFailing', t('compare.filterStillFailing'), counts.stillFailing ?? 0],
      ['passing', t('compare.filterPassing'), counts.passing ?? 0],
    ];
    for (const [key, label, count] of buckets) {
      const btn = element('button', `${label} ${count}`, `compare-filter-pill${cmp.bucket === key ? ' active' : ''}${key === 'regressed' && count > 0 ? ' has-regression' : ''}`);
      btn.type = 'button';
      btn.dataset.bucket = key;
      btn.dataset.testid = `compare-filter-${key}`;
      btn.setAttribute('aria-pressed', String(cmp.bucket === key));
      btn.addEventListener('click', () => {
        if (cmp.bucket === key) return;
        cmp.bucket = key;
        loadComparison({ preserveDrawer: true });
      });
      bucketWrap.append(btn);
    }

    const roles = Array.isArray(cmp.comparison.availableRoles) ? cmp.comparison.availableRoles : [];
    roleSelect.replaceChildren();
    const allOpt = element('option', t('compare.allRoles'));
    allOpt.value = 'all';
    roleSelect.append(allOpt);
    for (const r of roles) {
      const opt = element('option', roleDisplayName(r));
      opt.value = r;
      roleSelect.append(opt);
    }
    if (cmp.role !== 'all' && !roles.includes(cmp.role)) cmp.role = 'all';
    roleSelect.value = cmp.role;
    if ($('compare-unreviewed-only')) $('compare-unreviewed-only').checked = cmp.unreviewedOnly;
  }

  function renderCaseMatrix() {
    const target = $('compare-case-matrix');
    if (!target || !cmp.comparison) return;
    const cases = visibleMatrixCases();
    if (!cases.length) {
      target.replaceChildren(element('p', t('compare.noMatchingCases'), 'empty-message'));
      return;
    }
    const wrap = element('div', undefined, 'table-wrap compare-table-wrap');
    const tbl = element('table', undefined, 'data-table compare-table');
    const thead = element('thead');
    const hr = element('tr');
    const headings = [
      t('compare.colStatus'),
      t('compare.colCase'),
      t('compare.colFailures'),
      t('compare.colElapsedDelta'),
      t('compare.colTokensCostDelta'),
      t('compare.colReview'),
    ];
    for (const h of headings) {
      const th = element('th', h);
      th.scope = 'col';
      hr.append(th);
    }
    thead.append(hr);

    const tbody = element('tbody');
    for (const item of cases) {
      const tr = element('tr', undefined, `compare-case-row${item.id === cmp.selectedCaseId ? ' active' : ''} cmp-row-${item.bucket}`);
      tr.dataset.caseId = item.id;
      tr.dataset.bucket = item.bucket;
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', `${item.title} (${item.id})`);

      // 1. Status badge
      const tdStatus = element('td');
      tdStatus.dataset.label = headings[0];
      const bm = bucketMeta(item.bucket);
      tdStatus.append(element('span', bm.text, bm.cls));

      // 2. Case title & id & roles
      const tdCase = element('td');
      tdCase.dataset.label = headings[1];
      tdCase.append(element('strong', item.title, 'compare-case-title'));
      const subRow = element('div', undefined, 'compare-case-sub');
      subRow.append(element('code', item.id));
      for (const r of item.roles || []) {
        subRow.append(element('span', roleDisplayName(r), 'compare-role-chip'));
      }
      tdCase.append(subRow);

      // 3. Failure count B -> A
      const tdFail = element('td');
      tdFail.dataset.label = headings[2];
      const bFail = item.before?.failureCount ?? 0;
      const aFail = item.after?.failureCount ?? 0;
      tdFail.append(element('span', `${bFail} → ${aFail}`, deltaTone(aFail - bFail, { lowerIsBetter: true })));

      // 4. Elapsed delta
      const tdElapsed = element('td');
      tdElapsed.dataset.label = headings[3];
      tdElapsed.append(element('span', fmtDurationDelta(item.delta?.elapsedMs), deltaTone(item.delta?.elapsedMs, { lowerIsBetter: true })));

      // 5. Tokens / Cost delta
      const tdCost = element('td');
      tdCost.dataset.label = headings[4];
      const tokDelta = (typeof item.delta?.inputTokens === 'number' || typeof item.delta?.outputTokens === 'number')
        ? (item.delta?.inputTokens || 0) + (item.delta?.outputTokens || 0)
        : null;
      const costDelta = item.delta?.estimatedCost;
      const currency = item.after?.usage?.currency || item.before?.usage?.currency || cmp.comparison.kpiDelta?.currency?.after || cmp.comparison.kpiDelta?.currency?.before;
      const parts = [];
      const tokStr = fmtTokensDelta(tokDelta);
      if (tokStr) parts.push(tokStr);
      if (typeof costDelta === 'number' && Number.isFinite(costDelta)) {
        const sign = costDelta > 0 ? '+' : costDelta < 0 ? '-' : '';
        parts.push(`${sign}${fmtCost(Math.abs(costDelta), currency)}`);
      } else if (!tokStr) {
        parts.push(t('compare.unpriced'));
      }
      tdCost.append(element('span', parts.join(' · '), deltaTone(costDelta ?? tokDelta, { lowerIsBetter: true })));

      // 6. Review badge
      const tdReview = element('td');
      tdReview.dataset.label = headings[5];
      const rm = reviewBadgeMeta(item.review);
      const reviewBadge = element('span', rm.text, rm.cls);
      reviewBadge.dataset.reviewDecision = item.review?.decision || 'unreviewed';
      tdReview.append(reviewBadge);

      tr.append(tdStatus, tdCase, tdFail, tdElapsed, tdCost, tdReview);
      const openRow = () => selectComparisonCase(item.id);
      tr.addEventListener('click', openRow);
      tr.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openRow();
        }
      });
      tbody.append(tr);
    }

    tbl.append(thead, tbody);
    wrap.append(tbl);
    target.replaceChildren(wrap);
  }

  function findRoleStep(sideCase, role) {
    if (!sideCase || !Array.isArray(sideCase.roleSteps)) return null;
    return sideCase.roleSteps.find((step) => (step.role || step.stage) === role) || null;
  }

  function extractCaseRoles(detail) {
    const roles = [];
    const seen = new Set();
    for (const side of [detail?.before, detail?.after]) {
      for (const step of side?.roleSteps || []) {
        const r = step.role || step.stage;
        if (r && !seen.has(r)) { seen.add(r); roles.push(r); }
      }
    }
    return roles;
  }

  function roleIndicator(detail, role) {
    const bStep = findRoleStep(detail?.before, role);
    const aStep = findRoleStep(detail?.after, role);
    const okOf = (step) => step ? !['failed', 'error', 'cancelled', 'blocked'].includes(String(step.status || '').toLowerCase()) : null;
    const bOk = okOf(bStep), aOk = okOf(aStep);
    if (bOk === false && aOk === true) return { symbol: '×→✓', cls: 'role-dot role-dot-fixed' };
    if (bOk === true && aOk === false) return { symbol: '✓→×', cls: 'role-dot role-dot-regressed' };
    if (aOk === false) return { symbol: '×', cls: 'role-dot role-dot-regressed' };
    if (bStep?.output !== aStep?.output) return { symbol: '●', cls: 'role-dot role-dot-changed' };
    if (bOk === true && aOk === true) return { symbol: '✓', cls: 'role-dot role-dot-ok' };
    return { symbol: '●', cls: 'role-dot role-dot-neutral' };
  }

  function syncDecisionButtons() {
    for (const btn of document.querySelectorAll('.compare-decision-btn')) {
      const active = btn.dataset.decision === cmp.reviewDecision;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function syncReviewFormFromDetail() {
    if (!cmp.caseDetail) return;
    const reviews = Array.isArray(cmp.caseDetail.reviews) ? cmp.caseDetail.reviews : [];
    const matched = reviews.find((rev) => rev.roleScope === cmp.caseRole) || null;
    cmp.reviewDecision = matched?.decision || null;
    cmp.reviewDirty = false;
    syncDecisionButtons();
    if ($('compare-primary-failure')) $('compare-primary-failure').value = matched?.primaryFailure || '';
    if ($('compare-review-note')) $('compare-review-note').value = matched?.note || '';
    if ($('compare-enqueue-triage')) $('compare-enqueue-triage').checked = Boolean(matched?.linkedQueueId);
    if ($('compare-review-status')) {
      $('compare-review-status').className = 'small';
      $('compare-review-status').textContent = matched
        ? (matched.linkedQueueId
          ? t('compare.reviewSavedQueued', { decision: reviewBadgeMeta(matched).text, queueId: matched.linkedQueueId.slice(0, 12) })
          : t('compare.reviewSaved', { decision: reviewBadgeMeta(matched).text }))
        : '';
    }
  }

  function renderAlignedAssertions(detail) {
    const host = $('compare-assertions');
    if (!host) return;
    host.replaceChildren();
    const bChecks = Array.isArray(detail?.before?.checks) ? detail.before.checks : [];
    const aChecks = Array.isArray(detail?.after?.checks) ? detail.after.checks : [];
    const bFailures = Array.isArray(detail?.before?.failures) ? detail.before.failures : [];
    const aFailures = Array.isArray(detail?.after?.failures) ? detail.after.failures : [];

    host.append(element('h4', t('compare.assertionsHeading'), 'compare-subhead'));
    if (!bChecks.length && !aChecks.length) {
      host.append(element('p', t('compare.noAssertions'), 'small muted'));
    } else {
      const keyOf = (check, idx) => check.id || check.name || check.label || `check-${idx}`;
      const bMap = new Map(), aMap = new Map(), keys = [];
      bChecks.forEach((c, idx) => { const k = keyOf(c, idx); if (!bMap.has(k)) { bMap.set(k, c); keys.push(k); } });
      aChecks.forEach((c, idx) => { const k = keyOf(c, idx); if (!aMap.has(k)) { aMap.set(k, c); if (!bMap.has(k)) keys.push(k); } });

      const wrap = element('div', undefined, 'table-wrap compare-assertions-wrap');
      const tbl = element('table', undefined, 'data-table compare-assertions-table');
      const thead = element('thead');
      const hr = element('tr');
      for (const h of [t('compare.assertionColCheck'), t('compare.assertionColBefore'), t('compare.assertionColAfter')]) {
        const th = element('th', h);
        th.scope = 'col';
        hr.append(th);
      }
      thead.append(hr);
      const tbody = element('tbody');
      for (const key of keys) {
        const b = bMap.get(key) || null, a = aMap.get(key) || null;
        const bPass = b ? Boolean(b.pass ?? b.passed) : null;
        const aPass = a ? Boolean(a.pass ?? a.passed) : null;
        const rowCls = bPass === false && aPass === true
          ? 'cmp-check-fixed'
          : bPass === true && aPass === false
            ? 'cmp-check-regressed'
            : bPass === false && aPass === false
              ? 'cmp-check-failing'
              : '';
        const tr = element('tr', undefined, rowCls);
        tr.dataset.checkId = key;

        const tdName = element('td');
        tdName.dataset.label = t('compare.assertionColCheck');
        const label = a?.label || b?.label || a?.name || b?.name || key;
        tdName.append(element('strong', label));
        if (label !== key) tdName.append(document.createTextNode(' '), element('code', key));

        const buildSideCell = (check, colLabel) => {
          const td = element('td');
          td.dataset.label = colLabel;
          if (!check) { td.append(element('span', '—', 'muted')); return td; }
          const pass = Boolean(check.pass ?? check.passed);
          td.append(element('span', pass ? '✓ PASS' : '× FAIL', pass ? 'badge badge-ok' : 'badge badge-danger'));
          const reason = check.reason || check.message;
          if (reason) td.append(element('small', reason, 'small muted'));
          return td;
        };

        tr.append(tdName, buildSideCell(b, t('compare.assertionColBefore')), buildSideCell(a, t('compare.assertionColAfter')));
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      wrap.append(tbl);
      host.append(wrap);
    }

    if (bFailures.length || aFailures.length) {
      const failBox = element('div', undefined, 'compare-failures-grid');
      for (const [sideTitle, list] of [[t('compare.sideBefore'), bFailures], [t('compare.sideAfter'), aFailures]]) {
        const col = element('div', undefined, 'compare-failure-col');
        col.append(element('strong', `${sideTitle} · ${t('compare.failuresLabel')} (${list.length})`, 'small'));
        if (!list.length) col.append(element('p', '—', 'small muted'));
        else {
          const ul = element('ul', undefined, 'compare-failure-list');
          for (const msg of list) ul.append(element('li', msg));
          col.append(ul);
        }
        failBox.append(col);
      }
      host.append(failBox);
    }
  }

  function renderSideMetadata(sideObj, isRoleStep) {
    const strip = element('div', undefined, 'compare-meta-strip');
    if (!sideObj) return strip;
    const elapsed = fmtDuration(sideObj.elapsedMs);
    strip.append(element('span', elapsed));

    const inTok = isRoleStep ? sideObj.inputTokens : sideObj.usage?.inputTokens;
    const outTok = isRoleStep ? sideObj.outputTokens : sideObj.usage?.outputTokens;
    if (typeof inTok === 'number' || typeof outTok === 'number') {
      strip.append(element('span', `${fmtTokens(inTok)}/${fmtTokens(outTok)} tok`));
    }

    const costVal = isRoleStep ? sideObj.estimatedCost : sideObj.usage?.estimatedCost;
    const currVal = isRoleStep ? sideObj.currency : sideObj.usage?.currency;
    const costStr = fmtCost(costVal, currVal);
    strip.append(element('span', costStr || t('compare.unpriced')));

    const skills = isRoleStep
      ? (sideObj.skillsUsed || [])
      : [...new Set((sideObj.roleSteps || []).flatMap((s) => s.skillsUsed || []))];
    if (skills.length) strip.append(element('span', `${t('compare.skillsLabel')}: ${skills.join(', ')}`));

    const tools = isRoleStep
      ? (sideObj.toolCalls || [])
      : (sideObj.roleSteps || []).flatMap((s) => s.toolCalls || []);
    if (tools.length) {
      const summary = tools.slice(0, 6).map((call) => {
        if (typeof call === 'string') return call;
        const name = call.tool || call.name || 'tool';
        const target = call.target || call.path || call.skillName || '';
        return target ? `${name}(${target})` : name;
      }).join(', ');
      strip.append(element('span', `${t('compare.toolsLabel')}: ${summary}${tools.length > 6 ? ` +${tools.length - 6}` : ''}`));
    }

    if (isRoleStep && sideObj.bloatCount > 0) {
      strip.append(element('span', t('compare.bloatBadge', { count: sideObj.bloatCount }), 'badge badge-danger'));
    }
    if (sideObj.truncated) {
      strip.append(element('span', t('compare.truncatedBadge'), 'badge badge-warn'));
    }
    return strip;
  }

  function resolveDrawerTexts(detail) {
    const isRole = cmp.caseRole !== 'all';
    const bSide = isRole ? findRoleStep(detail?.before, cmp.caseRole) : detail?.before;
    const aSide = isRole ? findRoleStep(detail?.after, cmp.caseRole) : detail?.after;

    const artifactPaths = [];
    const seenPaths = new Set();
    for (const side of [bSide, aSide]) {
      for (const art of side?.artifacts || []) {
        if (art?.path && !seenPaths.has(art.path)) {
          seenPaths.add(art.path);
          artifactPaths.push(art.path);
        }
      }
    }

    const artWrap = $('compare-artifact-wrap');
    const artSel = $('compare-artifact-select');
    if (artWrap && artSel) {
      if (artifactPaths.length) {
        artWrap.hidden = false;
        artSel.replaceChildren();
        const defaultOpt = element('option', isRole ? t('compare.artifactStepOutput') : t('compare.artifactCaseOutput'));
        defaultOpt.value = '__output__';
        artSel.append(defaultOpt);
        for (const p of artifactPaths) {
          const opt = element('option', p);
          opt.value = p;
          artSel.append(opt);
        }
        if (cmp.artifactPath !== '__output__' && !artifactPaths.includes(cmp.artifactPath)) {
          cmp.artifactPath = '__output__';
        }
        artSel.value = cmp.artifactPath;
      } else {
        artWrap.hidden = true;
        cmp.artifactPath = '__output__';
      }
    }

    let beforeText = bSide?.output || '';
    let afterText = aSide?.output || '';
    let beforeArtifact = null;
    let afterArtifact = null;
    if (cmp.artifactPath !== '__output__') {
      beforeArtifact = (bSide?.artifacts || []).find((a) => a.path === cmp.artifactPath) || null;
      afterArtifact = (aSide?.artifacts || []).find((a) => a.path === cmp.artifactPath) || null;
      beforeText = beforeArtifact?.preview ?? '';
      afterText = afterArtifact?.preview ?? '';
    }
    return { isRole, bSide, aSide, beforeText, afterText, beforeArtifact, afterArtifact };
  }

  function renderSplitPane(detail, resolved) {
    const split = element('div', undefined, 'compare-split-grid');
    const sides = [
      {
        title: `${t('compare.sideBefore')} · ${detail.baselineRun?.label || detail.baselineRun?.variant || ''}`,
        statusBadge: detail.before?.passed ? { text: 'PASS', cls: 'badge badge-ok' } : { text: 'FAIL', cls: 'badge badge-danger' },
        sideObj: resolved.bSide,
        text: resolved.beforeText,
        artifact: resolved.beforeArtifact,
        testId: 'compare-pane-before',
      },
      {
        title: `${t('compare.sideAfter')} · ${detail.candidateRun?.label || detail.candidateRun?.variant || ''}`,
        statusBadge: detail.after?.passed ? { text: 'PASS', cls: 'badge badge-ok' } : { text: 'FAIL', cls: 'badge badge-danger' },
        sideObj: resolved.aSide,
        text: resolved.afterText,
        artifact: resolved.afterArtifact,
        testId: 'compare-pane-after',
      },
    ];
    for (const side of sides) {
      const pane = element('div', undefined, 'compare-side-pane');
      pane.dataset.testid = side.testId;
      const head = element('div', undefined, 'compare-pane-head');
      head.append(element('strong', side.title), element('span', side.statusBadge.text, side.statusBadge.cls));
      pane.append(head, renderSideMetadata(side.sideObj, resolved.isRole));
      if (side.artifact?.sha256) {
        const artMeta = element('div', undefined, 'small muted compare-artifact-meta');
        artMeta.append(element('code', side.artifact.path), document.createTextNode(` · sha256 ${side.artifact.sha256.slice(0, 12)}`));
        if (side.artifact.truncated) artMeta.append(document.createTextNode(' '), element('span', t('compare.truncatedBadge'), 'badge badge-warn'));
        pane.append(artMeta);
      }
      const pre = element('pre', side.text || t('compare.noOutput'), `compare-output-pre${side.text ? '' : ' muted'}`);
      pane.append(pre);
      split.append(pane);
    }
    return split;
  }

  function isVideoCase(detail) { return Boolean(detail?.before?.video || detail?.after?.video); }
  function updateVideoBlindUi(detail) {
    const video = isVideoCase(detail);
    $('compare-role-tabs')?.classList.toggle('video-hidden', video);
    $('compare-view-toggle')?.classList.toggle('video-hidden', video);
    $('compare-artifact-wrap')?.classList.toggle('video-hidden', video);
  }

  async function mediaGrant(sha256) {
    const cached = cmp.mediaGrants.get(sha256);
    if (cached && cached.expiresAt > Date.now() + 15000) return cached.url;
    if (cmp.mediaGrantPromises.has(sha256)) return cmp.mediaGrantPromises.get(sha256);
    const promise = api('/admin/evals/video-media/grants', { method: 'POST', body: { sha256 } })
      .then((grant) => { if (!cmp.blindStarting && !cmp.blindReviewId) cmp.mediaGrants.set(sha256, grant); return grant.url; })
      .finally(() => cmp.mediaGrantPromises.delete(sha256));
    cmp.mediaGrantPromises.set(sha256, promise);
    return promise;
  }
  function attachVideoMedia(node, sha256, status, property = 'src') {
    mediaGrant(sha256).then((url) => {
      if (!node.isConnected) return;
      node[property] = url;
      if (node.tagName === 'VIDEO' && property === 'src') node.load();
    }).catch((error) => { if (status?.isConnected) status.textContent = t('compare.videoMediaError', { error: error.message }); });
  }
  function videoSummaryText(summary) {
    if (!summary) return t('compare.videoMissing');
    return t('compare.videoSummary', { mean: summary.meanScore ?? '—', lowest: summary.lowestScore ?? '—',
      blocked: summary.qcBlockCount, scored: summary.scoredCount, total: summary.variantCount });
  }
  function renderVideoVariant(detail, sideKey, variantId) {
    const caseRecord = sideKey === 'before' ? detail.before : detail.after;
    const run = sideKey === 'before' ? detail.baselineRun : detail.candidateRun;
    const variant = caseRecord?.video?.variants?.find((item) => item.variantId === variantId);
    const pane = element('section', undefined, 'compare-video-pane');
    pane.dataset.testid = `compare-video-pane-${sideKey}-${variantId}`;
    const sideName = `${sideKey === 'before' ? t('compare.sideBefore') : t('compare.sideAfter')} · ${run.label || run.variant || run.id}`;
    pane.append(element('h5', sideName, 'compare-video-side-label'));
    if (!variant) { pane.append(element('p', t('compare.videoMissing'), 'small muted')); return pane; }
    const mp4 = variant.artifacts.mp4, cover = variant.artifacts.cover;
    const player = element('video');
    player.controls = true; player.playsInline = true; player.preload = 'metadata';
    player.dataset.testid = `compare-video-player-${sideKey}-${variantId}`;
    const mediaStatus = element('span', '', 'small muted');
    mediaStatus.setAttribute('role', 'status');
    attachVideoMedia(player, mp4.sha256, mediaStatus);
    attachVideoMedia(player, cover.sha256, mediaStatus, 'poster');
    player.addEventListener('error', () => {
      const grant = cmp.mediaGrants.get(mp4.sha256);
      if (!grant || grant.expiresAt > Date.now()) return;
      cmp.mediaGrants.delete(mp4.sha256);
      const resumeAt = player.currentTime;
      player.addEventListener('loadedmetadata', () => { if (resumeAt > 0) player.currentTime = resumeAt; }, { once: true });
      attachVideoMedia(player, mp4.sha256, mediaStatus);
    });
    const coverImage = element('img');
    coverImage.alt = t('compare.videoCover', { id: variantId });
    coverImage.loading = 'lazy';
    coverImage.dataset.testid = `compare-video-cover-${sideKey}-${variantId}`;
    attachVideoMedia(coverImage, cover.sha256, mediaStatus);
    const media = element('div', undefined, 'compare-video-media');
    media.append(player, coverImage);
    pane.append(media, mediaStatus);
    const facts = element('dl', undefined, 'compare-video-facts');
    for (const [label, value] of [
      [t('compare.videoDuration'), `${mp4.durationSec} s`],
      [t('compare.videoClips'), variant.edlSummary.clipCount],
      [t('compare.videoEdl'), variant.edlSummary.summary],
      [t('compare.videoCost'), fmtCost(variant.cost.amount, variant.cost.currency) || t('compare.unpriced')],
      [t('compare.videoCostSource'), variant.cost.cost_source],
    ]) facts.append(element('dt', label), element('dd', value));
    pane.append(facts, element('h6', t('compare.videoQc'), 'compare-video-subhead'));
    const qcTable = element('table', undefined, 'data-table compare-video-qc');
    const head = element('thead'), headRow = element('tr');
    for (const label of [t('compare.videoQcCheck'), t('compare.videoQcRaw'), t('compare.videoQcVerdict')]) headRow.append(element('th', label));
    head.append(headRow);
    const body = element('tbody');
    for (const check of variant.qc) {
      const row = element('tr');
      row.append(element('td', check.id), element('td', `${check.rawValue === null ? 'null' : check.rawValue}${check.unit ? ` ${check.unit}` : ''}`),
        element('td', check.verdict, check.verdict === 'BLOCK' ? 'danger' : 'ok'));
      body.append(row);
    }
    qcTable.append(head, body); pane.append(qcTable);
    const saved = detail.videoScores?.find((item) => item.runId === run.id && item.variantId === variantId && item.artifactSha256 === mp4.sha256);
    const form = element('form', undefined, 'compare-video-score-form');
    form.dataset.testid = `compare-video-score-${sideKey}-${variantId}`;
    const scoreLabel = element('label', t('compare.videoScore'));
    const select = element('select'); select.required = true;
    const placeholder = element('option', '—'); placeholder.value = ''; select.append(placeholder);
    for (let n = 1; n <= 5; n++) { const option = element('option', n); option.value = String(n); select.append(option); }
    select.value = saved ? String(saved.score) : '';
    select.dataset.testid = `compare-video-score-value-${sideKey}-${variantId}`;
    scoreLabel.append(select);
    const commentLabel = element('label', t('compare.videoComment'));
    const comment = element('textarea'); comment.required = true; comment.maxLength = 2000; comment.rows = 2;
    comment.placeholder = t('compare.videoCommentPlaceholder'); comment.value = saved?.comment || '';
    comment.dataset.testid = `compare-video-comment-${sideKey}-${variantId}`;
    commentLabel.append(comment);
    const save = element('button', t('compare.videoSaveScore'), 'button primary compact-btn'); save.type = 'submit';
    save.dataset.testid = `compare-video-save-${sideKey}-${variantId}`;
    const receipt = element('p', saved ? t('compare.videoSaved', { reviewer: app.user?.username || saved.reviewerId,
      time: new Date(saved.updatedAt).toLocaleString(), blind: saved.blind ? t('compare.videoBlindBadge') : '' }) : t('compare.videoNotScored'), 'small muted');
    receipt.dataset.testid = `compare-video-receipt-${sideKey}-${variantId}`;
    form.append(scoreLabel, commentLabel, save, receipt);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api('/admin/evals/compare/video-score', { method: 'POST', body: {
          runId: run.id, caseId: detail.caseId, variantId, artifactSha256: mp4.sha256,
          score: Number(select.value), comment: comment.value,
        } });
        await selectComparisonCase(detail.caseId, { keepForm: true });
      } catch (error) { receipt.textContent = error.message; receipt.classList.add('danger'); save.disabled = false; }
    });
    pane.append(form);
    return pane;
  }
  function renderVideoStage(detail) {
    const stage = $('compare-diff-stage');
    const order = ['before', 'after'];
    const summaryRow = element('div', undefined, 'compare-video-summary-grid');
    order.forEach((sideKey) => {
      const run = sideKey === 'before' ? detail.baselineRun : detail.candidateRun;
      const summary = detail.videoSummary?.[sideKey];
      const box = element('div', undefined, 'compare-video-summary');
      box.dataset.testid = `compare-video-summary-${sideKey}`;
      box.append(element('strong', `${sideKey === 'before' ? t('compare.sideBefore') : t('compare.sideAfter')} · ${run.label || run.variant || run.id}`),
        element('span', videoSummaryText(summary), 'small'));
      if (summary && summary.scoredCount < summary.variantCount) box.append(element('span', t('compare.videoIncomplete'), 'small muted'));
      summaryRow.append(box);
    });
    stage.append(summaryRow);
    const ids = [...new Set([...(detail.before?.video?.variants || []), ...(detail.after?.video?.variants || [])].map((item) => item.variantId))].sort();
    for (const variantId of ids) {
      const group = element('section', undefined, 'compare-video-variant');
      group.dataset.testid = `compare-video-variant-${variantId}`;
      group.append(element('h4', t('compare.videoVariant', { id: variantId })));
      const grid = element('div', undefined, 'compare-video-grid');
      order.forEach((sideKey) => grid.append(renderVideoVariant(detail, sideKey, variantId)));
      group.append(grid); stage.append(group);
    }
  }

  function mountBlindShell() {
    const card = $('compare-card');
    if (!card || standardCardChildren) return;
    const evaluationView = $('eval-view');
    if (evaluationView && !standardEvaluationChildren) {
      standardEvaluationChildren = [...evaluationView.childNodes];
      evaluationView.replaceChildren(card);
    }
    for (const id of ['compare-baseline-select', 'compare-candidate-select', 'compare-compat-banner',
      'compare-kpi-grid', 'compare-bucket-filters', 'compare-case-matrix', 'compare-role-tabs',
      'compare-assertions', 'compare-diff-stage', 'compare-empty']) $(id)?.replaceChildren();
    for (const id of ['compare-drawer-title', 'compare-drawer-case-id', 'compare-drawer-badge']) {
      if ($(id)) $(id).textContent = '';
    }
    for (const id of ['compare-review-note', 'compare-import-json', 'compare-review-status', 'compare-import-status']) {
      const node = $(id);
      if (node) { if ('value' in node) node.value = ''; else node.textContent = ''; }
    }
    standardCardChildren = [...card.childNodes];
    card.replaceChildren();
    const shell = element('section', undefined, 'compare-blind-shell');
    shell.id = 'compare-blind-shell';
    shell.dataset.testid = 'compare-blind-shell';
    card.append(shell);
  }
  function restoreStandardCard() {
    if (standardCardChildren) {
      $('compare-card')?.replaceChildren(...standardCardChildren);
      standardCardChildren = null;
    }
    if (standardEvaluationChildren) {
      $('eval-view')?.replaceChildren(...standardEvaluationChildren);
      standardEvaluationChildren = null;
    }
    i18n?.applyStatic?.($('eval-view'));
  }
  function renderBlindPane(detail, side, variantId) {
    const variant = side?.variants?.find((item) => item.variantId === variantId);
    const pane = element('section', undefined, 'compare-video-pane');
    pane.dataset.testid = `blind-pane-${side.side}-${variantId}`;
    pane.append(element('h5', side.side, 'compare-video-side-label'));
    if (!variant) { pane.append(element('p', t('compare.videoMissing'), 'small muted')); return pane; }
    const media = element('div', undefined, 'compare-video-media');
    const player = element('video');
    player.controls = true; player.playsInline = true; player.preload = 'metadata';
    player.src = variant.mp4.url; player.poster = variant.cover.url;
    player.dataset.testid = `blind-player-${side.side}-${variantId}`;
    player.addEventListener('error', () => {
      if (Date.now() >= variant.mp4.expiresAt) loadBlindReview();
    });
    const cover = element('img');
    cover.src = variant.cover.url; cover.alt = t('compare.videoCover', { id: variantId });
    cover.loading = 'lazy'; cover.dataset.testid = `blind-cover-${side.side}-${variantId}`;
    media.append(player, cover); pane.append(media);
    const facts = element('dl', undefined, 'compare-video-facts');
    for (const [label, value] of [
      [t('compare.videoDuration'), `${variant.mp4.durationSec} s`],
      [t('compare.videoClips'), variant.edlSummary.clipCount],
    ]) facts.append(element('dt', label), element('dd', value));
    pane.append(facts, element('h6', t('compare.videoQc'), 'compare-video-subhead'));
    const qcTable = element('table', undefined, 'data-table compare-video-qc');
    const head = element('thead'), headRow = element('tr');
    for (const label of [t('compare.videoQcCheck'), t('compare.videoQcRaw')]) headRow.append(element('th', label));
    head.append(headRow);
    const body = element('tbody');
    for (const check of variant.qc) {
      const row = element('tr');
      row.append(element('td', check.id), element('td', `${check.rawValue === undefined ? '—' : check.rawValue === null ? 'null' : check.rawValue}${check.unit ? ` ${check.unit}` : ''}`));
      body.append(row);
    }
    qcTable.append(head, body); pane.append(qcTable);
    const form = element('form', undefined, 'compare-video-score-form');
    form.dataset.testid = `blind-score-${side.side}-${variantId}`;
    const scoreLabel = element('label', t('compare.videoScore'));
    const select = element('select'); select.required = true;
    const placeholder = element('option', '—'); placeholder.value = ''; select.append(placeholder);
    for (let n = 1; n <= 5; n++) { const option = element('option', n); option.value = String(n); select.append(option); }
    select.value = variant.score ? String(variant.score.value) : '';
    select.dataset.testid = `blind-score-value-${side.side}-${variantId}`;
    scoreLabel.append(select);
    const commentLabel = element('label', t('compare.videoComment'));
    const comment = element('textarea'); comment.required = true; comment.maxLength = 2000; comment.rows = 2;
    comment.placeholder = t('compare.videoCommentPlaceholder'); comment.value = variant.score?.comment || '';
    comment.dataset.testid = `blind-comment-${side.side}-${variantId}`;
    commentLabel.append(comment);
    const save = element('button', t('compare.videoSaveScore'), 'button primary compact-btn'); save.type = 'submit';
    save.dataset.testid = `blind-save-${side.side}-${variantId}`;
    const receipt = element('p', variant.score ? t('compare.videoSaved', { reviewer: variant.score.reviewer,
      time: new Date(variant.score.updatedAt).toLocaleString(), blind: t('compare.videoBlindBadge') }) : t('compare.videoNotScored'), 'small muted');
    receipt.dataset.testid = `blind-receipt-${side.side}-${variantId}`;
    form.append(scoreLabel, commentLabel, save, receipt);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); save.disabled = true;
      try {
        await api('/admin/evals/compare/blind/score', { method: 'POST', body: {
          reviewId: detail.reviewId, side: side.side, variantId,
          score: Number(select.value), comment: comment.value,
        } });
        await loadBlindReview();
      } catch (error) { receipt.textContent = error.message; receipt.classList.add('danger'); save.disabled = false; }
    });
    pane.append(form);
    return pane;
  }
  function renderBlindView() {
    mountBlindShell();
    const shell = $('compare-blind-shell');
    if (!shell) return;
    shell.replaceChildren();
    const detail = cmp.blindDetail;
    shell.append(element('h2', t('compare.blindHeading')));
    if (!detail) { shell.append(element('p', t('compare.blindLoading'), 'small muted')); return; }
    shell.append(element('p', t('compare.blindProgress', { scored: detail.scoredCount, total: detail.totalCount }), 'small muted'));
    const reveal = element('button', t('compare.blindReveal'), 'button primary compact-btn');
    reveal.type = 'button'; reveal.disabled = !detail.complete; reveal.dataset.testid = 'blind-reveal';
    reveal.addEventListener('click', async () => {
      reveal.disabled = true;
      try {
        const mapping = await api('/admin/evals/compare/blind/reveal', { method: 'POST', body: { reviewId: detail.reviewId } });
        sessionStorage.removeItem(blindStorageKey);
        cmp.blindReviewId = null; cmp.blindDetail = null; cmp.blindRequested = false;
        restoreStandardCard();
        if ($('compare-blind-next')) $('compare-blind-next').checked = false;
        cmp.baselineRunId = mapping.baselineRunId; cmp.candidateRunId = mapping.candidateRunId;
        await refreshComparisonRuns({ background: false, forceCompare: true });
        await selectComparisonCase(mapping.caseId);
        if (!lastEvalData) await refreshEvaluation();
      } catch (error) { notice(error.message, true); reveal.disabled = false; }
    });
    shell.append(reveal);
    const ids = [...new Set(detail.sides.flatMap((side) => side.variants.map((variant) => variant.variantId)))].sort();
    for (const variantId of ids) {
      const group = element('section', undefined, 'compare-video-variant');
      group.dataset.testid = `blind-variant-${variantId}`;
      group.append(element('h4', t('compare.videoVariant', { id: variantId })));
      const grid = element('div', undefined, 'compare-video-grid');
      for (const side of detail.sides) grid.append(renderBlindPane(detail, side, variantId));
      group.append(grid); shell.append(group);
    }
  }
  async function loadBlindReview() {
    if (!cmp.blindReviewId) return false;
    try {
      const detail = await api(`/admin/evals/compare/blind/${encodeURIComponent(cmp.blindReviewId)}`);
      if (detail.reviewId !== cmp.blindReviewId) return false;
      cmp.blindDetail = detail;
      renderBlindView();
      return true;
    } catch (error) {
      if (error.status === 404) {
        sessionStorage.removeItem(blindStorageKey);
        cmp.blindReviewId = null; cmp.blindDetail = null;
        restoreStandardCard();
      } else notice(error.message, true);
      return false;
    }
  }
  async function startBlindCase(caseId) {
    const pair = { baselineRunId: cmp.baselineRunId, candidateRunId: cmp.candidateRunId, caseId };
    cmp.blindStarting = true; cmp.compareSeq++; cmp.caseSeq++;
    mountBlindShell();
    cmp.runs = []; cmp.runsSignature = ''; cmp.comparison = null; cmp.caseDetail = null;
    cmp.selectedCaseId = null; cmp.baselineRunId = null; cmp.candidateRunId = null;
    cmp.reviewDecision = null; cmp.reviewDirty = false;
    cmp.mediaGrants.clear(); cmp.mediaGrantPromises.clear();
    renderBlindView();
    let response;
    try { response = await api('/admin/evals/compare/blind/start', { method: 'POST', body: pair }); }
    catch (error) {
      cmp.blindStarting = false; cmp.blindRequested = false;
      restoreStandardCard();
      cmp.baselineRunId = pair.baselineRunId; cmp.candidateRunId = pair.candidateRunId;
      notice(error.message, true);
      await refreshComparisonRuns({ background: false, forceCompare: true });
      return;
    }
    cmp.blindStarting = false; cmp.blindReviewId = response.reviewId;
    sessionStorage.setItem(blindStorageKey, response.reviewId);
    await loadBlindReview();
  }

  function renderDiffStage() {
    const stage = $('compare-diff-stage');
    if (!stage || !cmp.caseDetail) return;
    stage.replaceChildren();
    const detail = cmp.caseDetail;
    if (isVideoCase(detail)) { renderVideoStage(detail); return; }
    const resolved = resolveDrawerTexts(detail);

    if ($('compare-view-split') && $('compare-view-diff')) {
      $('compare-view-split').classList.toggle('active', cmp.viewMode === 'side-by-side');
      $('compare-view-split').setAttribute('aria-pressed', String(cmp.viewMode === 'side-by-side'));
      $('compare-view-diff').classList.toggle('active', cmp.viewMode === 'line-diff');
      $('compare-view-diff').setAttribute('aria-pressed', String(cmp.viewMode === 'line-diff'));
    }

    if (cmp.viewMode === 'side-by-side') {
      stage.append(renderSplitPane(detail, resolved));
      return;
    }

    const diff = computeLineDiff(resolved.beforeText, resolved.afterText, MAX_LCS_DIFF_LINES);
    if (diff.fallback) {
      stage.append(element('div', t('compare.diffTooLarge', { cap: diff.cap }), 'compare-compat-banner warn'));
      stage.append(renderSplitPane(detail, resolved));
      return;
    }

    const metaRow = element('div', undefined, 'compare-diff-meta-grid');
    for (const [label, sideObj] of [[`${t('compare.sideBefore')}`, resolved.bSide], [`${t('compare.sideAfter')}`, resolved.aSide]]) {
      const box = element('div', undefined, 'compare-diff-meta-box');
      box.append(element('strong', label, 'small'), renderSideMetadata(sideObj, resolved.isRole));
      metaRow.append(box);
    }
    stage.append(metaRow);

    const summaryText = diff.added === 0 && diff.removed === 0
      ? t('compare.diffIdentical')
      : t('compare.diffSummary', { added: diff.added, removed: diff.removed, same: diff.same });
    const hunks = buildDiffHunks(diff.lines, 3);
    const diffHeader = element('div', undefined, 'compare-diff-header');
    diffHeader.append(element('div', summaryText, 'compare-diff-summary small muted'));
    if (hunks.foldable) {
      const toggleBtn = element(
        'button',
        cmp.diffFolded ? t('compare.diffExpandAll') : t('compare.diffChangesOnly'),
        'button quiet compact-btn compare-diff-fold-btn',
      );
      toggleBtn.type = 'button';
      toggleBtn.id = 'compare-diff-fold-toggle';
      toggleBtn.dataset.testid = 'compare-diff-fold-toggle';
      toggleBtn.setAttribute('aria-pressed', String(!cmp.diffFolded));
      toggleBtn.addEventListener('click', () => {
        cmp.diffFolded = !cmp.diffFolded;
        cmp.expandedFolds.clear();
        renderDiffStage();
      });
      diffHeader.append(toggleBtn);
    }
    stage.append(diffHeader);

    const diffBox = element('div', undefined, 'compare-diff-box');
    diffBox.dataset.testid = 'compare-line-diff';
    const appendDiffLines = (entries) => {
      for (const entry of entries) {
        const lineEl = element('div', undefined, `diff-line diff-${entry.type}`);
        const gutter = element('span', entry.type === 'add' ? '+' : entry.type === 'del' ? '-' : ' ', 'diff-gutter');
        const oldNum = element('span', entry.oldLine === null ? '' : String(entry.oldLine), 'diff-lno');
        const newNum = element('span', entry.newLine === null ? '' : String(entry.newLine), 'diff-lno');
        const code = element('span', entry.text, 'diff-text');
        lineEl.append(oldNum, newNum, gutter, code);
        diffBox.append(lineEl);
      }
    };
    if (!diff.lines.length) {
      diffBox.append(element('p', t('compare.noOutput'), 'small muted'));
    } else if (!cmp.diffFolded || !hunks.foldable) {
      appendDiffLines(diff.lines);
    } else {
      for (const block of hunks.blocks) {
        if (block.kind === 'lines' || cmp.expandedFolds.has(block.id)) {
          appendDiffLines(block.lines);
        } else {
          const foldBtn = element('button', t('compare.diffFoldedLines', { count: block.count }), 'diff-fold-row');
          foldBtn.type = 'button';
          foldBtn.dataset.testid = 'compare-diff-fold-row';
          foldBtn.dataset.foldId = String(block.id);
          foldBtn.addEventListener('click', () => {
            cmp.expandedFolds.add(block.id);
            renderDiffStage();
          });
          diffBox.append(foldBtn);
        }
      }
    }
    stage.append(diffBox);
  }

  function renderCaseDrawer() {
    const drawer = $('compare-drawer');
    if (!drawer) return;
    if (!cmp.selectedCaseId || !cmp.caseDetail) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    const detail = cmp.caseDetail;
    const bm = bucketMeta(detail.bucket);
    if ($('compare-drawer-badge')) {
      $('compare-drawer-badge').textContent = bm.text;
      $('compare-drawer-badge').className = bm.cls;
    }
    if ($('compare-drawer-title')) $('compare-drawer-title').textContent = detail.title || detail.caseId;
    if ($('compare-drawer-case-id')) $('compare-drawer-case-id').textContent = detail.caseId;

    // Role switcher capsules
    const tabs = $('compare-role-tabs');
    if (tabs) {
      tabs.replaceChildren();
      const roles = extractCaseRoles(detail);
      if (cmp.caseRole !== 'all' && !roles.includes(cmp.caseRole)) cmp.caseRole = 'all';

      const allBtn = element('button', t('compare.roleAll'), `compare-role-tab${cmp.caseRole === 'all' ? ' active' : ''}`);
      allBtn.type = 'button';
      allBtn.role = 'tab';
      allBtn.dataset.role = 'all';
      allBtn.dataset.testid = 'compare-role-tab-all';
      allBtn.setAttribute('aria-selected', String(cmp.caseRole === 'all'));
      allBtn.addEventListener('click', () => {
        if (cmp.caseRole === 'all') return;
        cmp.caseRole = 'all';
        cmp.artifactPath = '__output__';
        cmp.expandedFolds.clear();
        renderCaseDrawer();
        syncReviewFormFromDetail();
      });
      tabs.append(allBtn);

      for (const role of roles) {
        const ind = roleIndicator(detail, role);
        const btn = element('button', undefined, `compare-role-tab${cmp.caseRole === role ? ' active' : ''}`);
        btn.type = 'button';
        btn.role = 'tab';
        btn.dataset.role = role;
        btn.dataset.testid = `compare-role-tab-${role}`;
        btn.setAttribute('aria-selected', String(cmp.caseRole === role));
        btn.append(element('span', roleDisplayName(role)), element('span', ind.symbol, ind.cls));
        btn.addEventListener('click', () => {
          if (cmp.caseRole === role) return;
          cmp.caseRole = role;
          cmp.artifactPath = '__output__';
          cmp.expandedFolds.clear();
          renderCaseDrawer();
          syncReviewFormFromDetail();
        });
        tabs.append(btn);
      }
    }

    updateVideoBlindUi(detail);
    renderAlignedAssertions(detail);
    renderDiffStage();
    syncDecisionButtons();
  }

  function renderComparison() {
    if (cmp.blindStarting || cmp.blindReviewId) { renderBlindView(); return; }
    const emptyBox = $('compare-empty');
    const bodyBox = $('compare-body');
    if (!emptyBox || !bodyBox) return;

    if (!cmp.runs.length) {
      bodyBox.hidden = true;
      emptyBox.hidden = false;
      emptyBox.replaceChildren(
        element('h3', t('compare.emptyTitle')),
        element('p', t('compare.emptyDesc'), 'small muted'),
        element('code', 'npm run eval:compare -- --save-db .data'),
      );
      return;
    }

    emptyBox.hidden = true;
    bodyBox.hidden = false;
    renderRunSelectors();
    if (cmp.comparison) {
      renderCompatBanner();
      renderKpiGrid();
      renderFilterBar();
      renderCaseMatrix();
      renderCaseDrawer();
    }
  }

  async function selectComparisonCase(caseId, { keepForm = false } = {}) {
    if (!cmp.baselineRunId || !cmp.candidateRunId || !caseId) return;
    if (cmp.blindRequested && cmp.comparison?.cases?.find((item) => item.id === caseId)?.video) {
      await startBlindCase(caseId);
      return;
    }
    const seq = ++cmp.caseSeq;
    const token = app.token;
    const isSameCase = cmp.selectedCaseId === caseId;
    cmp.selectedCaseId = caseId;
    if (!isSameCase) {
      cmp.caseRole = cmp.role !== 'all' ? cmp.role : 'all';
      cmp.artifactPath = '__output__';
      cmp.diffFolded = true;
      cmp.expandedFolds.clear();
    }
    renderCaseMatrix();
    const drawer = $('compare-drawer');
    if (drawer) {
      drawer.hidden = false;
      const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      const narrow = typeof window !== 'undefined' && window.innerWidth <= 768;
      drawer.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: narrow ? 'start' : 'nearest' });
    }
    if (!isSameCase && $('compare-diff-stage')) {
      $('compare-diff-stage').replaceChildren(element('p', t('compare.loadingCase'), 'small muted'));
    }
    try {
      const qs = new URLSearchParams({
        baselineRunId: cmp.baselineRunId,
        candidateRunId: cmp.candidateRunId,
        caseId,
      });
      const detail = await api(`/admin/evals/compare/case?${qs.toString()}`);
      if (token !== app.token || seq !== cmp.caseSeq || cmp.blindStarting || cmp.blindReviewId) return;
      cmp.caseDetail = detail;
      renderCaseDrawer();
      if (!keepForm) syncReviewFormFromDetail();
    } catch (error) {
      if (token !== app.token || seq !== cmp.caseSeq) return;
      if ($('compare-diff-stage')) $('compare-diff-stage').replaceChildren(element('p', error.message, 'small danger'));
    }
  }

  async function loadComparison({ preserveDrawer = false } = {}) {
    if (cmp.blindStarting || cmp.blindReviewId) return;
    if (!cmp.baselineRunId || !cmp.candidateRunId) {
      cmp.comparison = null;
      renderComparison();
      return;
    }
    const seq = ++cmp.compareSeq;
    const token = app.token;
    try {
      const qs = new URLSearchParams({
        baselineRunId: cmp.baselineRunId,
        candidateRunId: cmp.candidateRunId,
      });
      if (cmp.bucket && cmp.bucket !== 'all') qs.set('bucket', cmp.bucket);
      if (cmp.role && cmp.role !== 'all') qs.set('role', cmp.role);
      const data = await api(`/admin/evals/compare?${qs.toString()}`);
      if (token !== app.token || seq !== cmp.compareSeq || cmp.blindStarting || cmp.blindReviewId) return;
      cmp.comparison = data;
      if (!preserveDrawer) {
        cmp.selectedCaseId = null;
        cmp.caseDetail = null;
      } else if (cmp.selectedCaseId && !data.cases?.some((item) => item.id === cmp.selectedCaseId)) {
        // Keep drawer open if the case still exists in the run pair; otherwise clear if switching run pair.
        if (cmp.caseDetail?.baselineRun?.id !== cmp.baselineRunId || cmp.caseDetail?.candidateRun?.id !== cmp.candidateRunId) {
          cmp.selectedCaseId = null;
          cmp.caseDetail = null;
        }
      }
      renderComparison();
    } catch (error) {
      if (token !== app.token || seq !== cmp.compareSeq) return;
      notice(error.message, true);
    }
  }

  async function refreshComparisonRuns({ background = false, forceCompare = false } = {}) {
    if (app.user?.role !== 'admin') return;
    if (cmp.blindStarting) return;
    if (!cmp.blindReviewId) cmp.blindReviewId = sessionStorage.getItem(blindStorageKey);
    if (cmp.blindReviewId) {
      mountBlindShell();
      if (await loadBlindReview()) return;
      if (cmp.blindReviewId) return;
    }
    const token = app.token;
    try {
      const data = await api('/admin/evals/runs');
      if (token !== app.token || cmp.blindStarting || cmp.blindReviewId) return;
      const runs = Array.isArray(data?.runs) ? data.runs : [];
      const sig = JSON.stringify(runs.map((r) => [r.id, r.label, r.createdAt]));
      const changed = sig !== cmp.runsSignature;
      cmp.runs = runs;
      cmp.runsSignature = sig;

      if (!runs.length) {
        cmp.baselineRunId = null;
        cmp.candidateRunId = null;
        cmp.comparison = null;
        cmp.selectedCaseId = null;
        cmp.caseDetail = null;
        renderComparison();
        return;
      }

      const ids = new Set(runs.map((r) => r.id));
      let selectionChanged = false;
      if (!cmp.baselineRunId || !ids.has(cmp.baselineRunId) || !cmp.candidateRunId || !ids.has(cmp.candidateRunId)) {
        const pair = pickDefaultRunPair(runs);
        cmp.baselineRunId = pair.baselineId;
        cmp.candidateRunId = pair.candidateId;
        selectionChanged = true;
      }

      if (background && !changed && !selectionChanged && !forceCompare && cmp.comparison) {
        return;
      }

      renderRunSelectors();
      await loadComparison({ preserveDrawer: !selectionChanged });
    } catch (error) {
      if (!background && token === app.token) notice(error.message, true);
    }
  }

  async function submitComparisonReview({ advance = false } = {}) {
    const statusEl = $('compare-review-status');
    if (!cmp.baselineRunId || !cmp.candidateRunId || !cmp.selectedCaseId) return;
    if (!cmp.reviewDecision) {
      if (statusEl) { statusEl.textContent = t('compare.decisionRequired'); statusEl.className = 'small danger'; }
      return;
    }
    const note = ($('compare-review-note')?.value || '').trim();
    if (!note) {
      if (statusEl) { statusEl.textContent = t('compare.noteRequired'); statusEl.className = 'small danger'; }
      return;
    }
    const primaryFailure = $('compare-primary-failure')?.value || null;
    const enqueueTriage = Boolean($('compare-enqueue-triage')?.checked);
    const saveBtn = $('compare-review-save');
    const nextBtn = $('compare-review-save-next');
    if (saveBtn) saveBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    try {
      const payload = {
        baselineRunId: cmp.baselineRunId,
        candidateRunId: cmp.candidateRunId,
        caseId: cmp.selectedCaseId,
        roleScope: cmp.caseRole || 'all',
        decision: cmp.reviewDecision,
        primaryFailure,
        note,
        enqueueTriage,
      };
      const result = await api('/admin/evals/compare/review', { method: 'POST', body: payload });
      cmp.reviewDirty = false;
      if (cmp.caseDetail && result.review) {
        const existing = Array.isArray(cmp.caseDetail.reviews) ? cmp.caseDetail.reviews : [];
        cmp.caseDetail.reviews = [
          result.review,
          ...existing.filter((r) => r.roleScope !== result.review.roleScope),
        ];
      }
      const decisionLabel = reviewBadgeMeta(result.review || { decision: cmp.reviewDecision }).text;
      if (statusEl) {
        statusEl.className = 'small';
        statusEl.textContent = result.triage?.id
          ? t('compare.reviewSavedQueued', { decision: decisionLabel, queueId: result.triage.id.slice(0, 12) })
          : t('compare.reviewSaved', { decision: decisionLabel });
      }
      const prevCases = visibleMatrixCases();
      const currentIdx = prevCases.findIndex((item) => item.id === cmp.selectedCaseId);
      await loadComparison({ preserveDrawer: true });
      if (advance) {
        const updatedCases = visibleMatrixCases();
        const nextItem = (currentIdx >= 0 && updatedCases[currentIdx + 1])
          || updatedCases.find((item) => item.id !== cmp.selectedCaseId)
          || null;
        if (nextItem) await selectComparisonCase(nextItem.id);
      }
    } catch (error) {
      if (statusEl) { statusEl.textContent = error.message; statusEl.className = 'small danger'; }
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (nextBtn) nextBtn.disabled = false;
    }
  }

  // Comparison UI event listeners
  $('compare-refresh-btn')?.addEventListener('click', () => {
    refreshComparisonRuns({ background: false, forceCompare: true });
  });
  $('compare-baseline-select')?.addEventListener('change', (event) => {
    cmp.baselineRunId = event.target.value;
    loadComparison({ preserveDrawer: false });
  });
  $('compare-candidate-select')?.addEventListener('change', (event) => {
    cmp.candidateRunId = event.target.value;
    loadComparison({ preserveDrawer: false });
  });
  $('compare-swap-btn')?.addEventListener('click', () => {
    if (!cmp.baselineRunId || !cmp.candidateRunId) return;
    const prevBase = cmp.baselineRunId;
    cmp.baselineRunId = cmp.candidateRunId;
    cmp.candidateRunId = prevBase;
    renderRunSelectors();
    loadComparison({ preserveDrawer: false });
  });
  $('compare-role-filter')?.addEventListener('change', (event) => {
    cmp.role = event.target.value || 'all';
    loadComparison({ preserveDrawer: true });
  });
  $('compare-unreviewed-only')?.addEventListener('change', (event) => {
    cmp.unreviewedOnly = Boolean(event.target.checked);
    renderCaseMatrix();
  });
  $('compare-blind-next')?.addEventListener('change', (event) => {
    cmp.blindRequested = Boolean(event.target.checked);
  });
  const closeCompareDrawer = ({ restoreFocus = false } = {}) => {
    const prevCaseId = cmp.selectedCaseId;
    cmp.selectedCaseId = null;
    cmp.caseDetail = null;
    renderCaseMatrix();
    if ($('compare-drawer')) $('compare-drawer').hidden = true;
    if (restoreFocus && prevCaseId) {
      const row = document.querySelector(`#compare-case-matrix tr[data-case-id="${CSS.escape(prevCaseId)}"]`);
      row?.focus();
    }
  };
  $('compare-drawer-close')?.addEventListener('click', () => closeCompareDrawer({ restoreFocus: true }));
  $('compare-artifact-select')?.addEventListener('change', (event) => {
    cmp.artifactPath = event.target.value || '__output__';
    cmp.expandedFolds.clear();
    renderDiffStage();
  });
  for (const btnId of ['compare-view-split', 'compare-view-diff']) {
    $(btnId)?.addEventListener('click', (event) => {
      const next = event.currentTarget.dataset.view;
      if (!next || cmp.viewMode === next) return;
      cmp.viewMode = next;
      renderDiffStage();
    });
  }
  for (const btn of document.querySelectorAll('.compare-decision-btn')) {
    btn.addEventListener('click', () => {
      const dec = btn.dataset.decision;
      cmp.reviewDecision = dec;
      cmp.reviewDirty = true;
      syncDecisionButtons();
      if ($('compare-enqueue-triage')) {
        $('compare-enqueue-triage').checked = dec === 'regressed' || dec === 'needs_work';
      }
    });
  }
  $('compare-review-note')?.addEventListener('input', () => { cmp.reviewDirty = true; });
  $('compare-review-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitComparisonReview({ advance: false });
  });
  $('compare-review-save-next')?.addEventListener('click', () => {
    submitComparisonReview({ advance: true });
  });

  // Import panel listeners
  const setImportOpen = (open, { restoreFocus = false } = {}) => {
    if ($('compare-import-panel')) $('compare-import-panel').hidden = !open;
    if (!open && $('compare-import-status')) $('compare-import-status').textContent = '';
    if (!open && restoreFocus) $('compare-import-btn')?.focus();
  };
  $('compare-import-btn')?.addEventListener('click', () => {
    const panel = $('compare-import-panel');
    if (panel) setImportOpen(panel.hidden);
  });
  $('compare-import-close')?.addEventListener('click', () => setImportOpen(false, { restoreFocus: true }));
  $('compare-import-cancel')?.addEventListener('click', () => setImportOpen(false, { restoreFocus: true }));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || app.view !== 'eval') return;
    const importPanel = $('compare-import-panel');
    if (importPanel && !importPanel.hidden) {
      event.preventDefault();
      setImportOpen(false, { restoreFocus: true });
      return;
    }
    const drawer = $('compare-drawer');
    if (drawer && !drawer.hidden) {
      event.preventDefault();
      closeCompareDrawer({ restoreFocus: true });
    }
  });
  $('compare-import-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if ($('compare-import-filename')) $('compare-import-filename').textContent = file.name;
    try {
      const text = await file.text();
      if ($('compare-import-json')) $('compare-import-json').value = text;
      if ($('compare-import-status')) { $('compare-import-status').textContent = ''; $('compare-import-status').className = 'small'; }
    } catch (error) {
      if ($('compare-import-status')) { $('compare-import-status').textContent = error.message; $('compare-import-status').className = 'small danger'; }
    }
    event.target.value = '';
  });
  $('compare-import-panel')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const statusEl = $('compare-import-status');
    const submitBtn = $('compare-import-submit');
    const raw = ($('compare-import-json')?.value || '').trim();
    if (!raw) {
      if (statusEl) { statusEl.textContent = t('compare.importEmpty'); statusEl.className = 'small danger'; }
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      if (statusEl) { statusEl.textContent = t('compare.importInvalidJson', { error: error.message }); statusEl.className = 'small danger'; }
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await api('/admin/evals/runs/import', { method: 'POST', body: parsed });
      if (result.kind === 'eval-compare') {
        cmp.baselineRunId = result.baselineRunId;
        cmp.candidateRunId = result.candidateRunId;
        notice(t('compare.importSuccessPair'));
      } else if (result.runId) {
        if (cmp.candidateRunId && cmp.candidateRunId !== result.runId) {
          cmp.baselineRunId = cmp.candidateRunId;
        }
        cmp.candidateRunId = result.runId;
        notice(t('compare.importSuccessSingle'));
      }
      if ($('compare-import-json')) $('compare-import-json').value = '';
      if ($('compare-import-filename')) $('compare-import-filename').textContent = '';
      setImportOpen(false);
      await refreshComparisonRuns({ background: false, forceCompare: true });
    } catch (error) {
      if (statusEl) { statusEl.textContent = error.message; statusEl.className = 'small danger'; }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  async function refreshEvaluation() {
    if (app.user?.role !== 'admin' || evaluationBusy) return;
    if (cmp.blindStarting || cmp.blindReviewId || sessionStorage.getItem(blindStorageKey)) {
      await refreshComparisonRuns({ background: true });
      return;
    }
    const token = app.token; evaluationBusy = true;
    try {
      const routes = ['/admin/evals', '/admin/flywheel', '/admin/rollout', '/admin/ab-metrics'];
      const results = await Promise.allSettled([...routes.map((route) => api(route)), refreshComparisonRuns({ background: true })]);
      if (token !== app.token) return;
      if (cmp.blindStarting || cmp.blindReviewId) return;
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
    if (cmp.blindReviewId || cmp.blindStarting) { renderBlindView(); return; }
    if (lastEvalData) renderEvaluation(lastEvalData);
    if (lastFlywheelData) renderFlywheel(lastFlywheelData);
    if (lastRolloutData) renderRollout(lastRolloutData, false);
    if (lastAbLive) renderAbLive(lastAbLive);
    if (lastAbSim) renderAbSimulation(lastAbSim);
    renderComparison();
    if (cmp.caseDetail && !cmp.reviewDirty) syncReviewFormFromDetail();
  }

  $('refresh-traces').addEventListener('click', refreshTraces);
  $('refresh-evaluation').addEventListener('click', refreshEvaluation);
  return { reset, refreshContext, refreshTraces, refreshEvaluation, rerender, queueContext, jsonText, scalar };
}
