# Turn a reported failure into a regression check

> **Audience**: Developers trying the reviewer workflow  
> **Time**: About five minutes  
> **Prerequisites**: The local workbench started with Node.js 24  
> **Result**: One annotated failure cluster and an executable assertion

Sign in as the demo user. Submit the prefilled batch-export specification. Read the outline, request the supplied revision, then confirm it. The final artifact includes the batch limit and SHA-256 verification requirement.

Give the task negative feedback and explain which requirement should become a regression contract. Repeating the rating or triggering implicit anomaly signals (`high_revision_count`, `task_failed`, `high_edit_distance`) merges reasons onto the same `(owner, thread, task, step)` cluster; it must not flood the queue. Optional positive sampling (`stratified_positive_sample`) stays off by default (`EVAL_POSITIVE_SAMPLE_RATE=0`) so deterministic local runs remain unchanged unless enabled.

Sign out and use the administrator demo account. Open the annotation queue, inspect the execution attempts, write an open diagnostic note, and select an executable assertion. For this scenario, require the final output to include `500` and `SHA-256`.

Save the annotation. Its corrected output is one reasonable answer, while the assertion captures the actual invariant. The dataset page now contains the regression case, and `POST /admin/dataset/export` can export either the raw archive (`target: "all"`) or validated `regression`, `calibration` and leakage-free `dspy` splits (also available offline via `npm run eval:dataset` with a versioned `dataset-manifest.json`).

The automated HTTP journey performs the same steps:

```bash
npm run test:http
```

It then changes `500` to `100` in the observed output. The original observation must pass; the damaged one must fail. That red/green pair is the evidence that the annotation can prevent regression.
