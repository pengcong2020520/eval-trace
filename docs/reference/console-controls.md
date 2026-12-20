# Console controls and evidence boundaries

This reference documents how the Eval Trace web console renders sessions, streaming updates, file verification, review queues, metrics, and the execution waterfall, plus where UI evidence ends. Check it alongside the [workbench controller](../../app/web/app.js) and [diagnostic/evaluation views](../../app/web/console-views.js).

## Views

| View | Reader | Data source | Write controls |
| --- | --- | --- | --- |
| Workbench | Authenticated owner | Workbench, sessions, state, files | Message, review, feedback, adoption |
| Diagnostics | Owner; admin queue | Traces and redacted queue context | Admin annotation and export |
| Evaluation | Administrator | Eval, Pareto, flywheel and outbox | Run eligible evaluation gates; refresh evidence |

The feedback shortcut opens the Diagnostics review section and never adds a fourth execution plane.

## State and reconnection

Login, streaming, and recovery follow server state so interrupted work stays clearly marked as incomplete.

- Login accepts a username and shows local demonstration suggestions when `GET /health` reports `authMode: demo`, including loopback native runs. Preprovisioned deployments default to `admin` without a demo password. Credentials entered for any username go to the server login endpoint, and password fields clear after successful login and logout.
- The browser opens an authenticated fetch-based SSE stream. Numbered state and snapshot events update the selected session, while `{ownerId,threadId,taskId,turnId,text}` deltas apply only to the current authenticated owner's running task and turn.
- Duplicate event IDs are discarded. Reconnection sends `Last-Event-ID`, a 30-second heartbeat watchdog reconnects stalled streams, and state polling remains a recovery path.
- Server `partialReply` and `partialTurnId` values restore saved text after a refresh via `textContent`. Cancelled, failed, and interrupted work displays an explicit incomplete-output label, and saved fragments do not become successful artifacts.
- Session search queries the server endpoint and discards older responses without silently replacing the selected session. Durable partial-state warnings remain visible for the selected session.
- Failed, needs-review, and unconfirmed tasks expose recovery controls. Unconfirmed work is not automatically dispatched after a restart. The server authorizes every task action, so local role flags grant no access.

## File and delivery integrity

Uploads, retries, previews, and adoptions verify byte hashes against the backend so content stays intact from upload to adoption.

- Uploads transmit original bytes and compare the server's SHA-256 receipt. Text uploads cap at 256 KiB, each task accepts at most four references, and the backend checks upload type and immutable storage.
- Retrying an unchanged message preserves its ID and request fingerprint. The browser persists only the pending ID and fingerprint, leaving prompt and attachment contents out of browser retry storage.
- Signed previews require a same-origin `/preview/` capability and the currently read file hash inside an iframe with an empty sandbox policy.
- Adoption sends the owned task, path, and current hash, then verifies the receipt hash.

## Annotation

Start with the [standalone blind review page](../guides/prepare-human-review.md) to submit a decision and automatically create a regression for a confirmed failure. The following controls apply to the advanced form in **Feedback & regression**.

- Blind mode removes taxonomy fields from displayed queue context and omits a primary failure from submission. No binary verdict is preselected, and Convergent Fail requires one radio selection among F1–F5.
- Regression uses L1 guards. Calibration uses L2 with rubric `{id,version,instruction}` plus a reviewer verdict, note, and corrected output. A rubric version is distinct from a provider model revision.
- Exports use an authenticated fetch and a local Blob download. Model keys are never requested or stored by these controls.

## Metric formatting

Displayed metrics reflect recorded server evidence and fall back to unavailable states when data is missing or incomplete.

- Missing or nonfinite numbers display as unavailable. Cash and list costs carry their reported currency, provider allowance is not reinterpreted as dollars, and subscription allocation can stay unknown.
- Reported sample counts come from the server. A failed evaluation refresh leaves Pareto evidence unavailable and disables gate controls.
- Trace timing comes from stored execution records, reasoning mode remains raw, summary, or unavailable, and attributes display as text. The viewer does not generate substitute model explanations or traces.

### Execution waterfall

- Hierarchy uses `spanId` and `parentSpanId`, and geometry uses numeric `startMs`/`endMs`.
- Roots and siblings sort by start time, with retained snapshot order resolving ties. All valid intervals share one scale beginning at the earliest retained start.
- Rows keep textual duration, offset, and parent labels at desktop and mobile widths. Selecting a row opens and focuses its existing payload details.
- Missing, negative, nonfinite, or reversed timestamps have no bar and no inferred duration. Zero-duration intervals use a thin marker.
- Unknown or ambiguous parent IDs remain roots with a warning, and cyclic references break with a warning. A child extending outside its recorded parent's interval preserves its actual timing and is labeled.
- Snapshot truncation remains visible above the waterfall.

## Verification scope

Automated UI checks confirm rendering and contract behavior against the integrated backend. They do not measure model quality.

| Check | Coverage |
| --- | --- |
| [Browser cases](../../tests/console.browser.spec.mjs) | Actual trace APIs, signed preview and adoption, convergent annotation, executable export, L1 runs, unavailable Pareto evidence, session search, and waiting feedback. The desktop and mobile main journey remains a separate regression. |
| Waterfall browser case | Explicitly labeled trace protocol fixture checking ordering, geometry, keyboard payload selection, unavailable values, safe text, and mobile bounds. |
| [Timeline unit cases](../../tests/trace-timeline.test.mjs) | Cyclic and ambiguous parents, zero durations, and children outside their parent interval. |

> [!NOTE]
> These checks require the integrated backend. A front-end build or an unavailable-state screenshot cannot establish endpoint or live model acceptance.
