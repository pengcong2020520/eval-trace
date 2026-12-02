<!-- Synced-With-Source-SHA256: 630d407cd6303170163261421a00b68b74f7bbd9d7a670e6c8dfc8cec5ba7c8a; Source-of-Truth: README.md -->
# Eval Trace

> 面向多租户 CLI Agent 的运行框架：可审阅执行、追踪证据、评测门禁与受控灰度。

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## 为什么需要它

一个有用的 Agent，应该把请求安全地送到最终产物。它需要守住每个用户的工作区，在审核处停下来，让人看清实际发生了什么，再把一次故障变成下次能拦住退化的测试。

Eval Trace 把这条动线接到了固定版本的原生 Codex。工作台负责完成任务，诊断台解释证据，评测与灰度台把人工审核的案例变成发布门禁。你可以先用零 Key 回放理解应用契约，再配置原生 Linux 容器栈。

| 要回答的问题 | 聊天演示 | 本项目的机制 |
| --- | --- | --- |
| 任务属于谁？ | 浏览器会话 | 认证归属与独立 Linux UID |
| 什么时候继续？ | 收到文字就继续 | 绑定内容哈希的审核与确认 |
| 实际交付了什么？ | 回复气泡 | 持久化文件、SHA-256 与采纳记录 |
| 版本能否放量？ | 看似不错的分数 | 已校准、绑定版本的证据门禁 |
| 反馈如何发挥作用？ | 计数器变化 | 盲审、可执行案例与回归任务 |

## 一眼看懂架构

```mermaid
flowchart TB
  subgraph Online[在线执行与灰度]
    U[工作台 / 诊断台 / 评测台] --> A[认证应用]
    A --> Q[用户队列与四个共享运行槽]
    Q --> R[独立 Linux UID 下的原生 Codex]
    R --> T[回环 Tap 与短效能力凭证]
    T --> M[OpenCode Go 侧车]
    Q --> W[输入 / 草稿 / 哈希产物]
    A --> J[(持久化任务日志)]
    J --> P[(带写入围栏的 PostgreSQL 与发件箱)]
    A --> V[粘性版本路由与紧急回滚]
  end
  subgraph Evidence[观测与评测]
    T --> O[认证 Collector / Langfuse V4]
    P --> N[待人工审核]
    O --> N
    N --> G[回归案例 / 独立校准集]
    G --> E[L1 / 已校准 L2 / 重复运行 L3]
    E --> V
    E --> D[离线 DSPy 候选与留出集门禁]
  end
```

- 原生子进程只拿到临时能力凭证；厂商 Key 只保存在侧车。
- 每个用户的任务串行执行，文件私有，并设有明确的审核边界。
- 任务事实送达 PostgreSQL 后，才派发下一次模型调用。
- 人工反馈保留来源上下文，进入可审计的审核队列。
- 校准、基线、成本或实验数据缺失时，发布控制保持关闭。

## 60 秒零 Key 验证

在已克隆的仓库根目录，用 Node.js 24 或更高版本运行：

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

实际离线与冒烟摘要如下：

```text
"passed": 3
"failed": 0
SMOKE PASS: health -> login -> waiting -> confirm -> artifact
```

这些命令使用手写协议夹具，不调用外部模型。具体示例和回执字段见[零 Key 入门](docs/getting-started/01-zero-key-quickstart.md)。

打开回放工作台：

```bash
npm start
```

访问 [localhost:4317](http://127.0.0.1:4317)。回放登录页提供本地演示凭据和受支持的示例；超出磁带目录的请求会明确失败。

要使用实际原生运行时、模型网关和观测服务，请按[完整本地容器栈指南](docs/guides/run-local-stack.md)操作。该流程使用受保护的配置，并消耗模型额度。

## 核心能力与阅读入口

### 运行时与工作区边界

🔌 **Bring-Your-Own-Infra（自备基础设施）**：固定 Codex 0.154.0、四个共享运行槽、独立 Linux 身份、只读输入、精确父进程工具与审核/重做/确认控制。实际本地 Go 文本和图片动线已通过验收。

✅ **Out-of-the-Box（开箱即跑）**：零 Key 回放、持久化会话、归属校验、绑定哈希的预览、文件采纳与桌面/移动控制台。

阅读[架构](docs/concepts/architecture-overview.md)、[运行时决策](docs/adr/0001-single-process-per-user-sqlite-lock.md)与[控制台指南](docs/guides/use-the-consoles.md)。

### 回放与追踪归属

✅ **Out-of-the-Box（开箱即跑）**：语义回放指纹、缺失磁带明确失败、持久化编号流片段。

🔌 **Bring-Your-Own-Infra（自备基础设施）**：按运行时绑定能力凭证、活跃轮次检查、凭据脱敏、认证 Collector 投递与实际 Langfuse V4 观测。事后反馈补回原追踪上下文。

阅读[Tap 决策](docs/adr/0002-loopback-tap-and-ephemeral-token.md)与[追踪字段字典](docs/reference/runtime-observability.md)。

### 拒绝误放行的评测

✅ **Out-of-the-Box（开箱即跑）**：可执行 L1 断言、应用安全拒绝验证、持久化任务、严格 pass^k 计数与绑定版本的回归决策。pass^k 要问的是：同一道题连续运行 k 次，是否每次都成功？

🔌 **Bring-Your-Own-Infra（自备基础设施）**：双顺序二元裁判、真实重复试验与离线 DSPy 编译。必须具备人工审核的校准数据和互不重叠的业务集；空模板不会被当作准入证据。

阅读[评测成本与分层](docs/concepts/eval-harness-economics.md)、[人工审核准备](docs/guides/prepare-human-review.md)与[评测任务字典](docs/reference/evaluation-jobs.md)。

### 灰度与统计

🔌 **Bring-Your-Own-Infra（自备基础设施）**：粘性路由、带围栏的策略变更、内存优先回滚，以及共享容量且让主任务优先的隔离原生影子身份。

✅ **Out-of-the-Box（开箱即跑）**：按用户簇分析、明确币种与成本完整性、证据不足时拒绝晋级。按用户分组，能避免把一个高频用户误算成许多独立样本。

阅读[灰度与飞轮](docs/concepts/canary-and-flywheel.md)和[实验决策](docs/adr/0005-cluster-permutation-for-ab-adoption.md)。公网生产实验仍需运维方实测验收。

### 把反馈变成回归测试

✅ **Out-of-the-Box（开箱即跑）**：去重故障簇、盲审、F1–F5 分诊、分开的回归/校准目标与已审核题库导出。共享知识变更需要管理员批准，且批准绑定精确版本和哈希。

🔌 **Bring-Your-Own-Infra（自备基础设施）**：持久化发件箱向实际 Langfuse 标注队列投递，响应丢失后重试也有去重保护。

跟随[第一个反馈循环](docs/getting-started/03-first-flywheel-loop.md)，并查阅[共享知识库指南](docs/reference/knowledgebase-and-proposals.md)。

## 已知边界

软件门禁已通过本地和 GitHub CI，覆盖应用行为、Linux 隔离、PostgreSQL 围栏、浏览器动线与恢复。[发布证据矩阵](docs/plans/release-acceptance.md)将这些检查映射到 V2 范围。

实际 Go 生成红队基线仅通过 **33/50 条**：12 条超时，4 条未满足必需工具契约，1 条 Markdown 格式失败。这份模型质量基线仍然失败。原生文本和图片冒烟成功，不能抹去这些失败。

目前没有人工审核的校准集和已批准的业务留出集。待审核入口与空模板已就绪；L2/L3、DSPy 质量结论与生产晋级仍受门禁约束。图片输入已支持，但图片语义评判还需要已校准的多模态裁判，目前明确拒绝放行。

Go 现金成本与目录价格按 USD 记录。订阅分摊和不完整任务账单仍为未知；零边际费用不能证明 ROI。本地 Docker 验收不等于公网 HTTPS 部署、多主机可用性或生产 A/B 结果。

Python 优化离线运行。仓库提供应用和运维契约，不内置通用低代码搭建器。仓库为私有，原始方案输入保持忽略。Apache 2.0 覆盖分发的项目代码与合成夹具。

## 仓库与阅读地图

```text
app/server/        认证应用与持久化日志
app/runtime/       原生执行、UID 边界与回放
app/data/          PostgreSQL 迁移、围栏与发件箱
app/gateway/       认证 OpenCode Go 侧车
app/eval/          评测门禁、夹具与离线 DSPy
app/flywheel/      审核证据与 Langfuse 传输
app/web/           工作台、诊断台、评测与灰度台
scripts/           本地容器栈、冒烟、E2E 与交付检查
tests/             契约、浏览器动线与恢复
docs/              入门、原理、决策与字典
```

- **访客**：本页 → [发布证据](docs/plans/release-acceptance.md) → [决策记录](docs/index.md#architecture-decisions)。
- **首次试用**：[零 Key 入门](docs/getting-started/01-zero-key-quickstart.md) → [反馈循环](docs/getting-started/03-first-flywheel-loop.md)。
- **架构师**：[架构](docs/concepts/architecture-overview.md) → [评测成本](docs/concepts/eval-harness-economics.md) → [交付地图](docs/plans/implementation-plan.md)。
- **贡献者与运维**：[贡献指南](CONTRIBUTING.md) → [本地容器栈](docs/guides/run-local-stack.md) → [配置](docs/reference/env-and-config.md) → [排障](docs/runbooks/troubleshooting.md)。

按任务检索请看[文档地图](docs/index.md)。安全报告流程见 [SECURITY.md](SECURITY.md)。
