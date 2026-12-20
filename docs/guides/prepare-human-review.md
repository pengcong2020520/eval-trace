# Prepare the first human review set

> **Audience**: Reviewers preparing a release evaluation<br>
> **Time**: Depends on the number of real samples<br>
> **Prerequisites**: Native workflow outputs, an administrator account and an agreed binary rubric<br>
> **Result**: Human-reviewed examples ready for live calibration, without invented labels

## Review a conversation

Submit **Report a problem** on a task or import and sample [acquisition journeys](../reference/acquisition-campaign.md). Open [Blind review](http://127.0.0.1:4317/review) from **Feedback & regression**. On a loopback demo you can enter as the local administrator. Use a [separate reviewer account](../reference/env-and-config.md) for independent decisions.

1. Read the original input, sent replies and channel receipts. Drafts are marked separately. Skip incomplete evidence. No model scores, queue reasons or previous labels appear in this view.
2. Select **通过** (pass) or **不通过** (fail) and write your reason. **保存草稿** saves a private draft. Changing samples also saves your edits.
3. For a first failure, choose the earliest F1–F5 category and give an acceptable reply. Quote the offending text, a repeated fragment allowed at most once, or a required phrase from your correction. **引用** copies an AI message or a selection within it. These checks use exact text. Paraphrases need further review.
4. Choose **核对标注** to inspect your decision, then **确认提交**. A pass creates a calibration candidate. A failure also creates a regression with the same ID. The server verifies that the check rejects the old response and accepts the example before it saves either record. This proves the check can discriminate the pair. A new execution is still required to test the agent.
5. Sign in as a different reviewer to judge the same material independently. Disagreement keeps the record out of the calibration set. Never share credentials between reviewers.

## Export and calibrate

Administrators can download candidates and regressions under **标注成果**. New acquisition imports check matching scenarios on sent AI text only. Each receipt lists regression results. The document replay job counts campaign cases separately. Blind-review cases stay out of automatic optimizer splits.

Independent review exports require two matching decisions on eligible native or external evidence with separate non-demo identities. Demo, protocol, redacted and simulated campaign data cannot qualify for live calibration. Download the matching rubric and reviewed records for one version. Run the [binary calibration command](calibrate-binary-judge.md) only after reaching 50 distinct pairs, including at least 20 passes and 20 failures. The CLI checks the rubric binding and class counts before requesting judgments.

For legacy cases in **Feedback & regression**, choose one destination and supply your own L1 assertion or binary rubric. Those calibration candidates also require independent review.

Use the [empty calibration template](../templates/human-calibration.template.json) to start the handoff. It contains no labels. The [records array](../templates/calibration-records.template.json) and [rubric file](../templates/binary-rubric.template.json) are separate CLI starting files; the empty records array deliberately fails calibration admission. Each rubric needs at least fifty independently reviewed examples with both positive and negative cases. Record the actual reviewer identity and review time, preserve each input/output binding, and run the real two-order judge to obtain its receipts.

Follow [binary judge calibration](calibrate-binary-judge.md) for the exact record schema and command. A fixture or generated attack is useful for a software test; it cannot supply missing human gold.

Configure the approved rubric, calibration, reviewed dataset and bound baseline paths using the [live evaluation job reference](../reference/evaluation-jobs.md). The console then rechecks admission before making model calls. A missing or changed artifact keeps the stage closed.

After configuring those files and judge identity, run `npm run eval:preflight`. It checks local admission without spending model quota and exits 1 while a prerequisite is absent or invalid. The JSON report names the current blocking reason for L2 and L3. An admitted artifact set still needs actual live trials and independent review of its provenance before release.
