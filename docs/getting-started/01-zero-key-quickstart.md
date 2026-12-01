# Run the zero-key contract gate

> **Audience**: Developers opening the checkout for the first time  
> **Time**: About one minute  
> **Prerequisites**: Node.js 24 or later; no Docker or model API key  
> **Result**: A real local HTTP workflow and an offline regression report

Run these commands from the repository root:

```bash
node --test tests/replay.test.mjs tests/runtime.test.mjs
node app/scripts/offline-eval.mjs
node scripts/smoke.mjs
```

The smoke test starts an ephemeral application, authenticates a demo user, submits the supplied batch-export request, waits for review, confirms it, and reads the generated artifact. It removes its temporary workspace afterward.

The offline gate consumes the checked-in SSE tapes through the replay HTTP server. These tapes are handwritten protocol examples. The output report records their provenance; it must not be read as a model-quality result.

Successful smoke output ends with:

```text
SMOKE PASS: health -> login -> waiting -> confirm -> artifact
```

The offline report is written under `artifacts/`. It identifies `source: handwritten-protocol-fixture`, `sampleCount: 3`, `passed: 3`, and `modelApiCalls: 0`. Missing or corrupt tapes, missing completion, wrong skills and broken content assertions fail closed.

To use the browser, run `npm start` in a separate terminal and open [localhost:4317](http://127.0.0.1:4317). Select the local demo account and use the prefilled scenario. The catalogue intentionally contains a small known request; changing it to an unsupported request returns a replay error.

Next, follow the [feedback-loop tutorial](03-first-flywheel-loop.md). Development and browser-test dependencies are described in [CONTRIBUTING.md](../../CONTRIBUTING.md).
