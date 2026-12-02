# Follow a result through the three consoles

> **Audience**: Developers trying the workbench and administrators reviewing a release  
> **Time**: About 10 minutes with the local replay application  
> **Prerequisites**: Node.js 24; the application running; no model key for replay  
> **Result**: A reviewed artifact, an inspectable trace and an executable regression case

## Start with the workbench

The login screen reads the server's health metadata. Replay offers the demonstration accounts and `local-demo` password. A native deployment starts with `admin` and an empty password field; enter any username provisioned by your operator and its assigned password. Create a session after signing in. The top bar reports the actual execution mode; the sidebar separates runtime capacity, token usage, cash cost and allowance units.

In replay mode, keep the provided scenario. A request without a matching tape fails explicitly. In native mode, the server's model, permission and budget policies apply. The browser has no model-key form.

Review the outline at the waiting boundary. Confirm it, revise it or cancel it. A restarted execution displays an unconfirmed state and requires review before retrying. An unchanged delivery retry keeps its original message ID.

Use the workspace selector to inspect read-only references, drafts or outputs. Reference uploads preserve original byte hashes. Images are offered only when the server advertises the capability; each image stays within 5 MiB and text within 256 KiB.

## Bind adoption to the file you reviewed

Select a delivered artifact, then choose **Secure preview**. The browser accepts only a same-origin, hash-bound preview capability and opens it in a sandboxed frame.

Choose **Adopt artifact** after reviewing the current content. The receipt must confirm the same SHA-256. Unknown edit distance remains unavailable rather than becoming zero.

Feedback is available at the waiting boundary and after completion. A negative signal creates a review item for that logical workflow step; a separate task remains separate even in the same native session.

## Inspect the first failure

Open **Diagnostics**. Each recorded trace reports machine execution and queue time separately. The **Execution waterfall** groups recorded spans by their parent and places valid intervals on a shared time scale. Siblings appear in start-time order. Each row also reports its duration and offset from the first retained start, so overlapping calls remain visible.

Select a waterfall row with a click or the keyboard to open its reported input/output and payload details. Missing or invalid times show **Duration unavailable** without a bar. An instant event has a thin marker and a recorded duration of zero. Missing parents, cyclic references and children outside their parent's interval have explicit labels; timing alone never establishes a parent relationship.

Payloads above 16 KiB and reported length truncation are highlighted. A reasoning representation is labeled raw, summary or unavailable according to the adapter. The viewer does not relabel a summary as original reasoning.

Follow a retained trace link to the previous step. The waterfall covers the selected trace's retained snapshot; truncation can omit spans. If no linked payload is loaded, the console says so.

## Review without an accidental prior answer

Administrators can use **Feedback & regression** to reach the queue. Blind exploration hides taxonomy and requires a fresh binary verdict. Convergent review requires one F1–F5 first-failure code when the verdict is Fail.

Write the first failure and one reasonable corrected answer. The answer is not the only valid wording. A regression case needs a specific required phrase, excluded phrase or required skill. A calibration case additionally needs a binary rubric ID, version and instruction.

Export the executable dataset through the authenticated download. Saved review cases and assertions committed to the repository remain separate counters.

## Read evaluation and release evidence

Open **Evaluation & rollout**. Start an available L1 or application-security run. Run status, sample counts and costs come from the backend. Missing calibration, reviewed data or version provenance leaves L2/L3 disabled with a reason.

Pareto, A/B and flywheel panels keep unavailable values visible. They do not fill gaps with prototype percentages. Full promotion stays locked until the server supplies sufficient evidence, and promotion recomputes that evidence again.

An administrator can send an emergency halt with a reason. The console distinguishes memory blocking from durable persistence. Audit entries retain the server-resolved actor and action.

See the [control reference](../reference/console-controls.md) for the exact browser behaviors. The browser journeys are in [console tests](../../tests/console.browser.spec.mjs); they must run against integrated endpoints, not mocked business responses.
