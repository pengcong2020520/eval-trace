# Turn an answer into a regression check

> **Audience** Developers and reviewers trying a local replay<br>
> **Time** Five minutes<br>
> **Prerequisites** [A running local server](01-zero-key-quickstart.md) in replay mode<br>
> **Result** A checked correction linked to its source trace and a separate human label

## Inspect the reply

Sign in with the local demo administrator at [Sandbox](http://127.0.0.1:4317/sandbox?lang=en). Choose **Run sample**, then **Confirm and continue** after reading the outline. The final specification says that an import accepts up to 500 files. It leaves out a worked example for someone who has 501.

For this exercise, use an extra acceptance criterion. The specification must show what to do with the first file over the limit. Enter this criterion under **Feedback** and choose **Improve**. Wait for **Feedback queued for review**.

## Prove the rule catches the omission

1. Open [Review & Align → Queue](http://127.0.0.1:4317/review?lang=en). Read the user request and the final reply. A report asks for review. The reviewer decides if something failed.
2. With the exercise criterion in mind, select **Fail**, choose the matching category and enter a reason such as “No example covers 501 files.”
3. Select **Must include**, enter `501 个` as the check phrase and supply this short **Corrected response**.

   > 上限为 500 个。上传 501 个时提示分批上传。

4. Confirm that the original fails and the correction passes. As a counterexample, replace the phrase with `500`. Both answers contain it, so submission is blocked. Restore `501 个`.
5. Choose **Submit and continue**. You have five seconds to undo the decision. Under **Results**, open **Regression case** to inspect the saved correction and its source.

This literal check protects one narrow example. For a real review, use the actual acceptance criteria and an adequate full correction. Keep a passing answer when it meets the request.

## Reuse the case

Edit the draft in **Datasets**. Publishing a snapshot freezes the cases, splits and content hash. Use the [runnable replay example](../reference/evaluation-api.md#save-a-case) if a captured prompt lacks the attachment needed by the supplied tape. A separate human label in **Human labels** records the original reply's verdict. Local demo labels stay diagnostic.

To test the underlying replay contract in a temporary workspace, run the HTTP journey.

```bash
npm run test:http
```

This journey checks a different invariant. It changes the observed limit from `500` to `100` and verifies that the check detects the change. It leaves your local review untouched.
