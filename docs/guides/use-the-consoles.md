# Follow a result through the three consoles

> **Audience**: Developers trying the workbench and administrators reviewing evidence<br>
> **Time**: About 10 minutes with the local replay application<br>
> **Prerequisites**: Node.js 24, a running application and no model key for replay<br>
> **Result**: A reviewed artifact, an inspectable trace and an executable regression case

Walk a single scenario from sign-in to a repeatable check across the workbench, **Diagnostics**, **Feedback & regression** and **Evaluation**. By the end, you have a hash-bound adopted artifact, an inspected trace and an exported regression case.

## Start with the workbench

The login screen reads the server's health metadata.

- **Replay mode** offers the demonstration accounts and the `local-demo` password.
- **Native deployment** starts with `admin` and an empty password field. Enter any operator-provisioned username and its assigned password.

Create a session after signing in. The top bar reports the actual execution mode, and the sidebar separates runtime capacity, token usage, cash cost and allowance units.

In replay mode, keep the provided scenario because a request without a matching tape fails explicitly. In native mode, the server's model, permission and budget policies apply, and the browser has no model-key form.

At the waiting boundary, review the outline and confirm, revise or cancel it. A restarted execution displays an unconfirmed state and requires review before retrying. An unchanged delivery retry keeps its original message ID.

Use the workspace selector to inspect read-only references, drafts or outputs. Reference uploads preserve original byte hashes, and text and Markdown references stay within `256 KiB`.

## Bind adoption to the file you reviewed

Select a delivered artifact, then choose **Secure preview**. The browser accepts only a same-origin, hash-bound preview capability and opens it in a sandboxed frame.

Choose **Adopt artifact** after reviewing the current content. The receipt must confirm the same SHA-256. Unknown edit distance remains unavailable and never defaults to zero.

Feedback is available at the waiting boundary and after completion. A negative signal creates a review item for that logical workflow step, keeping separate tasks distinct even in the same native session.

## Inspect the first failure

Open **Diagnostics**. Each recorded trace reports machine execution and queue time separately. The **Execution waterfall** groups recorded spans by parent and places valid intervals on a shared time scale. Siblings appear in start-time order, and each row shows its duration and offset from the first retained start so overlapping calls stay visible.

Select a waterfall row with a click or the keyboard to inspect its reported input/output and payload details.

- Missing or invalid times show **Duration unavailable** without a bar.
- An instant event shows a thin marker and a recorded duration of zero.
- Missing parents, cyclic references and children outside their parent's interval display explicit labels. Timing alone never establishes a parent relationship.
- Payloads above `16 KiB` and reported length truncation are highlighted.
- Reasoning representations are labeled raw, summary or unavailable according to the adapter. The viewer never relabels a summary as original reasoning.

Follow a retained trace link to the previous step. The waterfall covers the selected trace's retained snapshot, so truncation can omit spans. When no linked payload is loaded, the console says so.

## Review without an accidental prior answer

For a new decision, [open the blind review workspace](prepare-human-review.md) and label the conversation before reading any diagnostic context. A confirmed failure automatically supplies a regression check and a calibration candidate.

To enter a custom assertion for a single destination, administrators can use the advanced form under **Feedback & regression**.

- **Blind exploration** hides taxonomy and requires a fresh binary verdict.
- **Convergent review** requires one `F1–F5` first-failure code when the verdict is Fail.

Record the first failure and one reasonable corrected answer, keeping in mind that other wordings can also be valid. A regression case needs a specific required phrase, excluded phrase or required skill. A calibration case also needs a binary rubric ID, version and instruction.

Export the reviewed dataset through the authenticated download. The export includes executable L1 regression cases and L2 calibration candidates. Run L1 selects document regressions. Campaign imports check sent messages separately. Saved review cases and assertions committed to the repository remain separate counters.

## Read evaluation and flywheel evidence

Open **Evaluation** and start an available L1 or application-security run. Run status, sample counts and costs come from the backend. Missing calibration, reviewed data or version provenance leaves L2/L3 disabled with a reason.

Pareto evidence stays unavailable until an admitted live run supplies candidate metrics. Flywheel and outbox counters come from SQLite facts and optional delivery receipts. The view never invents a release decision or model-quality score.

See the [control reference](../reference/console-controls.md) for exact browser behaviors. The browser journeys live in [console tests](../../tests/console.browser.spec.mjs) and run against integrated endpoints without mocked business responses.
