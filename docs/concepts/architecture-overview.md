# Why execution and feedback share a contract

Eval Trace separates execution, artifact checks, human review and final delivery into distinct states, so a task that sounds complete without its output file cannot advance. The provider supplies observations, and the application decides whether a task may advance. This page is for architects assessing the local application boundary.

## Local lock, concurrency, and storage

Before provider or task recovery, application bootstrap acquires an exclusive local data-directory lock. A second process receives `APP_DATA_DIR_BUSY`. Process death releases the OS lock while the lock file remains in place.

| Boundary | Behavior |
| --- | --- |
| Concurrency | Work serializes per owner, with concurrent owners limited to four |
| Primary store | Built-in `node:sqlite` writes application state, task facts, evaluation job history and the durable outbox to `eval-trace.sqlite` |
| Transaction guarantee | Related facts are written in the same SQLite transaction, keeping task and platform views free of journal delivery lag |
| Workspaces | Inputs, drafts and outputs live in owner workspaces, and the API checks ownership before exposing records or files |
| Process lock | `application-lock.sqlite` remains a separate process lock |
| Native history | The native provider keeps its own runtime history |

On first start after this storage change, legacy platform and evaluation-job rows are copied into `eval-trace.sqlite`, and their old database files are removed after the copy commits.

## Workflow, replay, and feedback contracts

- **Step boundary.** The first step ends in `waiting`. Revision creates another attempt, and confirmation starts the final step. Human reading time stays outside machine execution time.
- **Replay integrity.** The replay provider exercises the same HTTP and workspace path with handwritten Responses fixtures. Its semantic fingerprint includes prompt and instructions, so a changed request cannot quietly reuse an old response.
- **Feedback separation.** Negative feedback creates one review cluster per session and workflow step. An administrator can save an L1 executable regression or an L2 rubric and binary verdict for judge calibration. Regression cases can feed an offline gate, while calibration cases remain separate.
- **External delivery.** Optional OTLP/Langfuse delivery uses the SQLite outbox, with lease and retry semantics described in [the flywheel concept](evaluation-math-and-flywheel.md).

## Native runtime and deployment limits

Native mode uses a pinned Codex App Server on macOS and Linux, current-user read-only directory boundaries and short-lived loopback capabilities. It requires no root UID or container runtime. The [native guide](../guides/native-runtime.md) separates protocol-fixture checks from a live model run.

> [!NOTE]
> The application directory requires a local filesystem and one serving process. No multi-host takeover or distributed database mode is provided.

## Where to go next

Start the [six-step playbook](../playbook/01-four-layer-context-and-trace-diagnosis.md) to connect this runtime boundary to evaluation practice.
