# Console controls and evidence boundaries

Implementation: [workbench controller](../../app/web/app.js) and [diagnostic/release views](../../app/web/console-views.js).

## Views

| View | Reader | Data source | Write controls |
| --- | --- | --- | --- |
| Workbench | Authenticated owner | Workbench, sessions, state, files | Message, review, feedback, adoption |
| Diagnostics | Owner; admin queue | Traces and redacted queue context | Admin annotation and export |
| Evaluation & rollout | Administrator | Eval, rollout, A/B, flywheel, audit | Run, eligible advance, halt, promote |

The feedback shortcut opens the Diagnostics review section. It is not a fourth execution plane.

## State and reconnection

Login uses a username input with replay-only demonstration suggestions. `GET /health` supplies the execution and authentication mode before login defaults are applied. Native/preprovisioned accounts default to `admin` without a demo password; credentials entered for an arbitrary provisioned username go to the existing server login endpoint. Password fields are cleared after successful login and native logout.

The browser opens authenticated fetch-based SSE. Numbered state/snapshot events update the selected session; `{ownerId,threadId,taskId,turnId,text}` deltas are applied only to the current authenticated owner's running task and turn. Duplicate event IDs are discarded. Reconnection sends `Last-Event-ID`; a 30-second heartbeat watchdog reconnects a stalled stream, and state polling remains a recovery path.

The server's `partialReply` and `partialTurnId` restore saved text after a refresh. Partial text is rendered through `textContent`. Cancelled, failed or interrupted work shows an explicit incomplete-output label; saved fragments do not become successful artifacts.

Session search uses the server's query endpoint and discards older responses. Searching does not silently replace a selected session. Replica-tail warnings remain visible for the selected session.

Failed, needs-review and unconfirmed tasks expose recovery controls. Unconfirmed work is not automatically dispatched after a restart. The server authorizes all task actions; a local role flag does not grant access.

## File and delivery integrity

Uploads send original bytes and compare the server's SHA-256 receipt. Text is limited to 256 KiB; an advertised supported image is limited to 5 MiB; a task has at most four references. The backend checks MIME, magic, dimensions and immutable storage.

An unchanged message retry preserves its ID and request fingerprint. The browser persists only the pending ID/fingerprint, not a second copy of prompt or attachment contents.

Signed previews require a same-origin `/preview/` capability and the currently read file hash. The iframe has an empty sandbox policy. Adoption sends the owned task, path and current hash, then verifies the receipt hash.

## Annotation

Blind mode removes taxonomy fields from displayed queue context and omits a primary failure from submission. No binary verdict is preselected. Convergent Fail requires one radio selection among F1–F5.

Regression uses L1 guards. Calibration uses L2 with rubric `{id,version,instruction}` plus a reviewer verdict, note and corrected output. A rubric version is not a provider model revision.

Exports use an authenticated fetch and a local Blob download. Model keys are never requested or stored by these controls.

## Metric formatting

Missing or nonfinite numbers display as unavailable. Cash and list costs carry their reported currency. Provider allowance is not reinterpreted as dollars; subscription allocation can stay unknown.

Reported samples and user counts are not interchangeable. The release button uses the backend's `canPromote` value and never sends a client statistical report. A failed evidence refresh disables promotion.

Trace timing comes from stored execution records. Reasoning mode remains raw, summary or unavailable; attributes are displayed as text. The viewer does not generate substitute model explanations or traces.

The execution waterfall uses `spanId` and `parentSpanId` for hierarchy and numeric `startMs`/`endMs` for geometry. Roots and siblings are sorted by start time, with retained snapshot order resolving ties. All valid intervals share a scale beginning at the earliest retained start. Rows keep textual duration, offset and parent labels at desktop and mobile widths. Selecting a row opens and focuses its existing payload details.

Missing, negative, nonfinite or reversed timestamps have no bar and no inferred duration. Zero-duration intervals use a thin marker. Unknown or ambiguous parent IDs remain roots with a warning; cyclic references are broken with a warning. A child extending outside its recorded parent's interval preserves its actual timing and is labeled. Snapshot truncation remains visible above the waterfall.

## Verification scope

[Browser cases](../../tests/console.browser.spec.mjs) cover actual trace APIs, signed preview/adoption, convergent annotation, executable export, L1 runs, insufficient-evidence release locks, session search and waiting feedback. The existing desktop/mobile main journey remains a separate regression.

The waterfall browser case supplies an explicitly labeled trace protocol fixture to check ordering, geometry, keyboard payload selection, unavailable values, safe text and mobile bounds. [Timeline unit cases](../../tests/trace-timeline.test.mjs) also cover cyclic and ambiguous parents, zero durations and children outside their parent interval. These visualization checks do not measure model quality.

These checks require the integrated backend. A front-end build or an unavailable-state screenshot does not establish endpoint or live model acceptance.
