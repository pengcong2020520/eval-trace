# Documentation map

Choose the page that answers the question you have now.

| Reader | Question | Entry |
| --- | --- | --- |
| First-time developer | Can I run this without keys? | [Zero-key tutorial](getting-started/01-zero-key-quickstart.md) |
| Reviewer | How does a complaint become a test? | [First feedback loop](getting-started/03-first-flywheel-loop.md) |
| Architect | Where are the boundaries? | [Architecture](concepts/architecture-overview.md) |
| Contributor | What must pass before merge? | [Contributing](../CONTRIBUTING.md) |
| Operator | What does this error mean? | [Troubleshooting](runbooks/troubleshooting.md) |

## Architecture decisions

- [0001: One runtime across rollout versions](adr/0001-single-process-per-user-sqlite-lock.md)
- [0002: Causal loopback replay](adr/0002-loopback-tap-and-ephemeral-token.md)
- [0003: End execution at the review boundary](adr/0003-hitl-span-cut-and-late-hydration.md)
- [0004: Fixed evaluation slots](adr/0004-fixed-eval-slots-under-nosuperuser.md)
- [0005: User-cluster experiment decisions](adr/0005-cluster-permutation-for-ab-adoption.md)
- [0006: Go catalog-attested judge identity](adr/0006-go-catalog-attested-judge-identity.md)

## By lifecycle stage

**Try:** [Quickstart](getting-started/01-zero-key-quickstart.md) → [Feedback loop](getting-started/03-first-flywheel-loop.md).

**Understand:** [Architecture](concepts/architecture-overview.md) → [Evaluation economics](concepts/eval-harness-economics.md).

**Inspect:** [API](reference/ui-and-api-contracts.md) · [Configuration](reference/env-and-config.md) · [CLI](reference/cli-commands.md).

**Review delivery:** [Integrated release acceptance](plans/release-acceptance.md) · [PR delivery map](plans/implementation-plan.md) · [Original MVP scope](plans/01-mvp.md) · [MVP acceptance](plans/01-mvp-acceptance.md).

## Evaluation tasks

- [Follow-up delivery and remaining acceptance](plans/post-v020-delivery.md)
- [Run evaluation gates](guides/run-evaluation-gates.md)
- [Calibrate a binary judge](guides/calibrate-binary-judge.md)
- [Validate and compile an offline skill](guides/optimize-skill-with-dspy.md)
- [Evaluation artifact contracts](reference/evaluation-artifacts.md)

## Integrated operations

- [Run the full local stack](guides/run-local-stack.md)
- [Platform and console API](reference/platform-console-api.md)
- [Persisted evaluation jobs](reference/evaluation-jobs.md)
- [Shared knowledgebase and proposals](reference/knowledgebase-and-proposals.md)
- [Native shadow contract](reference/native-shadow-contract.md)
- [Platform acceptance](plans/platform-acceptance.md)
- [Prepare human review](guides/prepare-human-review.md)
- [Use the three consoles](guides/use-the-consoles.md)
- [Console controls](reference/console-controls.md)
- [Console acceptance](plans/console-acceptance.md)
