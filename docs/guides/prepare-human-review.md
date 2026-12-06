# Prepare the first human review set

> **Audience**: Reviewers preparing a release evaluation<br>
> **Time**: Depends on the number of real samples<br>
> **Prerequisites**: Native workflow outputs, an administrator account and an agreed binary rubric<br>
> **Result**: Human-reviewed examples ready for live calibration, without invented labels

Open Diagnostics after a real task. Inspect the recorded tool calls, current input and generated artifact. If a result needs review, use Report a problem (`explicit_negative_feedback`). The triage queue also captures implicit anomalies automatically—`high_revision_count`, `task_failed` (with sanitized error codes only), and `high_edit_distance` on adoption—merging multiple reasons onto the same `(owner, thread, task, step)` cluster without creating duplicate items. To gather unbiased positive examples for judge calibration, explicitly set `EVAL_POSITIVE_SAMPLE_RATE` (default `0`, disabled) so completed tasks without negative signals enter triage under `stratified_positive_sample`. The administrator's Feedback & regression view shows pending items with redacted execution context.

Start in blind mode. Decide Pass or Fail from the output and write an open note before choosing a failure taxonomy. Convergent review asks for one primary F1–F5 failure and optional secondary tags. A corrected answer is one acceptable solution; it does not force every future output to match that answer byte for byte.

Choose calibration as the target when collecting judge examples. Regression cases carry executable assertions and are exercised by Run L1; calibration cases stay separate. Export targeted sets with `POST /admin/dataset/export` (`target: "regression"`, `"calibration"`, `"dspy"`, or `"all"`) or offline with `npm run eval:dataset -- --input <export.json> --target calibration --out-dir artifacts/calibration-bundle`. The `calibration` export outputs `inputSha256`, `candidateSha256` and `reviewReceipt` with `source: "authenticated-annotation"` and `eligibleForLiveCalibration: false`. An authenticated annotation is an audit record—never live `human-review` gold—and must be independently reviewed and promoted before live calibration admission.

Use the [empty calibration template](../templates/human-calibration.template.json) to start the handoff. It contains no labels. The [records array](../templates/calibration-records.template.json) and [rubric file](../templates/binary-rubric.template.json) are separate CLI starting files; the empty records array deliberately fails calibration admission. Each rubric needs at least fifty independently reviewed examples with both positive and negative cases. Record the actual reviewer identity and review time, preserve each input/output binding, and run the real two-order judge to obtain its receipts.

Follow [binary judge calibration](calibrate-binary-judge.md) for the exact record schema and command. A fixture or generated attack is useful for a software test; it cannot supply missing human gold.

Configure the approved rubric, calibration, reviewed dataset and bound baseline paths using the [live evaluation job reference](../reference/evaluation-jobs.md). The console then rechecks admission before making model calls. A missing or changed artifact keeps the stage closed. Image-semantic judging additionally requires a calibrated multimodal judge; hashes alone are not image evidence.

After configuring those files and judge identity, run `npm run eval:preflight`. It checks local admission without spending model quota and exits 1 while a prerequisite is absent or invalid. The JSON report names the current blocking reason for L2 and L3. An admitted artifact set still needs actual live trials and independent review of its provenance before release.
