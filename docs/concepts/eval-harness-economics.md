# Spend evaluation effort where it changes the decision

This page is for engineering leads deciding which gates belong on every PR.

A deterministic contract violation should not consume a model budget before being discovered. Stage 1 therefore checks authentication, files, workflow states, tools and replay protocol without external model calls. It fails on any violated contract.

A plausible answer is a different question. Stage 2 requires an actual judge and human-reviewed examples for each rubric. A set of invented booleans can test calibration arithmetic, but cannot prove that a judge recognizes correct answers.

If a task succeeds once but fails on the next try, one successful demo overstates reliability. The proposed Stage 3 metric, `pass^k`, asks how often all k independent attempts succeed. From n attempts with c successes, the estimate is C(c,k)/C(n,k). Replaying the same deterministic tape k times is not an independent model experiment.

A judge can wrongly accept failures or reject good answers. Rogan–Gladen correction adjusts an observed pass rate using measured true-positive and true-negative rates. The denominator must be positive, calibration must match the rubric, and the report must retain the original observation and its evidence.

Accuracy is only one cost. A Pareto comparison keeps candidates that are not worse on accuracy, coverage, latency and effective-adoption cost simultaneously. Missing values, NaN, unknown currency or an absent baseline must block the decision rather than look like a cheap improvement.

The first delivery implements deterministic contracts and a red/green regression. Live judge calibration and independent model stability are separate later gates with explicit infrastructure and provenance requirements.
