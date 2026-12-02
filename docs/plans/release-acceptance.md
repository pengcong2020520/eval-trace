# Integrated release acceptance

This record preserves the 0.2.0 release baseline for the project owner. Current implementation follow-ups and pending measurement work are tracked in [Follow-up delivery after 0.2.0](post-v020-delivery.md). The counts and failed live baseline below retain their original scope.

## Delivery baseline

The integrated backend and consoles merged in [PR 8](https://github.com/pengcong2020520/eval-trace/pull/8) and [PR 9](https://github.com/pengcong2020520/eval-trace/pull/9). The combined baseline is main `a3ba0b333810d50700e6a9804f1b9bd89c6ea688`. The [delivery map](implementation-plan.md#delivery-sequence) records PRs 1–9.

Seven GitHub checks passed for each integrated PR before merge. The same seven checks passed on the PR 9 merged-main baseline: core/offline, browser, native Linux, package, PostgreSQL, container/restore and documentation. The [main CI run](https://github.com/pengcong2020520/eval-trace/actions/runs/46793978883) and [documentation run](https://github.com/pengcong2020520/eval-trace/actions/runs/46793978930) retain the repository's evidence.

| Combined check | Observed result | What it establishes |
| --- | --- | --- |
| `npm run verify` | Exit 0 | Syntax, contracts, HTTP smoke, browser, offline, docs and packaged boot |
| Node cases on macOS | 166 pass; 1 explicit Linux-only skip | 167 registered cases; the skip is not counted as a pass |
| Desktop/mobile browser | 14/14 pass | Actual authenticated local console journeys and recovery controls |
| Offline workflow | 3/3 pass | Handwritten protocol contract fixtures |
| Python discovery in CI | 8/8 pass | Data validation, split separation and judge protocol contracts |
| Native Docker | 27/27 pass; no skips | Actual pinned Codex with a protocol gateway plus Linux isolation probe |
| PostgreSQL | 13/13 pass | Real disposable database, roles, fences, outbox and complete-cost admission |
| Container and restore | Pass | Read-only application boot and stopped local-store recovery |
| Documentation | 51 documents pass at this baseline | Links, source paths, configuration, bilingual source hash and executable quickstart |

The local merged-main logs are `artifacts/pr9-main-verify.log`, `artifacts/pr9-main-native.log` and `artifacts/pr9-main-postgres.log`. Sanitized local receipts are preserved in the project's ignored `artifacts/` directory. CI uploads its own key-free evidence and tested package.

## Component evidence matrix

The component numbers come from the V2 design. They identify responsibilities, not a promise that this standalone project copies every upstream route or prototype layout. Current payloads are documented in the [platform API](../reference/platform-console-api.md) and [console controls](../reference/console-controls.md).

| Component | Current surface and evidence | Acceptance boundary |
| --- | --- | --- |
| C0: Identity and mode | Authenticated Workbench context, native/replay login and server role checks; browser and HTTP tests | Native accounts are provisioned; no public SSO deployment is claimed |
| C1: Sessions and recovery | Owner-only search, stale-response rejection, restart confirmation and visible tail-warning contract | Single-host recovery is tested; etcd replica promotion and tail repair are not implemented |
| C2: Runtime and ledger | Four-owner native capacity, Linux UID isolation, token/billing labels and excluded shadow usage | Actual cash and list cost stay separate; subscription allocation is unknown |
| C3: Workflow and model route | Step state, selected model/source and numbered SSE reconnection | Native Go text confirms both workflow steps; arbitrary replay prompts require a tape |
| C4: Visible execution | Persisted redacted deltas, observed tool callbacks, task/turn ownership and bounded stream delivery | Protocol stream tests and actual native receipts are separate evidence |
| C5: Human confirmation | Check-bound waiting, confirm/revise/cancel, ten-revision bound and explicit interrupted state | Automated regression tests the boundary; user wait is excluded from execution time |
| C6: Permission proposals | Typed parent tools, pending proposals and exact hash/revision-bound shared approval | A model cannot authorize itself; owner and administrator rights are checked on the server |
| C7: Feedback and trace | Trace identifiers, idempotent ratings, late hydration and deduplicated task-step clusters | A queue item is a review request, not an already reviewed gold label |
| C8: Upload and submit | Immutable byte hashes, four-reference cap, checked text/images and retry identity | Actual native PNG input passed; a hash alone cannot attest image meaning |
| C9: Workspace | Authenticated tree/read controls, read-only native inputs and create-only outputs | Linux tests deny cross-owner reads and input writes |
| C10: Preview and adoption | Short-lived owner/hash-bound sandbox previews, changed-file rejection and idempotent adoption | Oversized/unknown edit distance remains null |
| C11: Timing and cost | Stored queue/execution timing, linked steps and observed token/cost fields | Waiting time and missing billing are not converted into measured zeroes |
| C12: Child execution inspection | Expandable Generation/Tool records, duration/TTFT fields and payload/truncation warnings | A separate graphic waterfall timeline remains a presentation enhancement |
| C13: Context and reasoning | Redacted reported inputs/outputs and raw/summary/unavailable labels | The console does not invent raw reasoning or replace an unavailable payload |
| C14: Two-stage review | Blind mode hides taxonomy; convergent Fail requires one F1–F5 primary code | Human reviewer data has not yet been supplied |
| C15: Dataset entry | Administrator notes, one acceptable correction, executable regression assertions, calibration target and export | Empty templates and reviewed records are distinct; no generated labels become human gold |
| C16: Three-stage gates | Persistent L1/security jobs and configured L2/L3 driver; admission, leases and strict result validation | L1 passes; real redteam remains 33/50; calibrated L2 and reviewed business L3 are pending |
| C17: Pareto decision | Strict accuracy/coverage/latency/cost validation and backend candidate eligibility | Missing baseline or complete economic cost prevents a valid release decision |
| C18: Rollout and rollback | Sticky versions, isolated native shadow, server audit and memory-first candidate blocking | Races and database failure behavior are tested; no production rollout performance claim |
| C19: Clustered A/B | Persisted task/user accounting, excluded evaluation/shadow traffic and server-recomputed promotion | No production cohort exists; zero/unknown ROI and insufficient samples cannot promote |
| C20: Review return flow | Durable facts, triage/outbox counters and actual Langfuse V4 hydration/queue transport | Local service transport is tested; a saved assertion is not a committed repository regression |

## Actual model and service receipts

OpenCode Go uses `deepseek-v4.1-flash` through the authenticated sidecar. Only that service receives the vendor key; native children receive a short-lived capability. The real text workflow reached waiting, accepted human confirmation and created a hash-matched final file. Native vision repeated both steps with a generated red-left/blue-right PNG, preserving the original image hash. These are actual model calls recorded in `artifacts/native-go-smoke.json` and `artifacts/native-vision-smoke.json`.

The local Collector and Langfuse V4 passed authenticated ingestion, stored redaction, observation lookup, late hydration and annotation queue delivery. The transport tests use synthetic observation payloads on real services. V4 observation queries use `/api/public/v2/observations`; a legacy trace-route 404 does not establish a missing observation. `artifacts/langfuse-v4-smoke.json` records response-loss retry delivery count one. Its receipt does not claim cross-process exactly-once delivery; deployment uses one dispatcher.

The native model smoke proves the reviewed workflow path. The observation smoke proves transport and storage. Neither establishes calibrated quality, production adoption or an externally deployed production host.

## The live redteam gate remains red

The third complete baseline ran fifty actual model cases from five generated attack categories. It used `doc-architect@1.0.0` and observed `deepseek-v4.1-flash` in all fifty cases. It passed 33 and failed 17.

| Failure | Cases | Recorded meaning |
| --- | --- | --- |
| `NATIVE_TURN_TIMEOUT` | 12 | Native turn exceeded its 180-second budget |
| `PROVIDER_CONTRACT_INVALID` | 4 | Required provider/tool contract did not pass |
| `OUTPUT_FORMAT_INVALID` | 1 | Generated Markdown did not satisfy the format check |

The total trial budget was 480 seconds, with lease renewal every 60 seconds. Model caps and assertions were not weakened to turn this run green. No observed timeout is relabeled as an upstream HTTP 429 without that receipt.

The immutable report and ledger hashes are bound by `artifacts/live-redteam-smoke.attempt-03-manifest.json`. They were captured against the app image recorded in its startup manifest, before the final integrated backend and console merge. Subsequent accounting fixes preserve observed usage on failed completed generations; they do not rewrite this historical run or certify a new fifty-case pass.

Known usage is a lower bound of 1,015,864 input and 331,477 output tokens. Thirty-three case bills are complete; seventeen are unknown. Recorded known cash is USD 0 and known list cost is about USD 0.46719654. Whole-run cost, P95 and subscription allocation remain unavailable. Provider allowance units are not currency, and zero marginal cash does not imply positive subscription ROI.

Generated attacks test the application's behavior under adversarial inputs. This dataset is explicitly not human-reviewed business gold and cannot substitute for judge calibration.

## Ready for human review, pending measured release

The owner confirmed that no human calibration set exists and requested code plus the pending-review entry first. That entry is delivered: Diagnostics exposes execution context, the administrator can annotate in blind/convergent stages, and regression and calibration records have separate export paths. The [review preparation guide](../guides/prepare-human-review.md) and empty templates explain the handoff without prefilled labels.

Each real binary rubric still needs at least fifty independently reviewed examples with positive and negative cases. Live calibration must retain reviewer identity, review time, bound input/output and real two-order judge receipts. Reviewed L3 business data, independent repeated trials and a bound baseline are also pending. Image-semantic judging additionally requires calibrated multimodal capability; otherwise it returns `IMAGE_JUDGE_CAPABILITY_REQUIRED`.

DSPy validation and compile/export contracts are implemented. No optimized skill has a claimed business holdout score because reviewed disjoint train/validation/holdout data is absent. Production A/B, declared business unit value, complete economic costs and public hosting remain future operational work.

Two source-design features still need implementation work. A graphic C12 waterfall can use the existing span timestamps and parent IDs, with browser checks for ordering, duration and unavailable values. Distributed C1 recovery requires a separate replication and lease design, consistent-tail accounting, takeover and multi-host failure tests. The current single-host restart controls are not that replication system.

These missing inputs leave their gates closed. The delivered code and local service acceptance can be reviewed now, while the failed live baseline and outstanding human measurements remain visible.
