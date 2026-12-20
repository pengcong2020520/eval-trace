# Spend evaluation effort where it changes the decision

Run deterministic contract checks before spending model budget, and keep live judge calibration and multi-attempt stability as separate gates with explicit evidence. This page is for engineering leads deciding which gates belong on every PR.

## Three evaluation stages

| Stage | What it checks | Required evidence | Status |
| --- | --- | --- | --- |
| Stage 1 | Authentication, files, workflow states, tools and replay protocol, failing on any violated contract | Local execution with no external model calls | Included in the first delivery alongside a red/green regression |
| Stage 2 | Whether a plausible answer satisfies each rubric | An actual judge and human-reviewed examples for each rubric | Separate later gate with explicit infrastructure and provenance requirements |
| Stage 3 | Reliability via the proposed `pass^k` metric, estimated as C(c,k)/C(n,k) from n attempts with c successes | k independent model attempts | Separate later gate with explicit infrastructure and provenance requirements |

A deterministic contract violation should not consume a model budget before being discovered.

Checking whether an answer is plausible is a different question. In Stage 2, a set of invented booleans can test calibration arithmetic, though it cannot prove that a judge recognizes correct answers.

In Stage 3, one successful demo overstates reliability if a task succeeds once and fails on the next try. The proposed `pass^k` metric asks how often all k independent attempts succeed, and replaying the same deterministic tape k times is not an independent model experiment.

## Calibrating judge pass rates

A judge can wrongly accept failures or reject good answers. Rogan–Gladen correction adjusts an observed pass rate using measured true-positive and true-negative rates. Three conditions apply.

- The denominator must be positive.
- Calibration must match the rubric.
- The report must retain the original observation and its evidence.

## Blocking misleading Pareto wins

Accuracy is only one cost. A Pareto comparison keeps candidates that are not worse on accuracy, coverage, latency and effective-adoption cost simultaneously. Missing values, NaN, unknown currency or an absent baseline must block the decision, preventing incomplete data from appearing as a cheap improvement.

> [!IMPORTANT]
> The first delivery implements deterministic contracts and a red/green regression. Live judge calibration and independent model stability remain separate later gates with explicit infrastructure and provenance requirements.
