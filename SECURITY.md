# Security

This page is for operators assessing the local demo and reporting a vulnerability.

Report sensitive findings through [GitHub private vulnerability reporting](https://github.com/pengcong2020520/eval-trace/security/advisories/new) when enabled. If the repository remains private, contact its owner through the repository's existing private collaboration channel. Do not post credentials or another user's task data in a public issue.

The local MVP binds to loopback. Its demo password is public demonstration data, not a production credential. Authenticated routes resolve ownership on the server, administrator routes require the reviewer role, and workspaces reject path traversal and input/output overwrites.

The supplied replay provider never sends requests to a model service. Synthetic tapes contain no real customer inputs or gateway keys. Production runtime sandboxing, ephemeral gateway capabilities, telemetry redaction and database fencing are separate acceptance boundaries.

When adding a production adapter, test the denied paths as well as normal operation: another user's files, a stale turn capability, symlink escape, unknown external-write tools, a missing completion frame and unavailable telemetry storage.
