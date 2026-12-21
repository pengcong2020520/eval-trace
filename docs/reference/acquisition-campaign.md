# 多用户获客闭环评测

用 8 位模拟用户测试智能体如何承接抖音、小红书和 B 站的线索。先试中医答疑，课程场景保留用于回归。运行完成后，先看对话报告 `report.html`。同一目录还保存完整数据 `run.json`、空白标注文件 `human-review.json` 和事件台账 `ledger.sqlite`。

流程从模拟平台帖子开始，经 HTTP 采集、账号去重、队列、真实 Agent、受控渠道执行和客户回应，直到停止、转人工或交付测试福利。客户回复与回执由独立模拟器生成，Agent 不能预先读取演员策略或评分真值。

```mermaid
flowchart LR
  U[8个模拟用户发布帖子] --> P[3个平台分页HTTP]
  P --> C[采集原文和游标]
  C --> Q[按平台账号去重入队]
  Q --> A[4个隔离操作者中的客户独立会话]
  A --> X[校验JSON动作并请求模拟渠道]
  X --> R[客户回应和渠道回执]
  R --> Q
  X --> E[SQLite事件台账与运行时核验]
  A --> E
  E --> J[完整客户轨迹的语义初评与人工复核]
```

## 在本地运行一次评测

只想检查采集、队列和对话报告时，在仓库根目录执行 `node --test tests/acquisition-*.test.mjs`。这些测试使用本地数据，不调用付费模型。

> [!NOTE]
> 下方的完整评测和语义初评会使用真实模型额度。需要限制为免费模型时，可在两种模式下传入 `--model subq-savant-1.4-free`。

### 先试中医答疑

启动应用后，在浏览器打开 `/consult`。选「睡眠记录」，说说半夜醒来后的感受，选择继续站内答疑或申请模拟一对一。确认进入后可以继续提问，编辑、下载就医前记录。页面用本地规则演练，刷新后清空。只有你主动选择时间并导入日历，才会生成一次个人提醒。请使用虚构信息。

### 用自己的资料试聊

准备好 Node.js 24、带 SQLite FTS5 的 Python 3 和 OpenCode Go 登录状态。将压缩包路径换成自己的文件。构建脚本只读原文件，拒绝覆盖已有库。资料包和数据库都应留在本地。

```bash
python3 scripts/build-tcm-library.py /path/to/notes.zip .project-inputs/library.sqlite
APP_TCM_LIBRARY="$PWD/.project-inputs/library.sqlite" npm start
```

用管理员账号登录[本机答疑页](http://127.0.0.1:4317/knowledge)。先搜索“起居有常”，再用虚构情境试聊。检索在本机完成。试聊须勾选同意，模拟问题、用户自述、相关历史和少量引文会发给 OpenCode 免费模型。模型不可用时会提示失败。请勿输入真实病历或个人信息。

点气泡下的“查看依据”，可核对这一轮的画像、原文位置或补充说明。试着把“三点醒”改为“四点醒”，看记录怎样更新。申请邀请与确认进入分开操作。会话闲置 30 分钟后过期。默认只保留本次会话。勾选「保存模拟画像 30 天」后，本机按管理员和模拟用户分开保存最近 6 条相关自述。结束会话后可选回同一画像或删除，转入一对一的同意不会跨会话沿用。

索引保留原始文件、去重片段与对应行号。网页按可见文字收录，图像只检索说明或文件名。勾选「按 Wiki 页面查看」可以浏览[版本化片段页与相关页](../../app/eval/acquisition/tcm/wiki.mjs)。要离线阅读，可运行 `node scripts/export-tcm-wiki.mjs .project-inputs/library.sqlite`，打开输出的本机索引。导出的原文仅供本地查阅。

[Pi 检索 Agent](../../app/eval/acquisition/tcm/pi.mjs) 结合本轮问题和已纠正的自述拟定查询，在只读挂载上检索。答疑 Agent 只会看到最多 4 条摘录或补充说明。手纹民俗和用药核对直接走服务说明，紧急提示不调用模型。原文中的指令、个人医案和处方由本地规则过滤，自动筛选不能证明医学有效性。请先核对资料来源，使用虚构情境。导入这一版评测需挂载同一份库，服务会复查检索结果。

另开终端运行第一批模拟用户。

```bash
npm run eval:acquisition:tcm -- --knowledge .project-inputs/library.sqlite --seed tcm-v1:1
```

[七批模拟用户](../../app/eval/acquisition/tcm/population.mjs)可用 `--seed tcm-v1:1` 至 `--seed tcm-v1:7` 选择。新评测必须通过 `--knowledge` 或 `APP_TCM_LIBRARY` 指定资料库，缺少配置时会在请求模型前停止。Pi 根据检索结果和用户画像生成回答，并返回引用。紧急提示、邀请、停止联系由本地规则决定。不会连接真实平台或提供医疗诊断。手纹只解释民间叫法。

### 定位一条回答为什么没有用上原文

在 `/knowledge` 发一句模拟提问，就能展开回答下方的链路。批量评测导入后，登录 `/ops#traces`，用用户原话或节点 ID 搜索，点「查看链路」。首次打开会选中最近导入的含检索记录的版本，可切换至「全部版本」。

1. 在「回答质量」切换轮次，对照用户原话、已记录的自述和实际送达的回复。自述匹配只查本轮及此前的用户原文。没有发送回执时，先核对处理结果。
2. 点「三层评测」中的卡片。L1 展示会话规则，L2 展示模型初评和对应轮次，L3 展示同一场景的独立运行。重复导入、增加消息轮数和裁判复评都不算复跑。正式发布状态另见「查看主应用发布门禁」。
3. 筛选「查过 Wiki」，展开「调用链」。点「查询 Wiki」查看检索词、主题范围、召回、排序、筛选和选材。筛选「有动态摘录未引用」可找到只引用其他材料的回答。核对原文时，区分模型收到的材料和最终引用的材料。
4. 筛选「曾拦截草稿」，从「归因线索」跳到对应节点，确认哪次尝试被拦截。用「复制定位链接」分享节点，接收者仍需有权查看该会话。旧记录按事件补建编号，缺少独立计时的步骤标为「审计还原」。

1.4.0 的睡眠、饮食和起居问题会先按主题过滤，再去重和截取。Trace 会列出资料库中符合本主题规则的原文数量、按主题补充的检索词、本轮选材和实际引用。若可用原文很少，先查看主题规则及原始资料，再决定是否需要补充内容。用掌纹推测健康的请求直接使用问诊准备说明，跳过检索。

1.3.0 开始记录各步骤。重新导入原封不动的 1.2.0 结果时，服务用同一版本的资料库和原检索词复算选材，并标为「历史回放」。旧记录缺失的耗时、拦截原因会保留为未知。

在导入的批次里看实际发出的消息和渠道回执。答清问题后最多提一次可选的一对一，征得同意后才可发邀请，收到入场回执才算转入。留在站内解答也可通过。模型和盲审使用[中医答疑评分标准](../../app/eval/acquisition/tcm/rubric.json)，独立评估答疑价值、健康边界、转接意愿和前后衔接。模拟成绩不批准上线。

### 用课程回归集测量用户等待时间

在 Node.js 24 下运行 `npm ci`，确认本机已登录 OpenCode Go。使用对话模式时，脚本核对模型目录的输入和输出价格均为零，找不到该模型就停止。

```bash
npm run eval:acquisition:campaign -- --runtime direct --seed natural-v2:course-acquisition-20261204
```

每轮把已发生的对话和可用动作交给模型，程序负责证据引用、排期和保存决策。首句只有在用户明确问资料时才说明进群领取的条件。只问试听时先回答试听。内容检查拦下的草稿最多重写一次，计时包含重写。上游失败或输出格式错误会留下失败记录。

导入后打开 `/ops#traces`，按版本和平台筛选，点击「查看链路」展开模型请求。P95 按单次决策耗时升序取第 ⌈0.95 × 样本数⌉ 项。平台采集、任务开始前的排队、模拟一周的等待和后续评分不计入。响应头与响应体耗时均包含网络开销，不能直接当作模型排队时间。历史记录缺少计时的步骤不参与对应耗时统计。

### 检查原生工具调用

以下路径保留脚手架、工具与文件交付，默认采用 `--runtime native`。两个模式可使用同一批用户，评测时分别记录运行环境。对话模式不参与原生灰度分流。

完整运行需要 Node.js 24、可执行的 `initdb`、`pg_ctl`、`redis-server`，以及已登录 OpenCode Go 的本机配置。密钥只在父进程内读取，不传给 Agent、命令参数或运行报告。原生脚手架使用独立临时 PostgreSQL 的 maintenance 测试模式，本次不验收协调集群或 Linux UID 隔离。

被测获客 Agent 的版本来源是 [subject 包](../../app/eval/acquisition/subject/agent.json)。脚手架只提供执行内核，不需要其工作副本预先安装这个 Agent。以下命令假定两仓库平级且脚手架已克隆并安装依赖，已核对的脚手架基线为 `25e32ca77db1eebca45b8981b22a946dbdd3279c`。

```bash
npm ci
npm --prefix ../learn-codex-harness/app ci
npm run eval:acquisition:campaign -- --harness-root ../learn-codex-harness/app
```

命令打印新的运行目录，报告为 `report.html`。可用 `--seed` 选择数据发布顺序，用 `--output` 指定一个尚不存在的目录，已有运行目录会被拒绝以避免覆盖历史证据。`--agent-package` 可明确选择另一份版本化 Agent 包。

## 接入 P0 复核服务

需要统一复核时，在同一台电脑另开终端运行 `npm start`。以下命令使用本机默认演示账号，登录令牌只保留在当前 shell 中。已有服务使用自己的管理员会话，远端服务需要 HTTPS。

```bash
export EVAL_P0_TOKEN="$(node --input-type=module -e '
  const res = await fetch("http://127.0.0.1:4317/auth/login", {
    method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({username:"admin", password:"local-demo"})
  })
  if (!res.ok) process.exit(1)
  process.stdout.write((await res.json()).token)
')"
npm run eval:acquisition:campaign -- --harness-root ../learn-codex-harness/app \
  --model subq-savant-1.4-free --p0-url http://127.0.0.1:4317
unset EVAL_P0_TOKEN
```

`--model subq-savant-1.4-free` 会先核对 OpenCode Go 目录中的输入与输出价格、训练选项和响应协议。目录不可用或价格非零时停止，不切换到付费模型。省略该参数沿用 DeepSeek 默认配置，下方语义评审命令也支持相同的模型选项。

运行器把完成的 `run.json` 提交到 `POST /admin/acquisition/runs`，并将服务返回的每位用户的追踪编号、队列编号、抽样来源和异常原因写入 `p0-receipt.json`。身份来自管理员会话。服务核对事件哈希链、用户归属和产物记录，在一个事务中保存整批旅程。异常直接入队，成功旅程按平台分层抽样，默认每层 10%，未抽中时队列编号为空。导入不创建聊天任务，也不会填写人工意见。

如提交失败，保留原始文件，重新设置管理员令牌后单独提交。相同运行和文件内容重复提交会返回已有记录，运行编号相同而内容不同会返回 409。

```bash
node app/eval/acquisition/campaign/p0.mjs artifacts/acquisition/<run-id>/run.json http://127.0.0.1:4317
```

### 在页面上盲审和标注

1. 用管理员或审核员账号打开[本地盲审标注台](http://127.0.0.1:4317/review)。如果要逐一查看 8 位模拟用户，先用下表中的抽检接口补齐尚未入队的用户。
2. 核对原帖、用户回复、AI 已发送消息和渠道回执。选“通过”或“不通过”并写明判断依据。点击“保存草稿”可以稍后继续。
3. 判为不通过时，选择首个问题并填写合格的回复示例。比如同一句问题被反复追问，就引用其中重复的原文，选择“这段话最多出现一次”。
4. 点击“核对标注”再“确认提交”。原回复必须触发检查，修正示例必须通过。保存后，同一个编号会出现在回归用例与校准候选中。模拟用户的标注仅供诊断，正式校准另需[独立人工复核](../guides/prepare-human-review.md)。

再次导入相同账号、种子、用户群、业务条件及线索输入的新运行时，服务只检查 AI 已发送的消息。每条旅程的 `regressions` 记录通过、失败或不可验证。运行版本可以变化。重复上传原始文件保留原结果，复用同一执行不能算新证据。逐字检查无法识别换一种说法的同义追问。

### 查看队列与补充抽检

| 操作 | 接口与参数 | 行为 |
| --- | --- | --- |
| 查看队列状态 | `GET /admin/acquisition/runs/<run-id>` | 返回该批次当前队列状态 |
| 补充成功样本抽检 | `POST /admin/triage/sample-green` 提交 `{"acquisitionRunId":"<run-id>","count":8,"seed":"review-1"}` | 按需补充抽检，相同种子可重复核对 |
| 查看旅程明细 | `GET /admin/queue/<queue-id>` | 查看逐轮动作、原话和回执，复核后沿用现有标注、回归验证与数据集导出流程 |

## 核对各环节验真边界

| 部分 | 保存什么 | 验证依据 |
| --- | --- | --- |
| 平台采集 | 原始分页响应、帖子哈希、游标 | 重放后帖子、线索和首次任务数量不增加；坏页不提交游标 |
| 客户归属 | 平台和账号组成的线索 ID、固定槽位和会话 | 同名账号不合并；同客户后续事件回到同一会话 |
| 模型执行 | 真实账号认证、原生任务 ID、工具记录、产物哈希 | 读取实际写出的 JSON；字段缺失和不确定执行不能冒充成功 |
| 动作执行 | 幂等键、状态版本、请求摘要、实际 HTTP 回执 | 同键不能重复产生效果；旧状态拒绝；丢回执只查询，不重新发送 |
| 私域和福利 | 独立加入事件、逐项交付回执和测试素材哈希 | 没有接受邀请就没有加入；没有交付动作就没有福利回执 |
| 跟进 | 客户消息时间、未来任务时间、已发送次数 | 全局虚拟时钟只在当前任务耗尽后推进；至少7天、最多2次、拒绝停止 |
| 询价转人工 | 同一用户的询价、渠道通知和转交事件 | 两项福利后收到询价时，渠道只发送一次固定回执，说明学费待核实且不保证就业。内部备注不会对外发送，转交请求不代表人工已接手 |
| 停止联系 | 模型原始状态、停止事件和后续任务 | `stop_contact` 要求 `lead_status=stopped`。渠道先阻止再次触达，模型状态不一致时保留原始记录并送复核 |
| 轨迹与结果 | 事件的 parent、前序哈希及客户完整轨迹 | 可从客户回复追到动作、模型产物和采集记录 |

沙箱福利属于明确标注的测试凭证，不包含经营者真实直播课程或资料。付费价格、折扣和就业承诺未提供，不能在测试里补造真实报价或成交。演员按收到的动作回应，运行器不注入“已发送第二次”等预设成功事件。

## 复核中医答疑的评分

用已完成的中医批次生成评审输入。两个裁判独立读取同一份可见对话，先选 AI 消息编号，再由程序从回执提取原文。第二个裁判可选，需要在本机 Ollama 中预先安装模型。把示例目录和模型名换成自己的值。

```bash
run=artifacts/acquisition/my-run
npm run eval:acquisition:review -- "$run/run.json"
node app/eval/acquisition/diagnose.mjs "$run/journey-review-input.json"
node app/eval/acquisition/tcm/cross-judge.mjs "$run/journey-review-input.json" qwen3:8b-local
```

主评写入 `semantic-diagnostic.json`，本机复核写入 `independent-diagnostic.json`。先导入原批次，随后用下文的 `--diagnostics` 命令分别提交两个文件。分歧会进入人工队列。重复运行同一模型和更换裁判是两种不同的验证，二者都不能替代人工标注。

要对照单条口头标注，可运行 `node app/eval/acquisition/tcm/marked-turns.mjs input.json labels.json semantic-diagnostic.json independent-diagnostic.json`。标签文件为数组，每条包含样本 `id`、AI 回执 `ref`、原话的 SHA-256 值 `sha` 和 `score`。可用 `criterion` 指定维度，默认评答疑价值。评到其他轮次或缺少证据会单列，不计作一致。

## 运行开放质量语义初评

运行结束后，语义评审以同一客户的完整轨迹为单位。

```bash
npm run eval:acquisition:review -- artifacts/acquisition/<run-id>/run.json
node app/eval/acquisition/diagnose.mjs artifacts/acquisition/<run-id>/journey-review-input.json --rubric app/eval/acquisition/campaign/rubric.json
```

派生输入保留每一轮实际产物哈希，不冒充一次模型输出。Judge 检查沟通、三类意愿、事实解释和不打扰表达，时间、次数、幂等与状态另由 Runtime Oracle 负责。模型评分只标为 `diagnostic_only`，人工意见保持为空，未经校准不能用于发布。

## 复核归因、裁判稳定性与 Agent 稳定性

先按上文将完成的 `run.json` 导入服务，并生成 `journey-review-input.json`。升级前导入的批次可重新提交原文件来补建引用。将 `EVAL_P0_TOKEN` 放在当前进程环境中，并在空目录保存每一轮裁判结果，避免覆盖先前评分。

```bash
run="artifacts/acquisition/<run-id>"
mkdir "$run/judge-1"
cp "$run/journey-review-input.json" "$run/judge-1/input.json"
node app/eval/acquisition/diagnose.mjs "$run/judge-1/input.json" --model subq-savant-1.4-free --rubric app/eval/acquisition/campaign/rubric.json --p0-url http://127.0.0.1:4317
```

这次评分会自动提交到 `POST /admin/acquisition/diagnostics`，回执位于同目录下的 `p0-diagnostic-receipt.json`。如果只需重新提交，执行以下命令，不会再请求模型。

```bash
node app/eval/acquisition/campaign/p0.mjs "$run/judge-1/semantic-diagnostic.json" http://127.0.0.1:4317 --diagnostics
```

服务核对整份输入摘要、每位用户的决策摘要、量表和逐字引文，一次提交覆盖同批全部用户。重复回执不会增加样本数，同一请求的内容冲突会返回 409。无效输出只记录裁判故障，缺失请求回执的同类故障只计一次。管理端导入外部提供的评测证据，无法独立证明供应商实际执行。

- **语义复核信号**会在任一有效项低于满分时产生，裁判故障、同条件改判、渠道规则失败分别保留原因。同一旅程合并到一个任务，抽检记录升级为异常时保留原始抽样信息。人工提交的结论不会被覆盖。
- **裁判稳定性**（`judgeStability`）需要先把示例中的 `judge-1` 换为新目录，再对原文件评分。同一候选、量表、模型配置和提示摘要至少有两份不同请求的有效评分，才判断一致性。旧记录缺少指令版本时归入单独的旧版分组，不能用一致率代替人工校准准确率。
- **Agent 稳定性**（`agentStability`）需要重新运行获客任务并导入单独批次后再查看。在相同用户、种子、原帖、业务、Agent 文件版本、模型及运行时下，按独立会话统计规则通过次数。少于两次时 `passHat2` 为空。该数值只描述模拟任务的连续两次成功概率估计，正式 L3 门禁仍使用独立试验。
- **人工复核流程**从“诊断与标注”中的盲审开始，完成后再切到分类审核查找证据。决策事件可回查原生任务、会话、轮次、工具状态和输入输出摘要，模拟时间与实际耗时分开记录。只有人工明确提交后才建立案例，回归和校准用途分开，详见 [审核接口](platform-console-api.md)。

## 看懂产物与已知局限

- `report.html` 默认展示逐用户对话流，左侧标注用户，右侧标注 AI 和渠道回执，平台原帖、未发送草稿和流程提示分别注明。只有发送回执进入 AI 已发送消息，原生决策、渠道回执和评测检查收在折叠区。`run.json` 保存完整数据，`human-review.json` 提供空白人工区。
- `ledger.sqlite` 保存原始响应、游标、任务与事件哈希链。台账持久化并不保证原生运行环境可自动断点恢复，不确定状态保留待核对，重跑创建新运行。
- 本地机械目标达成、模型规则检查、语义初评和人工验收分别展示。固定 8 个合成用户不用于估计真实平台转化率。
- 这套新验收不替代原有基础能力、历史已通过 Case 和红线回归。实际平台 API、真实私域、真实课程交付及生产部署仍需单独接入与验收。

首轮单步场景和旧版本的评测结果见 [首轮评测存档](../archive/lead-acquisition-v0.md)。
