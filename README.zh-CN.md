<!-- Synced-With-Source-SHA256: c1cbd31b17f4b660354011c1ea62d2849f689d863fe16e249822996e96c770a1; Source-of-Truth: README.md -->
# Eval Trace

> 把可审阅的 Agent 任务执行，变成能拦截退化的回归测试。

[![CI](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml)
[![Docs](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml/badge.svg)](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)
![Node 24+](https://img.shields.io/badge/Node-%E2%89%A524-43853d)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[English](README.md) · [简体中文](README.zh-CN.md)

## 为什么需要它

一个有用的 Agent，不能只给出看似合理的文字。它还要守住用户工作区，在人工审核处停下来，交付可核验的文件，并把一次报错变成下次能拦住同类故障的测试。

Eval Trace 从这条完整动线起步。仓内示例采用确定性协议回放，你不必注册模型服务，就能逐一检查这些边界。生产适配层沿用同一组契约；依赖外部设施的验收会单独标明。

| 要回答的问题 | 聊天演示 | 本项目的本地契约 |
| --- | --- | --- |
| 任务属于谁？ | 浏览器会话 | 服务端认证身份与持久化会话 |
| 什么时候可以继续？ | 收到文字就继续 | 检查通过后，由人确认 |
| 实际交付了什么？ | 回复气泡 | 禁止覆盖的文件与 SHA-256 |
| 点踩之后发生什么？ | 计数器变化 | 按步骤去重的标注任务 |
| 故障会不会再出现？ | 再问一次 | 可执行的红绿回归断言 |

## 一眼看懂架构

```mermaid
flowchart TB
  U[用户工作台] --> A[认证 HTTP 应用]
  A --> Q[按用户串行的任务队列]
  Q --> R[运行时 Provider]
  R --> T[回环 replay tap]
  T --> F[仓内 SSE 协议磁带]
  Q --> W[只读输入 / 草稿 / 禁覆盖产物]
  A --> S[(SQLite 任务与反馈)]
  S --> N[人工标注队列]
  N --> G[可执行回归题库]
  G --> C[离线 CI 门禁]
```

- 任务归属来自服务端认证上下文。
- 大纲生成后进入审核等待，人工耗时与执行耗时分开。
- 用户确认后，任务在本人工作区创建终稿。
- 同一会话步骤的负评只生成一个标注簇。
- 标注者加入断言，让当前产物通过、损坏产物失败。

## 60 秒零 Key 验证

在已克隆的仓库根目录，用 Node.js 24 或更高版本运行：

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

这些命令不会调用外部模型。离线报告会标明来源为手写协议夹具。具体示例与报告字段见[零 Key 入门](docs/getting-started/01-zero-key-quickstart.md)。

打开工作台：

```bash
npm start
```

访问 [localhost:4317](http://127.0.0.1:4317)，使用内置本地演示账号和预填请求。界面会显示回放模式；不在磁带目录中的任意请求会明确失败。

> [!IMPORTANT]
> 仓内夹具验证应用契约。它们不是模型真实回答的录制，也不能用来测量模型质量或随机稳定性。

## 核心能力与阅读入口

### 运行时与工作区边界

✅ **Out-of-the-Box（开箱即跑）**：持久化会话、认证归属、按用户串行、审核和重做控制、禁覆盖产物。

阅读[架构说明](docs/concepts/architecture-overview.md)和[单运行时决策](docs/adr/0001-single-process-per-user-sqlite-lock.md)。

### 回放与追踪归属

✅ **Out-of-the-Box（开箱即跑）**：完整语义请求指纹、缺失磁带明确失败、可检查的执行记录。

阅读[回环决策](docs/adr/0002-loopback-tap-and-ephemeral-token.md)。真实网关与 OTLP 存储需要外部设施验收。

### 拒绝误放行的评测

✅ **Out-of-the-Box（开箱即跑）**：精确技能与内容断言、HTTP 和浏览器测试、必须让门禁变红的契约退化注入。

阅读[评测成本与分层](docs/concepts/eval-harness-economics.md)。夹具通过与真实裁判校准会分别记录。

### 灰度与统计

🗺️ **Reference Pattern（参考模式）**：方案要求粘性版本路由、内存优先回滚、隔离影子运行与用户簇 A/B 决策。

[交付计划](docs/plans/01-mvp.md)说明首个已实现范围。生产统计将使用实测实验数据，不沿用原型图的演示数字。

### 把反馈变成回归测试

✅ **Out-of-the-Box（开箱即跑）**：负评只入队一次；人工标注把具体断言绑定到故障。

跟随[第一个反馈循环](docs/getting-started/03-first-flywheel-loop.md)，并查阅[接口契约](docs/reference/ui-and-api-contracts.md)。

## 已知边界

本地演示只绑定回环地址，使用演示账号。SQLite 与普通本地进程不能被当作 Linux uid 沙箱或三节点 PostgreSQL 部署。

项目不内置低代码界面搭建器。Python 优化留在离线侧。真实模型、Bifrost、Langfuse 与集群设施必须配置并测试，才能报告生产验收通过。

当前仓库为私有。许可证覆盖分发的项目代码与合成夹具；原始施工方案保存在未跟踪的输入目录中。

## 仓库与阅读地图

```text
app/server/       认证应用与持久化状态
app/runtime/      Provider 与回放协议
app/eval/         合成场景与 SSE 磁带
app/web/          用户和标注工作台
scripts/          冒烟、E2E、文档与交付检查
tests/           契约测试与浏览器动线
docs/            入门、原理、决策与字典
```

- **访客**：本页 → [架构](docs/concepts/architecture-overview.md) → [决策记录](docs/index.md#architecture-decisions)。
- **首次试用**：[零 Key 入门](docs/getting-started/01-zero-key-quickstart.md) → [反馈循环](docs/getting-started/03-first-flywheel-loop.md)。
- **架构师**：[评测成本](docs/concepts/eval-harness-economics.md) → [来源审查与 MVP 边界](docs/plans/01-mvp.md)。
- **贡献者与运维**：[贡献指南](CONTRIBUTING.md) → [配置](docs/reference/env-and-config.md) → [排障](docs/runbooks/troubleshooting.md)。

按任务检索请看[文档地图](docs/index.md)。安全报告流程见 [SECURITY.md](SECURITY.md)。
