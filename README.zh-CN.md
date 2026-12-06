<!-- Synced-With-Source-SHA256: b24fb4b5336f8ba9d015dca1e598996dc97ba6ad7be447160d40beda16409329; Source-of-Truth: README.md -->
# Eval Trace

> 可复现的 Node.js Agent 评测工作台：运行任务、审核产物、查看追踪，再把反馈变成回归案例。

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## 它能做什么

Eval Trace 把身份认证、任务执行、人工审核、追踪诊断、可执行评测和受控灰度连在一起。自带的 `doc-architect` 只是可替换示例；版本化 Agent 在 `agent.json` 声明自己的技能。默认回放使用手写协议夹具，无需模型 Key。

```mermaid
flowchart LR
  U[任务和文本参考] --> W[工作台：提纲 → 审核 → 产物]
  W --> D[诊断台：追踪与反馈]
  D --> E[评测与灰度：回归门禁]
  E --> V[版本决策]
```

原生模式使用固定版本的 Codex、独立用户隔离和认证模型网关。PostgreSQL 事实数据、Langfuse 投递与 Go 账单是可选集成路径。回放夹具验证契约，不代表真实模型样本或已校准的质量分数。

## 界面是什么样

| 控制台 | 可以查看或操作什么 |
| --- | --- |
| 工作台 | 三栏布局中的会话、任务状态、审核操作和哈希产物 |
| 诊断台 | 带时间的追踪、反馈队列、人工标注与已审核案例 |
| 评测与灰度 | 门禁结果、版本路由、A/B 证据与紧急停止 |

文本和 Markdown 参考按 SHA-256 绑定。任务在提纲后暂停，确认后生成最终 Markdown 文件。提供方失败或输出格式错误时，不会生成成功产物。

## 快速开始

在已克隆的仓库中使用 Node.js 24 或更新版本：

```bash
npm ci
npm start
```

打开 [localhost:4317](http://127.0.0.1:4317)。用 `alice` 和密码 `local-demo` 登录，上传内置示例参考，运行预填场景，审核提纲并确认。没有对应磁带的回放请求会返回 `REPLAY_TAPE_MISSING`；浏览器会标明 **Deterministic replay**。

运行 `npm run verify` 可验证整个仓库。首次操作步骤见[零 Key 教程](docs/getting-started/01-zero-key-quickstart.md)。使用认证的原生模型时，按[本地容器栈指南](docs/guides/run-local-stack.md)配置；该流程消耗模型额度。

## 当前证据与边界

- 离线 L1 检查、应用安全案例和浏览器动线使用本地夹具。`npm run verify` 覆盖单元、冒烟、端到端、离线评测、文档与打包启动。
- L2/L3 真实准入需要人工审核的校准集、独立的已审核数据集、绑定的基线回执和完整成本证据。仓库中的空模板不满足这些门禁。
- 历史 Go 生成红队基线通过 **33/50** 条，仍是失败的模型质量基线；详见[发布证据](docs/plans/release-acceptance.md)。这不是生产 A/B 结果。
- 当前上传与评测路径接受文本参考。原生执行、PostgreSQL、Langfuse 与 Go 需要运维方配置。

## 文档导航

| 从这里开始 | 用途 |
| --- | --- |
| [文档地图](docs/index.md) | 查找教程、指南、架构与历史记录 |
| [反馈循环](docs/getting-started/03-first-flywheel-loop.md) | 将问题变成已审核断言 |
| [控制台指南](docs/guides/use-the-consoles.md) | 使用三个视图 |
| [架构](docs/concepts/architecture-overview.md) | 理解信任与执行边界 |
| [配置](docs/reference/env-and-config.md) · [CLI](docs/reference/cli-commands.md) | 查询变量与命令 |
| [排障](docs/runbooks/troubleshooting.md) | 定位本地和集成运行问题 |

## 贡献与许可

开发检查见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题报告见 [SECURITY.md](SECURITY.md)。代码和合成夹具采用 [Apache 2.0](LICENSE)。
