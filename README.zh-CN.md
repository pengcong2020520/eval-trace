# Eval Trace

沿着执行记录定位智能体在哪一步出错，回看对话，把人工确认的问题变成可以反复运行的回归测试。

[English](README.md) · [简体中文](README.zh-CN.md)　·　[自动化测试](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml) · [文档检查](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)

<img src="./assets/readme/trace-zh.svg" width="100%" alt="Eval Trace 回放批量导出任务，人工确认后生成文件。回归检查接受 500 的上限，并拦截被改为 100 的版本。">

在[批量导出示例](docs/getting-started/03-first-flywheel-loop.md)中，需求文档必须保留 **500** 的批量上限。把上限改成 **100**，回归测试就会报错。整个示例可以在本地运行，无需模型密钥。

## 第一次运行

安装 Node.js 24 或更高版本，在仓库根目录执行以下命令。数据保存在本机，使用 Node.js 自带的 SQLite。

```bash
npm ci
npm start
```

1. 打开[工作台](http://127.0.0.1:4317)，用 `alice` 和密码 `local-demo` 登录。
2. 提交预填的任务。任务暂停时，阅读并确认大纲。打开生成的文件，找到批量上限。
3. 点击 **Report a problem** 将这一步送审。退出当前账号，打开[盲审标注台](http://127.0.0.1:4317/review)，用本机演示管理员进入。按[标注指南](docs/guides/prepare-human-review.md)独立判断，再查看诊断结果。

默认模式只回放预先编写的协议样本。修改请求后如果出现 `REPLAY_TAPE_MISSING`，请恢复示例，或[接入真实模型](docs/guides/native-runtime.md)。[入门教程](docs/getting-started/01-zero-key-quickstart.md)列出了运行成功时应看到的结果。

## 你可以完成的任务

| 目标 | 从这里开始 |
| --- | --- |
| 查看模型请求、工具调用和耗时 | [诊断控制台](docs/guides/use-the-consoles.md) |
| 模拟 8 位用户咨询课程，观察获客智能体如何承接 | [多平台获客实战](docs/reference/acquisition-campaign.md) |
| 验证回归断言，执行安全检查 | [评测指南](docs/guides/run-evaluation-gates.md) |
| 比对模型裁判和独立人工标注 | [校准指南](docs/guides/calibrate-binary-judge.md) |
| 比较智能体版本，优化单项技能 | [接入自己的智能体](docs/guides/byo-agent-and-pack-upgrade.md) · [优化技能](docs/guides/optimize-agent-skill.md) |

## 如何解读结果

本地回放用于检查流程，真实运行会记录实际模型请求。校准模型裁判还需要独立人工判断、固定的评判标准和可核验的模型身份。[评测产物说明](docs/reference/evaluation-artifacts.md)列出了每类证据可以支持的结论。

## 六步评测手册

| 章节 | 要回答的问题 |
| --- | --- |
| [1. 错误分析与分类](docs/playbook/01-error-analysis-and-saturation.md) | 哪些故障可以直接定位，哪些需要人工审核？ |
| [2. 上下文与执行追踪](docs/playbook/02-four-layer-context-and-trace-diagnosis.md) | 首字为什么变慢，耗时集中在哪一步？ |
| [3. L1 规则检查](docs/playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md) | 如何证明测试能拦住已经出现过的错误？ |
| [4. L2 裁判校准](docs/playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) | 裁判漏掉了多少错误，又误判了多少正确回答？ |
| [5. L3 多轮稳定性](docs/playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md) | 换一轮执行，智能体还能记住用户的修订吗？ |
| [6. 灰度发布与 A/B 实验](docs/playbook/06-lightweight-rollout-and-ab.md) | 怎样按用户分组，判断改动带来的收益？ |

## 深入阅读

- 在[文档地图](docs/index.md)中按任务找到概念、操作指南和技术参考。
- 查阅[环境配置](docs/reference/env-and-config.md)和[命令参数](docs/reference/cli-commands.md)。
- 遇到运行错误时，按[故障排查手册](docs/runbooks/troubleshooting.md)核对。

## 贡献与许可

提交改动前请阅读[贡献指南](CONTRIBUTING.md)。安全问题按[安全政策](SECURITY.md)报告。请勿提交网关凭据、`.env`、私有追踪记录或人工标注原文。代码和合成测试样本采用 [Apache 2.0](LICENSE) 许可。
