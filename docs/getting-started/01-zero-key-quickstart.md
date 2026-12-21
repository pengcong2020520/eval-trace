# Run the zero-key contract gate

Run a batch import specification through the local HTTP service and inspect the regression report in `artifacts/`. The smoke test confirms and reads a file in a temporary workspace, then removes that workspace.

> **Audience**: Developers opening the checkout for the first time<br>
> **Time**: About one minute<br>
> **Prerequisites**: Node.js 24 or later, with no Docker or model API key<br>
> **Result**: A real local HTTP workflow and an offline regression report

## Run the smoke test and offline gate

From a fresh checkout, install the locked dependencies with `npm ci`. Then run the checks from the repository root.

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

The smoke test starts an ephemeral application, authenticates a demo user, submits the supplied batch-export request, waits for review, confirms it, and reads the generated artifact. It removes its temporary workspace afterward.

Successful smoke output ends as shown below.

```text
SMOKE PASS: health -> login -> waiting -> confirm -> artifact
```

## Check the offline report and provenance

The offline gate consumes the checked-in SSE tapes through the replay HTTP server and writes its report under `artifacts/`. Confirm that the report records these values.

- `source: handwritten-protocol-fixture`
- `sampleCount: 3`
- `passed: 3`
- `modelApiCalls: 0`

Missing or corrupt tapes, missing completion, wrong skills, and broken content assertions fail closed.

> [!IMPORTANT]
> The checked-in SSE tapes are handwritten protocol examples. The report records their provenance and must not be read as a model-quality result.

## Open the local sandbox

Run `npm start` in a separate terminal. Open [Sandbox](http://127.0.0.1:4317/sandbox?lang=en) and sign in with the prefilled demo administrator. Choose **Run sample**, read the outline and select **Confirm and continue**. Choose **Verify & preview** on the final file and find the limit of 500. Use **Adopt artifact** to record the exact verified file. Choose **View trace** to inspect the step. The replay catalogue accepts known requests. A changed request without a matching tape returns a replay error.

## Next steps

- Follow the [feedback-loop tutorial](03-first-flywheel-loop.md) to turn a reported failure into a repeatable regression check.
- Read [CONTRIBUTING.md](../../CONTRIBUTING.md) for development and browser-test dependencies.
