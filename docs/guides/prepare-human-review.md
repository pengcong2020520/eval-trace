# Prepare the first human review set

> **Audience**: Reviewers preparing a release evaluation<br>
> **Time**: Depends on the number of real samples<br>
> **Prerequisites**: A running server, a queued sample and an administrator or reviewer login<br>
> **Result**: A saved decision, an automatic check for each confirmed failure, and a calibration candidate

## Start blind review locally

Choose **Report a problem** on a task, or import and sample [acquisition journeys](../reference/acquisition-campaign.md). Open [Blind review](http://127.0.0.1:4317/review) directly or select **Open blind review** in **Feedback & regression**. The page builds the check from the text you select.

On a loopback demo you can enter as the local administrator. Use a [separate reviewer account](../reference/env-and-config.md) for independent decisions.

## Review and submit a conversation

1. Read the original input, sent replies and channel receipts. Drafts are marked separately. Skip incomplete evidence. No model scores, queue reasons or previous labels appear in this view.
2. Select **通过** (pass) or **不通过** (fail) and write your reason. **保存草稿** saves a private draft. Switching samples also saves your edits.
3. For a first failure, choose the earliest F1–F5 category and supply an acceptable reply. Quote the offending text, a repeated fragment allowed at most once, or a required phrase from your correction. **引用** copies an AI message or a selection within it. These checks match exact text, and paraphrases need further review.
4. Select **核对标注** to inspect your decision, then select **确认提交**. For a failure, the server saves both records only if the check rejects the original and accepts the correction. Run the agent again to test the fix.

## Add a second reviewer login

Independent review exports require two matching decisions from separate non-demo identities.

1. For a new local review environment, provision distinct `APP_ADMIN_PASSWORD` and `APP_REVIEWER_PASSWORD` values before starting the server. Use a fresh `APP_DATA_DIR` and collect the samples there. See [account setup](../reference/env-and-config.md).
2. Never share credentials between reviewers.
3. Sign in as `reviewer` if `admin` went first, or as `admin` if `reviewer` went first. Then open the same material in [Blind review](http://127.0.0.1:4317/review) and judge it independently.
4. Inspect the decision with **核对标注** and submit with **确认提交**. Disagreement keeps the record out of the calibration set.

## Separate calibration and regression

The first decision determines what the server saves.

| Entry and verdict | Created record | Requirement |
| --- | --- | --- |
| Pass (**通过**) in **Blind review** | Calibration candidate | Two matching decisions before independent export |
| Failure (**不通过**) in **Blind review** | Calibration candidate and regression with the same ID | Original fails and correction passes |
| Legacy case in **Feedback & regression** | One chosen destination with your own L1 assertion or binary rubric | Independent review for calibration candidates |

- Administrators download candidates and regressions under **标注成果**.
- New acquisition imports check matching scenarios on sent AI text only, and each receipt lists regression results.
- The document replay job counts campaign cases separately.
- Blind-review cases stay out of automatic optimizer splits.

## Check which evidence qualifies

A loopback demo allows local administrator sign-in so you can work through the review flow. Treat demo activity as separate from live calibration evidence.

- Demo, protocol, redacted and simulated campaign data cannot qualify for live calibration.
- Independent review exports require two matching decisions on eligible native or external evidence with separate non-demo identities.
- A fixture or generated attack is useful for a software test and cannot supply missing human gold.

## Export records and calibrate the judge

Under **标注成果**, download the matching rubric and reviewed records for one version. Confirm that the exported set meets every admission threshold before requesting judge calls.

| Requirement | Threshold |
| --- | --- |
| Independent agreement | Two matching decisions from separate non-demo identities |
| Reviewed pair count | At least 50 distinct pairs for each rubric |
| Class counts | At least 20 passes and 20 failures |
| Judge receipts | Real two-order judge run with preserved input and output bindings |

Run the [binary calibration command](calibrate-binary-judge.md) with the two matching downloads. The CLI checks the rubric binding and class counts before requesting judgments.

Use the supplied template files to start the handoff without invented labels.

- The [empty calibration template](../templates/human-calibration.template.json) starts the handoff and contains no labels.
- The [records array](../templates/calibration-records.template.json) and [rubric file](../templates/binary-rubric.template.json) are separate CLI starting files. The empty records array deliberately fails calibration admission.

Record the actual reviewer identity and review time, preserve each input and output binding, and run the real two-order judge to obtain its receipts. Follow [binary judge calibration](calibrate-binary-judge.md) for the exact record schema and command.

## Run local admission preflight

Configure the approved rubric, calibration, reviewed dataset and bound baseline paths using the [live evaluation job reference](../reference/evaluation-jobs.md). The console rechecks admission before making model calls, and a missing or changed artifact keeps the stage closed.

After configuring those files and judge identity, run the local preflight check.

```bash
npm run eval:preflight
```

The command checks local admission without spending model quota and exits 1 while a prerequisite is absent or invalid. Its JSON report names the current blocking reason for L2 and L3. An admitted artifact set still needs actual live trials and independent review of its provenance before release.
