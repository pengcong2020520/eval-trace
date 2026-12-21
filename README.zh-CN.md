# Eval Trace

把用户的问题和智能体的回答放在一起看。碰到答错的地方，顺着调用链查到检索、模型或工具返回的具体内容，再把确认过的错误变成回归测试。

[English](README.md) · [简体中文](README.zh-CN.md)　·　[持续集成](https://github.com/pengcong2020520/eval-trace/actions/workflows/ci.yml) · [文档检查](https://github.com/pengcong2020520/eval-trace/actions/workflows/docs-check.yml)

![链路观测页上，用户问 501 个文件怎么导入，助手建议分两批。上方分别显示规则、模型裁判和稳定性的评测结果。](assets/readme/trace-zh.png)

图中是模拟对话。旧版助手建议分六批导入，新版知道上限已经改为 **500**，建议分两批。两项规则都通过了，裁判结果仅供诊断。只观察了一次，还无法判断回复是否稳定。

## 在本机回放一次

准备 Node.js 24 或更高版本。内置回放无需模型密钥，一个 Node 进程就能提供工作台，数据保存在本机 SQLite 中。

```bash
npm ci
npm start
```

1. 打开[演练沙箱](http://127.0.0.1:4317/sandbox?lang=zh)，用已填好的本机演示管理员账号进入工作台。
2. 点击 **运行示例**，让智能体整理知识库批量导入方案。读完大纲后，点击 **确认并继续**。
3. 点击 **校验并预览**，核对单次上限 `500` 和 SHA-256 去重规则。确认无误后点击 **采纳产物**，系统会记录你采纳的文件版本。
4. 在最后一步点击 **查看链路**，先看回答，再展开任一项质量检查。切到 **调用链** 可以看到文件生成过程。

这个示例回放的是手写事件。首次运行时，尚无评测依据的层级会显示“未评测”。接下来可以[运行离线检查](docs/getting-started/01-zero-key-quickstart.md)，或[把反馈转成测试](docs/getting-started/03-first-flywheel-loop.md)。

## 接入自己的智能体

在 **链路观测 → 接入应用** 创建限定权限的密钥，复制 Node.js、Python 或 curl 示例。在服务端保管密钥，通过 OTLP/HTTP JSON 上报，或[直接提交一条链路](docs/reference/ui-and-api-contracts.md#trace-ingestion-and-lookup)。

| 想确认的问题 | 从哪里开始 |
| --- | --- |
| 智能体查到了什么，用了什么？ | 在[链路观测](docs/guides/use-the-consoles.md)查看对话、耗时、召回文档和各节点的输入输出。 |
| 这次的错误，以后能自动发现吗？ | 在[审核与校准](docs/guides/prepare-human-review.md)独立判定，在[评测集](docs/reference/evaluation-api.md#save-a-case)验证原回答与修正回答，发布用例快照。 |
| 换了版本，效果有没有改善？ | 在[实验对比](docs/reference/evaluation-api.md#run-and-compare)对齐同一批用例，比较质量、延迟、费用和重复运行的稳定性。 |
| 模型裁判值得信任吗？ | 在[裁判校准](docs/guides/calibrate-binary-judge.md)找出人和模型意见不一致的样本。 |
| 灰度流量能继续增加吗？ | 在[灰度发布](docs/playbook/06-lightweight-rollout-and-ab.md)区分演练和真实流量，检查护栏、分组证据和回滚后的恢复情况。 |

## 读懂评测依据

从[评测手册](docs/index.md#evaluation-playbook)了解错误归因、规则检查、裁判校准、重复试验和 A/B 测试。[证据说明](docs/reference/evaluation-artifacts.md)列出了每类结果能支持的结论。

在[文档地图](docs/index.md)查找[配置](docs/reference/env-and-config.md)、[命令](docs/reference/cli-commands.md)、[外部智能体接入](docs/guides/external-agent.md)和[故障排查](docs/runbooks/troubleshooting.md)。

## 参与贡献

请先阅读[贡献指南](CONTRIBUTING.md)和[安全策略](SECURITY.md)。请勿提交凭据和私人对话。代码和合成测试样本使用 [Apache 2.0 许可证](LICENSE)。
