# Follow one question from a trace to a release

> **Audience** Developers, reviewers and release operators<br>
> **Time** About 10 minutes for the local walkthrough<br>
> **Prerequisites** [A running server](../getting-started/01-zero-key-quickstart.md) and a demo administrator for all six views<br>
> **Result** An inspected reply, a runnable test case and a way to check release readiness

## Start with a question

Open [Sandbox](http://127.0.0.1:4317/sandbox?lang=en) and choose **Run sample**. The user asks for an import specification. Check the outline, choose **Confirm and continue** and open **Verify & preview** on the final file. It should specify a 500-file limit and SHA-256 deduplication. Choose **Adopt artifact** to record the exact bytes you approved.

An existing agent can send its own traces. Open **Traces → Connect app**, issue a key with `traces:write` and copy the Node.js, Python or curl example. Run it on a trusted server. The examples send a sample request to the [OTLP endpoint](../reference/ui-and-api-contracts.md#trace-ingestion-and-lookup).

## Check the answer before the implementation

Choose **View trace** on a sandbox step or search **Traces** for the user's words. Select a row. **Chat & quality** puts the request and response together. Read the three cards independently.

| Layer | What to look for |
| --- | --- |
| L1 · Rules | Which specific requirement passed or failed? A file can exist and still give the wrong limit. |
| L2 · Model judge | Which answer did the judge score? A diagnostic result needs [calibration](calibrate-binary-judge.md) before release use. |
| L3 · Stability | How many independent trials exist? One good answer says little about the next attempt. |

If the answer mentions the old limit, open **Spans**. Select the retrieval row and inspect the query, document identifiers, excerpts and available selection counts. If the returned document says 500, inspect the next generation's input. That distinguishes a stale source from lost context. A missing capture leaves the cause open. Use **Copy link** to share the selected node with a teammate who has access.

Choose **Compare** to inspect another version in the same session or enter a second trace ID. Check that the two inputs match before requesting a blind pair.

## Turn the issue into a check

Choose **Queue review** for the whole answer from **Chat & quality**. The same action under **Spans** targets that node. Assign the decision to someone who has yet to see diagnostic hints. [The feedback tutorial](../getting-started/03-first-flywheel-loop.md) includes an exact phrase and a correction you can test.

A confirmed failure produces a regression case. Choose **Results → Regression case** to check the draft. To save an observation before review, use **Add to dataset** on a trace. A draft can hold unverified examples.

## Compare two versions

1. In **Datasets**, use the draft or create a regression dataset. In replay mode, **New case → Use runnable replay example** fills in the request, attachment and two contrasting responses.
2. Give the case a key, verify the rule and save. Choose **Publish snapshot**. Start **Run experiment** on a frozen version.
3. In **Experiments**, inspect **Runs**. Choose **Set baseline** on a completed run and **Compare** on another run over the same inputs. Replaying a fixture twice tests repeatability of the workflow.
4. Filter for regressions and open a case. Check the assertion, the changed response lines and the linked trial. Inspect the confidence interval and sample size before drawing a conclusion.

Open **Gates & Pareto** for rule tests, security, evaluator checks, judging and stability. A disabled action lists the missing evidence. The [evaluation API](../reference/evaluation-api.md) also supports external reports.

## Rehearse a rollback

Open **Rollout**. While traffic is off, check both versions, guardrails and A/B assumptions. A rehearsal needs a catalogue with two eligible versions. Only use **Start shadow drill** for practice. A live control changes traffic.

Follow the track from shadow through 5%, 20%, 50/50 and full exposure. At each step inspect the five-minute safety window and the number of users in each arm. Select an affected trace to return to the waterfall. A simulation cannot authorize promotion.

Choose **Emergency rollback**, record a reason and confirm. Claim the resulting incident. A drill has its own recovery receipt. A live incident requires fresh stable-version evidence before the next release. See the [control reference](../reference/console-controls.md) for what each view verifies.
