# Why execution and feedback share a contract

This page is for architects assessing the local application boundary.

A task can sound complete while its output file is missing. Eval Trace therefore treats execution, artifact checks, human review and final delivery as separate states. The model provider supplies observations; the application decides whether a task may advance.

Application bootstrap first acquires an exclusive local data-directory lock. It holds an OS-backed SQLite transaction in `application-lock.sqlite` before initializing providers, services or task recovery. A second application receives `APP_DATA_DIR_BUSY` before it can change a running task. Canonical paths also prevent a symbolic-link alias from creating another instance. Clean shutdown stops background drains before releasing ownership; process death releases the OS lock automatically. The lock file stays in place.

The local runtime serializes work for one owner and limits concurrent owners to four. SQLite stores durable task facts. Real workspace files remain separated into inputs, drafts and outputs. The API checks ownership before exposing either records or files.

The first step ends in `waiting`. A revision creates another execution attempt; confirmation starts the final step. This preserves a useful timeline without counting minutes spent reading as machine execution time.

The replay provider exercises the same HTTP and workspace path using a known Responses SSE sequence. Its full semantic fingerprint includes the prompt and instructions. A changed safety rule cannot quietly reuse an old response.

Feedback is a second plane. A negative rating creates one cluster keyed by session and workflow step. An administrator records a diagnostic note and executable assertion. The dataset then feeds the offline gate.

Production adapters must strengthen the physical boundaries: Linux uid and filesystem isolation, native Codex App Server, short-lived loopback capabilities, PostgreSQL ownership fences and bounded OTLP export. None of those properties follows merely from passing a local fixture test.

The data directory requires a local filesystem and a single application process. Known Linux NFS/SMB mounts are rejected; other shared filesystems are unsupported. PostgreSQL epochs fence published facts, while the application lock protects local tasks and dispatch. Neither mechanism replicates native history, artifacts or the application journal across hosts. Multi-host takeover still requires a replication protocol, a consistent committed tail and dispatch fencing across lease loss.
