# Turn a reported failure into a regression check

> **Audience**: Developers trying the reviewer workflow  
> **Time**: About five minutes  
> **Prerequisites**: The local workbench started with Node.js 24  
> **Result**: One annotated failure cluster and an executable assertion

Sign in as the demo user. Submit the prefilled batch-export specification. Read the outline, request the supplied revision, then confirm it. The final artifact includes the batch limit and SHA-256 verification requirement.

Give the task negative feedback and explain which requirement should become a regression contract. Repeating the rating updates the same step cluster; it must not flood the queue.

Sign out and use the administrator demo account. Open the annotation queue, inspect the execution attempts, write an open diagnostic note, and select an executable assertion. For this scenario, require the final output to include `500` and `SHA-256`.

Save the annotation. Its corrected output is one reasonable answer, while the assertion captures the actual invariant. The dataset page now contains the regression case.

The automated HTTP journey performs the same steps:

```bash
npm run test:http
```

It then changes `500` to `100` in the observed output. The original observation must pass; the damaged one must fail. That red/green pair is the evidence that the annotation can prevent regression.
