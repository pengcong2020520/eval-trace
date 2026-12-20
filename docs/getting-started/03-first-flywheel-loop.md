# Turn a reported failure into a regression check

Turn negative feedback from the local workbench into an annotated failure cluster, a saved regression case, and an executable assertion proven with a red/green check.

> **Audience**: Developers trying the reviewer workflow<br>
> **Time**: About five minutes<br>
> **Prerequisites**: The local workbench started with Node.js 24<br>
> **Result**: One annotated failure cluster and an executable assertion

## 1. Run the scenario and flag the gap

1. Sign in as the demo user.
2. Submit the prefilled batch-export specification.
3. Read the outline, request the supplied revision, and confirm it. The final artifact includes the batch limit and SHA-256 verification requirement.
4. Give the task negative feedback and explain which requirement should become a regression contract. Repeating the rating updates the same step cluster and must not flood the queue.

## 2. Review the report

To judge the response without diagnostic hints, open [blind review](../guides/prepare-human-review.md). A report alone does not establish a failure. Mark the response as a pass if it preserves the requirements.

To reproduce the scripted check below, use the advanced form on a fresh queue item.

1. Sign out and sign in with the administrator demo account.
2. Open the annotation queue and inspect the execution attempts.
3. Write an open diagnostic note and select an executable assertion. For this scenario, require the final output to include `500` and `SHA-256`.
4. Save the annotation. The dataset page now contains the regression case.

> [!NOTE]
> The corrected output captures one reasonable answer. The assertion captures the actual invariant future runs must satisfy.

## 3. Prove the check catches regressions

The automated HTTP journey uses a separate temporary workspace. It supplies the assertion and never changes your review.

```bash
npm run test:http
```

It then changes `500` to `100` in the observed output. The original observation must pass, and the damaged one must fail. That red/green pair is the evidence that the annotation can prevent regression.
