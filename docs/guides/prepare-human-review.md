# Review an answer without seeing the model score

> **Audience** Reviewers and evaluation owners<br>
> **Time** About five minutes for the first case<br>
> **Prerequisites** A queued sample and an administrator or reviewer login<br>
> **Result** A saved decision, an executable check for a confirmed failure and a label for a recorded answer

## Prepare the queue

In **Sandbox**, select **Improve** on a task. In **Traces**, administrators can also choose **Queue review** for a whole conversation or a selected span. For a comparison, open **Compare** and choose **Queue blind pair**. Both replies must address identical prior messages.

A reviewer who has yet to see diagnostics opens [Review & Align → Queue](http://127.0.0.1:4317/review?lang=en). Reviewers see their queue and their own drafts. The page withholds model identifiers, scores, routing reasons and earlier decisions.

## Decide what happened

1. Read the prior messages, the answer under review and any subsequent user comment. A user acknowledgement after the reply stays outside the input used for the regression.
2. Select text in the answer to quote it. Choose **Pass** or **Fail** and write a reason. Skip a sample when the record is too incomplete for a decision.
3. For a first failure, choose the earliest applicable category. Supply an acceptable correction and a short literal phrase to require, exclude or allow at most once.
4. Check that the rule rejects the original and accepts the correction. If it accepts both, make the phrase more specific. A [worked example](../getting-started/03-first-flywheel-loop.md) shows why this matters.
5. Choose **Submit and continue**. The next sample opens automatically. Choose **Undo** within five seconds to return to the previous item.

For a pair, choose A, B or tie and give a reason. A preference records which reply you favored. It supplies no binary human label. See [keyboard shortcuts](../reference/console-controls.md#review-and-calibration).

## Locate the result

An administrator opens **Results** and expands the decision. Follow the links to the source trace or saved items.

| Decision | What the service records |
| --- | --- |
| Pass with an answer | A calibration candidate in **Human labels** |
| Fail with a verified correction | A case in **Reviewed regressions** and a calibration candidate with the same decision ID |
| Confirmed failure with no delivered answer | A regression case. There is no reply for a judge to quote. |
| A, B or tie | A preference for the pair |

Demo, protocol and simulation labels are useful for testing this workflow. They cannot qualify as live calibration evidence.

## Collect an independent decision

Provision separate administrator and reviewer logins in a fresh data directory before collecting live examples. Use `APP_ADMIN_PASSWORD` and `APP_REVIEWER_PASSWORD` as described in [account setup](../reference/env-and-config.md). Never share credentials.

After the first reviewer's undo window closes, a different reviewer opens the same sample and judges independently. The result shows whether the two agreed. Disagreements remain visible for investigation. For a live comparison, check that the source is eligible, complete, and still matches the reviewed evidence. Older decisions without a recorded account mode require fresh independent review.

## Calibrate from the console

1. In **Datasets**, organize the reviewed answers into splits. Move the held-out examples to Test and publish a snapshot. Avoid repeating an input across splits. Edits to the evidence itself require fresh review.
2. Open **Review & Align → Judge alignment**, create a judge or select an existing one and check its rubric. Only eligible Train or Dev items can serve as examples.
3. Select the frozen Test split and run the configured server judge. Examine FP and FN examples. Check the original reply, the human reason and the cited text.
4. Publication requires independent agreement, at least 50 distinct pairs, at least 20 passes and 20 failures, and sensitivity and specificity of 0.90 or higher. Each judgment requires verified evidence in both answer orders. The remaining [live evaluation prerequisites](../reference/evaluation-jobs.md) still apply.

For external evidence, use the [CLI calibration guide](calibrate-binary-judge.md) with the [record template](../templates/calibration-records.template.json) and [rubric template](../templates/binary-rubric.template.json). Empty templates intentionally fail admission. The [handoff template](../templates/human-calibration.template.json) keeps collection separate from scoring.

Use `npm run eval:preflight` to check locally configured files and judge identity without spending model quota. The CLI reports missing prerequisites for L2 and L3. The console also checks server-side publication and current evidence.
