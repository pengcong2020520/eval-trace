# Why execution and feedback share a contract

This page is for architects assessing the local application boundary.

A task can sound complete while its output file is missing. Eval Trace treats execution, artifact checks, human review and final delivery as separate states. The provider supplies observations; the application decides whether a task may advance.

Application bootstrap acquires an exclusive local data-directory lock before provider or task recovery. A second process receives `APP_DATA_DIR_BUSY`. Process death releases the OS lock; the lock file remains in place.

The local runtime serializes work for each owner and limits concurrent owners to four. Built-in `node:sqlite` stores application state, task facts, evaluation job history and the durable outbox in `eval-trace.sqlite`. The application writes related facts in the same SQLite transaction, so task and platform views have no journal delivery lag. Inputs, drafts and outputs live in owner workspaces. The API checks ownership before exposing records or files.

On first start after this storage change, legacy platform and evaluation-job rows are copied into `eval-trace.sqlite`; their old database files are removed after the copy commits. `application-lock.sqlite` remains a separate process lock, and the native provider keeps its own runtime history.

The first step ends in `waiting`. Revision creates another attempt; confirmation starts the final step. Human reading time stays outside machine execution time.

The replay provider exercises the same HTTP and workspace path with handwritten Responses fixtures. Its semantic fingerprint includes prompt and instructions. A changed request cannot quietly reuse an old response.

Negative feedback creates one review cluster per session and workflow step. An administrator can save an L1 executable regression or an L2 rubric and binary verdict for judge calibration. Regression cases can feed an offline gate; calibration cases remain separate. Optional OTLP/Langfuse delivery uses the SQLite outbox, with lease and retry semantics described in [the flywheel concept](evaluation-math-and-flywheel.md).

Native mode uses a pinned Codex App Server on macOS and Linux, current-user read-only directory boundaries and short-lived loopback capabilities; it requires no root UID or container runtime. The [native guide](../guides/native-runtime.md) separates protocol-fixture checks from a live model run. The application directory requires a local filesystem and one serving process; no multi-host takeover or distributed database mode is provided. Start the [six-step playbook](../playbook/01-error-analysis-and-saturation.md) to connect this runtime boundary to evaluation practice.
