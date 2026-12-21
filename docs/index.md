# Documentation map

Pick the page that matches your current task. Start with the [README](../README.md) for the shortest runnable path from checkout to proof.

| Reader | Question | Entry |
| --- | --- | --- |
| First-time developer | Can I run without keys? | [Zero-key tutorial](getting-started/01-zero-key-quickstart.md) |
| Reviewer | Where can I label a conversation without seeing model scores? | [Blind review and calibration](guides/prepare-human-review.md) |
| Developer | How does feedback become a test? | [First feedback loop](getting-started/03-first-flywheel-loop.md) |
| Architect | Where are the boundaries? | [Architecture](concepts/architecture-overview.md) |
| Contributor | What must pass before merge? | [Contributing](../CONTRIBUTING.md) |
| Operator | Can we advance or roll back? | [Release controls](guides/use-the-consoles.md#rehearse-a-rollback) |
| Operator | What does this error mean? | [Troubleshooting](runbooks/troubleshooting.md) |

## Understand the system

- [Execution and feedback](concepts/architecture-overview.md)
- [Evaluation math and durable delivery](concepts/evaluation-math-and-flywheel.md)
- [Evaluation economics](concepts/eval-harness-economics.md)

### Architecture decisions

- [Owner-serialized native runtime](adr/0001-owner-serialized-native-runtime.md)
- [Loopback Tap](adr/0002-loopback-tap-and-ephemeral-token.md)
- [Review boundary](adr/0003-hitl-span-cut-and-late-hydration.md)
- [User-cluster math](adr/0005-cluster-permutation-for-ab-adoption.md)
- [Generic evaluation core and unified console](adr/0006-generic-core-and-react-ui.md)

## Evaluation playbook

The six chapters are in Chinese and follow one support conversation from its first incorrect reply to the release decision.

- [1. 从一句答错的话追到具体节点](playbook/01-four-layer-context-and-trace-diagnosis.md)
- [2. 定位首个错误，决定哪些样本需要人看](playbook/02-error-analysis-and-saturation.md)
- [3. L1 用规则拦住同类错误](playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md)
- [4. L2 用人工判断校准模型裁判](playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md)
- [5. L3 验证多轮记忆和重复运行的稳定性](playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md)
- [6. 灰度发布、A/B 测试与上线值班](playbook/06-lightweight-rollout-and-ab.md)

## Run and review

- [Follow a question through the console](guides/use-the-consoles.md)
- [Run evaluation gates](guides/run-evaluation-gates.md)
- [Calibrate a binary judge](guides/calibrate-binary-judge.md)
- [Prepare human review](guides/prepare-human-review.md)
- [Deliver badcases reliably](guides/deliver-badcases-reliably.md)
- [Validate the native runtime](guides/native-runtime.md)
- [Connect an external agent](guides/external-agent.md)
- [Upgrade your own Agent or Role Pack](guides/byo-agent-and-pack-upgrade.md)
- [Compare Agent Pack upgrades](guides/upgrade-agent-pack.md)
- [Optimize one Agent Pack skill](guides/optimize-agent-skill.md)

## Look up a contract

- [Configuration](reference/env-and-config.md)
- [CLI](reference/cli-commands.md)
- [UI and HTTP](reference/ui-and-api-contracts.md)
- [Console API](reference/platform-console-api.md)
- [Console controls](reference/console-controls.md)
- [Datasets, experiments, blind review, calibration and rollout APIs](reference/evaluation-api.md)
- [Evaluation jobs](reference/evaluation-jobs.md)
- [Evaluation artifacts](reference/evaluation-artifacts.md)
- [Runtime observations](reference/runtime-observability.md)
- [Changelog](../CHANGELOG.md)
