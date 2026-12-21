# Console controls and evidence boundaries

Use the [walkthrough](../guides/use-the-consoles.md) for a first run and the [HTTP reference](ui-and-api-contracts.md) to integrate another client. The [application shell](../../web/src/components/AppShell.tsx) filters navigation by role. The server authorizes every request.

## Access and navigation

| View | Route | Access |
| --- | --- | --- |
| Traces | `/traces` | Administrators and owners of their own traces |
| Datasets | `/datasets` | Administrator |
| Experiments | `/experiments` | Administrator |
| Review & Align | `/review` | Administrators see all tabs. Reviewers see their blind queue. |
| Rollout | `/rollout` | Administrator |
| Sandbox | `/sandbox` | Administrators and developers in their own workspaces |
| Connections | Open from the sidebar or **Connect app** | Administrator |

Local demo sign-in preselects the administrator. The account switch opens another local demo session. Provisioned accounts start with blank fields. Use `?lang=zh` or `?lang=en` for a language-specific link. The language switch remembers the choice on this browser.

## Reading a trace

- Press `/` to focus search. Use the arrow keys on a row to move through a page. Filters apply on the server. Each page contains at most 200 results, and only visible rows plus a small buffer are mounted.
- A check mark means execution completed. A red layer code identifies a reported failed gate. The minimum score column and both score bounds use the lowest numeric score on the trace. An absent score stays unavailable.
- Drag the divider or focus it and use the arrow keys. Double-click to restore its default. On narrow screens the selected detail takes the available width.
- **Chat & quality** shows roles, messages, the three quality layers, and links to a failure, empty retrieval or slow step when recorded. A file or format check verifies delivery only. The quality cards require evaluation evidence.
- **Spans** connects the tree to the waterfall. Use a row to inspect the recorded input and output, retrieved documents, tool parameters and timing. A large payload starts folded at 4 KiB. Size warnings start above 16 KiB. A truncated capture cannot recover omitted bytes.
- Trace TTFT uses a reported root value first. Otherwise it measures from trace start to the earliest observed generation token, including work before that call. A generation span uses its own start. Hidden timing and unavailable intervals cannot establish a duration. Overlapping spans are concurrent evidence and their durations need not add up to wall time.
- **Copy link** preserves the trace, tab and selected node. The recipient needs permission. **Add to dataset** and **Queue review** target the selected span in **Spans**, or the entire trace in the conversation view.
- **Compare** offers traces from the same session and lets you enter another ID. A blind comparison requires matching inputs. Reviewers receive anonymized alternatives in stable randomized order.

## Datasets and experiments

Drafts are editable. A published snapshot freezes its hash and split membership. Filter by split, open **Source trace** to check provenance or export the version as JSON or JSONL. A red/green check runs the same assertion against the observed and corrected responses.

In **Experiments**, select a completed baseline and candidate. The comparison reports paired differences, sample counts, uncertainty and unavailable metrics. Open a row for individual assertions, changed output lines and links to trials. Repeated trials and missing pairs affect which conclusions are supported. See [evaluation math](../concepts/evaluation-math-and-flywheel.md).

Use **Runs** for execution history and **Gates & Pareto** for release prerequisites. Jobs refresh while active. Live results, replay reports and incomplete evidence carry different labels.

## Review and calibration

| Shortcut | Action |
| --- | --- |
| `J` / `K` | Next / previous item |
| `Y` / `N` | Pass / fail |
| `1`–`9` | Mark fail and pick one of the first nine visible categories on a first review |
| `A` / `T` / `B` | Prefer answer A, tie or prefer B on a pair |
| `C` | Focus the reason field |
| `Ctrl+Enter` or `⌘+Enter` | Submit and continue |

Drafts belong to one reviewer and one version of the material. The service rechecks the revision on save. A submitted decision has a five-second undo window. Inspect **Results** for the source trace and created cases. **Taxonomy** manages failure categories.

**Judge alignment** uses the human label as reference. Select a false positive (FP) or false negative (FN) to read the human reason alongside verified judge quotations. Recalibration runs on the server. See [blind review](../guides/prepare-human-review.md) for eligibility rules.

## Rollout

The server checks the current revision, configuration and evidence before advancing. Editing version bindings and thresholds requires traffic to be off. Refresh stale state before retrying. The five-minute guardrail window, user-cluster A/B test and incident history have different time horizons. Follow a flagged sample back to its trace.

Emergency rollback halts the candidate and opens an incident. Claim the incident and verify recovery before starting a new release. The service distinguishes a drill receipt from fresh live stable-version observations. Fixture A/B simulations have no promotion rights.

## Sandbox

The authenticated event stream resumes with the last acknowledged event ID. A 30-second heartbeat watchdog reconnects a stalled stream. Action buttons wait for the refreshed server snapshot, preventing a late event from authorizing a second submission. Search retrieves a page of the signed-in owner's sessions.

**Verify & preview** checks bytes against the recorded SHA-256. Adopting a file requires that same digest in the receipt. Interrupted or rejected work cannot create a successful artifact. A negative rating enters review for the logical step.

## Verification scope

The desktop and mobile journeys cover [sandbox](../../tests/v1-sandbox.browser.spec.mjs), [traces](../../tests/v1-traces.browser.spec.mjs), [datasets and experiments](../../tests/v1-experiments.browser.spec.mjs), [review](../../tests/v1-review.browser.spec.mjs), [rollout](../../tests/v1-rollout.browser.spec.mjs) and [cross-page actions](../../tests/v1-workflow.browser.spec.mjs). Each browser journey checks for script errors and content-security violations. A protocol double can exercise a configured judge or Pareto layout without establishing live quality.
