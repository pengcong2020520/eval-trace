# Documentation map

Pick the page that matches your current task. Start with the [README](../README.md) for the shortest runnable path from checkout to proof.

| Reader | Question | Entry |
| --- | --- | --- |
| First-time developer | Can I run without keys? | [Zero-key tutorial](getting-started/01-zero-key-quickstart.md) |
| Reviewer | Where can I label a conversation without seeing model scores? | [Blind review and calibration](guides/prepare-human-review.md) |
| Developer | How does feedback become a test? | [First feedback loop](getting-started/03-first-flywheel-loop.md) |
| Architect | Where are the boundaries? | [Architecture](concepts/architecture-overview.md) |
| Contributor | What must pass before merge? | [Contributing](../CONTRIBUTING.md) |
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

- [1. Error analysis and theoretical saturation](playbook/01-error-analysis-and-saturation.md)
- [2. Four-layer context and trace diagnosis](playbook/02-four-layer-context-and-trace-diagnosis.md)
- [3. L1 code gates, Red→Green TDD, and mutation meta-evaluation](playbook/03-l1-code-gates-tdd-and-mutation-meta-eval.md)
- [4. L2 binary judging and Rogan–Gladen calibration](playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md)
- [5. L3 multi-turn revisions, pass^k, Pareto, and skill optimization](playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md)
- [6. Lightweight rollout and A/B statistics](playbook/06-lightweight-rollout-and-ab.md)

## Run and review

- [Use the three consoles](guides/use-the-consoles.md)
- [Run evaluation gates](guides/run-evaluation-gates.md)
- [Run a simulated multi-user acquisition campaign (中文)](reference/acquisition-campaign.md)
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
- [Evaluation jobs](reference/evaluation-jobs.md)
- [Evaluation artifacts](reference/evaluation-artifacts.md)
- [Real video run protocol](reference/real-video-runs.md)
- [Runtime observations](reference/runtime-observability.md)
- [Changelog](../CHANGELOG.md)
