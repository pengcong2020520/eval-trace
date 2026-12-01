# Why execution and feedback share a contract

This page is for architects assessing the local application boundary.

A task can sound complete while its output file is missing. Eval Trace therefore treats execution, artifact checks, human review and final delivery as separate states. The model provider supplies observations; the application decides whether a task may advance.

The local runtime serializes work for one owner and limits concurrent owners to four. SQLite stores durable task facts. Real workspace files remain separated into inputs, drafts and outputs. The API checks ownership before exposing either records or files.

The first step ends in `waiting`. A revision creates another execution attempt; confirmation starts the final step. This preserves a useful timeline without counting minutes spent reading as machine execution time.

The replay provider exercises the same HTTP and workspace path using a known Responses SSE sequence. Its full semantic fingerprint includes the prompt and instructions. A changed safety rule cannot quietly reuse an old response.

Feedback is a second plane. A negative rating creates one cluster keyed by session and workflow step. An administrator records a diagnostic note and executable assertion. The dataset then feeds the offline gate.

Production adapters must strengthen the physical boundaries: Linux uid and filesystem isolation, native Codex App Server, short-lived loopback capabilities, PostgreSQL ownership fences and bounded OTLP export. None of those properties follows merely from passing a local fixture test.
