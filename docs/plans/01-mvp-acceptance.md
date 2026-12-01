# MVP acceptance record

This record is for the project owner verifying [PR 1](https://github.com/pengcong2020520/eval-trace/pull/1). It reports local evidence from 1 December 2026. PR checks and the merged-main rerun passed; the merged commit is `f23c262969def31902bb6f868c2d98c228de53d7`. The feature branch was removed locally and remotely.

| Gate | Observed result |
| --- | --- |
| Node contract tests | 13 passed; no skipped tests |
| HTTP smoke | Health, login, review, confirmation and artifact passed |
| HTTP E2E | Revision, feedback, annotation and red/green regression passed |
| Browser E2E | 4 passed across desktop and 390px mobile |
| Offline L1 | 3/3; no external model calls |
| Injected 500→100 regression | 0/3; expected exit code 1 |
| Documentation | Links, paths, config, translation baseline and Quickstart passed |
| Package deployment | Distributed archive boots and completes the workflow |

The browser journey reloads the page and verifies the same artifact SHA-256. Denied paths include foreign-session access, non-admin queue access, unsupported replay requests, path/symlink escape, input overwrite, incomplete skill execution and provider-side attachment tampering.

The original archive's seven module tests were reviewed separately. Their passing result was not substituted for this application's end-to-end evidence.

All local evaluation observations come from handwritten protocol fixtures. This delivery does not claim real-model accuracy, live LLM-judge calibration, Linux uid sandbox acceptance, Langfuse storage or production A/B significance.
