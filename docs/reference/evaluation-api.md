# From a trace to a release

Use the paths below under `/api/v1`. Sign in as an administrator and pass the session as a Bearer token. See [trace intake and key scopes](ui-and-api-contracts.md) for machine access. For a first run without a provider, use `npm run eval:offline -- --save-db .data` and open the experiment list.

## Save a case

In the console, open **Datasets** and create a draft. In replay mode, **New case → Use runnable replay example** fills in the prompt, attachment and two contrasting responses. Give the case a key. Confirm the rule catches the original and accepts the correction, save it and choose **Publish snapshot**. The version selector switches between the editable draft and its read-only snapshots.

1. Send `POST /datasets` with `{"name":"Answer quality","kind":"regression"}`. Other kinds are `capability`, `calibration` and `mixed`.
2. Send `POST /datasets/:id/items/from-trace` with a `traceId` and optional `spanId`. This pins the trace. For chat, the case keeps the visible conversation through the question and puts the assistant’s answer in `expected.failedOutput`. A later acknowledgement stays outside the case. A sealed request root uses prior deliveries from its own session and the recorded initial history.
3. Edit a draft with `PATCH /datasets/:id/items/:itemId`. Supply `expected.failedOutput`, `expected.correctedOutput` and [executable assertions](evaluation-artifacts.md). Send the same fields to `POST /datasets/:id/items/verify` to check that the original fails and the correction passes.
4. Send `POST /datasets/:id/versions` with optional `notes`. The snapshot has a content hash and fixed splits. Edits continue on the draft. Duplicate inputs across splits prevent freezing.

Use `GET /datasets/:id` for versions. Filter `GET /datasets/:id/items` by `versionId`, `split`, `q`, `offset` and `limit`. Add or delete drafts through `POST /datasets/:id/items` or `DELETE /datasets/:id/items/:itemId`. Import up to 1,000 rows as an `items` array or a JSONL `content` string at `POST /datasets/:id/import`. Download `GET /datasets/:id/export?format=jsonl&versionId=…` for a reproducible snapshot. JSON is the default.

Check `replayable` before publishing. A case can be reviewed even when its input is incomplete. Resolve masked or truncated text, unsupported roles, and missing files in the draft. A text attachment needs its upload path, complete content and matching SHA-256. A review cannot certify attachment bytes the reviewer never saw.

## Run and compare

Start from a snapshot with **Run experiment**. To compare two completed runs, select **Set baseline** on one and **Compare** on the other. The case drawer shows aligned assertions and output changes. **View spans** opens the recorded trial. Administrators also get **Original trace** links when the contributing traces still exist locally.

Send `POST /experiments` with the frozen `versionId`, `action` set to `run`, optional `variant`, `repeat` and `k`. A run uses fresh accounts, up to 20 repeats, at most 200 trials and one active job. Native runs require independently reviewed cases. Query `GET /experiments/:id` until the status changes. CLI reports and imports use the same result store.

For a multi-turn case, supply `input.messages` in order with `user` and `assistant` text turns ending in a user question. Replay and external adapters receive the preceding turns as history. The server validates the entire version before starting. An incomplete input, a provider without history support (including native), or a requested revision without a confirmation step blocks the run. A missing recording leaves the trial unscored.

For external evidence, send the following body to `POST /experiments`. The response contains the two IDs. Use `trials` on a case for multiple observations.

```json
{
  "baseline": {"name": "Before", "cases": [
    {"id": "a", "input": "Which day?", "pass": false, "output": "Soon"}
  ]},
  "candidate": {"name": "After", "cases": [
    {"id": "a", "input": "Which day?", "pass": true, "output": "Monday"}
  ]}
}
```

- `GET /experiments/compare?baseline=…&candidate=…` returns the matrix and counts. Use `bucket` with `regressed`, `fixed`, `stillFailing`, `highVariance` or `disagreement`. Use `GET /experiments/compare/case` with both IDs and `itemKey` for the underlying trials and trace links.
- Match cases by key and supply the actual input on the case or each trial. A single verdict counts as one trial. For repeated runs, supply every observation and keep `repeat` and `total` consistent. Missing or conflicting inputs, different scoring rules, duplicate trial identifiers, unequal repetitions and aggregate-only results are excluded. Open the case to inspect `reasons` and the reported observations.
- `summary.samples` counts reported samples. `summary.validSamples` counts the samples eligible within a run. The comparison cards and tests use only matched cases, with per-arm totals in `pairedSummary`. An empty comparison has no p-value. Experiment results remain `diagnostic_only`, including significant results.
- A case passes the binary comparison when every repeat passes. McNemar uses the exact two-sided test through 25 discordant pairs and a continuity-corrected approximation above that. Fewer than six discordant pairs return `UNDERPOWERED`.
- Wilson intervals summarize trial-level binary results. Paired bootstrap uses 1,000 resamples of matched cases, with at least 10 pairs for means or 20 for P95 of per-case mean latency. `passAtK` estimates at least one success. `passHatK` estimates all k successes. Both use sampling without replacement. Replays describe fixture behavior.
- `GET /experiments/gates` shows L1, Security, mutation checks, judge eligibility and L3. Send a `stage` of `L1`, `security`, `L2` or `L3` to the same path using POST. `GET /experiments/pareto` keeps comparable diagnostic runs separate from admitted live evidence.

## Review and calibrate

Send `POST /review/queue` with a trace ID. Add `otherTraceId` for two answers to the same input. Reviewers retrieve `GET /review/queue` and `GET /review/queue/:id`. Each save carries the current `binding`, `revision` and `fields`. The server binds identities to the session. Use the following POST suffixes on the item.

| Suffix | Effect |
| --- | --- |
| `/draft` | Save a private draft and use the new revision. |
| `/verify` | Preview a failed answer with `verdict` set to `fail`, `correctedOutput`, `check` (include, exclude or once) and `phrase`. The response shows both outcomes even if the check fails. Submission repeats the check and requires a note and active `failureId`. |
| `/submit` | Submit a note and verdict (pass, fail, A, B or tie). An independent reviewer sees the original evidence. For sealed cases, the server waits for agreement before creating a regression draft. |
| `/undo` | Send the returned decision `id` within five seconds. Scores, saturation and derived samples revert together. |

After two reviewers agree on a failure and both undo periods expire, publish the reviewed regression set and rerun L1. Check the [required versions and case results](evaluation-jobs.md#local-stages-and-evidence). An earlier snapshot cannot acquire approval retroactively.

Administrators can query `GET /review/results` and `GET /taxonomy`. Add a category through `POST /taxonomy` or update it with `PATCH /taxonomy/:id`. Set `mergeInto` to an active category ID to merge. Each changed boundary resets the saturation window and keeps original labels auditable.

Use `GET /evaluators/examples?split=dev` or `split=train` to find labeled few-shot candidates. Search by input, key or dataset name with `q` and paginate with `limit` and `offset`. A blocked row includes a reason and omits the answer. Save at most eight eligible IDs. Test examples and overlapping inputs are excluded from the rubric.

Create a judge with `POST /evaluators` and a name, rubric and optional `fewShotIds`. Only Train or Dev items qualify. A matching Test input or source trace blocks reuse. Edit with `PATCH /evaluators/:id` and the current revision. An edit invalidates publication.

Send `revision`, `versionId` and `split` to `POST /evaluators/:id/calibrate`. The [server judge](env-and-config.md) checks both orders with at most two workers and 100 examples. Check `GET /evaluators/:id` for progress, then read `GET /evaluators/:id/calibrations/:reportId`. Offline inspection accepts an `artifact` or `observations` with an ID, `humanPass` and `judgePass`. Counts and Cohen’s κ are computed on the server.

Only verified live evidence can clear the calibration prerequisite through `POST /evaluators/:id/publish` with `revision` and `calibrationId`. Publication requires at least 50 examples, 20 per class and both TPR and TNR of 0.90 or higher. Browser uploads and demo reviews remain diagnostic. The [live job checks](evaluation-jobs.md) also validate the baseline, model and independent release dataset.

## Control a release

Read `GET /rollout/overview` for the latest revision, versions, safety metrics and active incidents. Configure versions and thresholds using `PATCH /rollout/config` while off. Send the revision, next target and reason to `POST /rollout/advance`. A replay rehearsal uses `mode` set to `fixture-drill`. Its results cannot admit real traffic.

Use `POST /rollout/rollback` to stop exposure. Claim and resolve the incident through `POST /rollout/incidents/:rev/claim` and `POST /rollout/incidents/:rev/resolve`. A new release waits for recovery checks.
