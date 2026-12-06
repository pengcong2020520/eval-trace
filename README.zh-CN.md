# Eval Trace

> 轻量、零冗余的 Agent 工程与评测飞轮：纯 Node.js、持久 SQLite、可执行门禁与诚实证据。

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## 一个仓库，两种学习与交付方式

Eval Trace 既是六步评测方法论的交互式教材，也是可直接升级真实声明式 Agent Pack 的 CLI/Web 评测工具。它把认证执行、人工审核、追踪诊断、确定性 L1 检查、校准 L2 裁判、重复 L3 试验、技能优化和轻量发布分析串成闭环。

运行时只需要 Node.js 24 或更新版本及内置 `node:sqlite`。所有应用事实保存在一个 `eval-trace.sqlite` 文件中，不需要 PostgreSQL 服务、Python 评测栈、容器运行时或必选的托管观测服务。

| 控制台 | 工作 |
| --- | --- |
| Workbench | 运行声明式工作流、修订或确认、检查哈希绑定产物 |
| Diagnostics | 查看追踪与反馈、分诊异常、创建已审核案例 |
| Evaluation | 运行 L1/安全门禁，查看已准入的真实模型与 Pareto 证据 |

## 零配置、零成本开始

```bash
npm ci
npm start
```

打开 [localhost:4317](http://127.0.0.1:4317)，使用 `alice` 和 `local-demo` 登录。默认是 **Deterministic replay**：不需要环境变量、模型 Key 或模型费用。未知语义请求会返回 `REPLAY_TAPE_MISSING`，不会借用其他响应。

运行完整本地门禁：

```bash
npm run verify
```

它覆盖语法、单元、冒烟、HTTP 与浏览器端到端测试、离线评测、评测器变异测试、文档和打包启动。首次完整操作见[零 Key 教程](docs/getting-started/01-zero-key-quickstart.md)。

## 三个变量接入真实 Codex

在 macOS 和 Linux 上，可通过兼容且已认证的 OpenAI Responses 网关使用原生模式：

```bash
export AGENT_GATEWAY_URL=https://gateway.example/v1
export AGENT_GATEWAY_KEY=your-gateway-key
export CODEX_MODEL=your-model-id
npm start
```

固定版本的 Codex Harness 以当前系统用户在只读沙箱中运行。短期回环 Gateway Tap 将真实 Key 留在父进程，把请求绑定到当前轮次，并记录五类实用请求组成，以及 TTFT、耗时、缓存与推理用量。各用户的工作区与执行相互隔离。详见[原生运行指南](docs/guides/native-runtime.md)。

## 架构与六步闭环

```mermaid
flowchart LR
  A[1. 错误分析] --> B[2. 上下文与追踪诊断]
  B --> C[3. L1 代码门禁]
  C --> D[4. 校准 L2 裁判]
  D --> E[5. L3 可靠性与优化]
  E --> F[6. Canary、Shadow 与 A/B]
  F --> A
```

挂载的 Agent Pack 提供 `role.md`、1–10 步 `workflow` 和声明的 `SKILL.md`；文本参考作为不可变、SHA-256 绑定的附件进入。身份、版本、产物与评测准入均由服务端控制，而不是请求中自报的 owner ID。

| Playbook 章节 | 工程决策 |
| --- | --- |
| [1. 错误分析与饱和](docs/playbook/01-error-analysis-and-saturation.md) | 分开已知故障与人工审核，判断分类学习何时停止 |
| [2. 上下文与追踪诊断](docs/playbook/02-four-layer-context-and-trace-diagnosis.md) | 定位上下文膨胀，归因 TTFT 与尾延迟 |
| [3. L1 门禁、TDD 与变异元评测](docs/playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md) | 将坏例变成可执行断言，并测试评测器本身 |
| [4. 二元裁判与校准](docs/playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) | 测量裁判误差并修正观察通过率 |
| [5. 多轮可靠性与优化](docs/playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md) | 捕获状态丢失、测量重复成功、比较四个维度 |
| [6. 轻量发布与 A/B](docs/playbook/06-lightweight-rollout-and-ab.md) | 使用粘性分组、自动护栏与用户级证据发布 |

## 接入自己的 Agent 或角色包

使用 `--agent-dir` 或 `APP_AGENT_DIR` 挂载独立角色包或版本化目录。Codex 使用 `--provider native`，已有 HTTPS/回环 webhook 或 JSON Lines CLI 使用 `--provider external`，协议工作使用 `--provider replay`。随后在相同隔离案例上比较基线与候选版本。

[30 分钟 BYO-Agent 与角色包升级指南](docs/guides/byo-agent-and-pack-upgrade.md)给出角色包、传输、数据集和 `npm run eval:pack-upgrade` 的完整流程。渐进配置见[环境与配置](docs/reference/env-and-config.md)，全部 CLI 参数见[命令参考](docs/reference/cli-commands.md)。

## 证据诚实是硬边界

| 标签 | 能证明什么 | 不能证明什么 |
| --- | --- | --- |
| `replay-fixture`、`fixture`、`handwritten-protocol-fixture` | 确定性协议与断言行为 | 真实模型质量或独立重复试验 |
| `fixture-analysis-only` | 对给定或合成任务执行 A/B 计算 | 生产显著性或发布准入 |
| `live-model` | 带保留溯源的真实配置模型请求 | 单独的校准或发布质量 |
| `live-calibrated` | 裁判通过审核样本、类别、双序一致性、TPR/TNR 和身份门禁 | 新 rubric 或模型版本上的无限准确性 |

夹具不是真实样本，合成统计不是已校准裁判或生产 A/B 结果。成本、溯源、校准或可比基线缺失时会失败关闭，而不是变成零或通过。

## 文档与验证导航

从[文档地图](docs/index.md)、[控制台指南](docs/guides/use-the-consoles.md)和[架构概览](docs/concepts/architecture-overview.md)开始。更深入的操作见[评测门禁](docs/guides/run-evaluation-gates.md)、[裁判校准](docs/guides/calibrate-binary-judge.md)与[技能优化](docs/guides/optimize-agent-skill.md)。集成故障请查[排障手册](docs/runbooks/troubleshooting.md)。

提交修改前运行 `npm run docs:check` 和 `npm run verify`。报告默认写入忽略的 `artifacts/`；不要提交网关凭据、`.env`、追踪秘密或私有审核内容。

## 贡献与许可

开发检查见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题报告见 [SECURITY.md](SECURITY.md)。代码和合成夹具采用 [Apache 2.0](LICENSE)。
