# Documentation map

Choose the page for the task at hand. The [README](../README.md) has the shortest runnable path.

| Reader | Question | Entry |
| --- | --- | --- |
| First-time developer | Can I run without keys? | [Zero-key tutorial](getting-started/01-zero-key-quickstart.md) |
| Reviewer | How does feedback become a test? | [First feedback loop](getting-started/03-first-flywheel-loop.md) |
| Architect | Where are the boundaries? | [Architecture](concepts/architecture-overview.md) |
| Contributor | What must pass before merge? | [Contributing](../CONTRIBUTING.md) |
| Operator | What does this error mean? | [Troubleshooting](runbooks/troubleshooting.md) |

## Understand the system

- [Execution and feedback](concepts/architecture-overview.md)
- [Evaluation math and durable delivery](concepts/evaluation-math-and-flywheel.md)
- [Evaluation economics](concepts/eval-harness-economics.md)
- [Architecture decisions](adr/0001-owner-serialized-native-runtime.md): [loopback Tap](adr/0002-loopback-tap-and-ephemeral-token.md), [review boundary](adr/0003-hitl-span-cut-and-late-hydration.md), [fixed eval slots](adr/0004-fixed-evaluation-slots.md), [user-cluster math](adr/0005-cluster-permutation-for-ab-adoption.md), [judge identity](adr/0006-go-catalog-attested-judge-identity.md)

## Run and review

- [Use the three consoles](guides/use-the-consoles.md)
- [Run evaluation gates](guides/run-evaluation-gates.md)
- [Calibrate a binary judge](guides/calibrate-binary-judge.md)
- [Prepare human review](guides/prepare-human-review.md)
- [Deliver badcases reliably](guides/deliver-badcases-reliably.md)
- [Validate the native runtime](guides/native-runtime.md)
- [Configure OpenCode Go](guides/opencode-go.md)

## Look up a contract

- [Configuration](reference/env-and-config.md) · [CLI](reference/cli-commands.md)
- [UI and HTTP](reference/ui-and-api-contracts.md) · [Console API](reference/platform-console-api.md) · [Console controls](reference/console-controls.md)
- [Evaluation jobs](reference/evaluation-jobs.md) · [Evaluation artifacts](reference/evaluation-artifacts.md)
- [Runtime observations](reference/runtime-observability.md)
- [Changelog](../CHANGELOG.md)
