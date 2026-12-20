# Real video run protocol

Use `real-video-run/v1` to deliver run metadata and finished media to Eval Trace without a source-code dependency. The [JSON Schema](real-video-run-v1.schema.json) defines the exchange contract, while `app/server/real-video-runs.mjs` validates the schema and enforces the byte and reference checks below. Once imported, each MP4 plays and accepts scores inside the Evaluation comparison drawer.

## Validate the manifest

The top-level manifest contains `schemaVersion`, `runId`, `caseId`, `provenance`, `agent`, `pack`, `models`, `sources`, and `variants`. `runId` is unique in the application. `caseId` plus sorted source SHAs produces the comparison dataset SHA, so runs built from different source material show a compatibility warning.

Set `provenance` explicitly to `live-run` or `protocol-fixture`. That field is a producer declaration and does not prove that a live model or human review occurred.

| Field | Contract |
| --- | --- |
| `agent`, `pack` | Each has a bounded `id` and `version`; no credentials or host paths. |
| `models[]` | Non-secret `{role,id,revision?}` identifiers. One entry per role; no gateway URL or key. |
| `sources[]` | SHA-256 only, with optional `rightsDecision` and `privacyDecision`. No original filename, path, frame, transcript, or account text. |
| `variants[]` | Stable `variantId`, `edlSummary:{durationSec,clipCount,summary}`, `artifacts`, `qc[]`, `cost`, optional `feishuMessageIds[]`. |
| `artifacts.mp4`, `artifacts.cover` | Logical `artifacts/<name>.<extension>` id, lowercase SHA-256, byte count, MIME, width and height; MP4 also has `durationSec`. IDs never resolve against a host directory. |
| `qc[]` | `{id,rawValue,unit?,verdict}` with a raw scalar value and `PASS` or `BLOCK`. `PASS` requires a non-null raw measurement. A run's comparison pass flag means all supplied technical QC results passed; it is not a creative-quality judgment. |
| `cost` | `{amount,currency,cost_source,inputTokens?,outputTokens?}` per variant. `cost_source` is `vendor_receipt`, `configured_rate`, `unpriced_tokens`, or `unknown`. The last two require null amount and currency; unknown cost never becomes zero. |

| Check | Requirement |
| --- | --- |
| Artifact MIME types | `video/mp4`, `image/jpeg`, and `image/png` only, with matching extensions and byte signatures |
| MP4 size limit | At most 64 MiB per file |
| Cover size limit | At most 8 MiB per file |
| Required files per variant | One finished MP4 and one cover for every variant, including variants whose QC contains `BLOCK` |

A failed render without finished MP4 and cover files requires a later manifest version.

Narrative text rejects path-shaped absolute host references (`/...` or `~/...` with multiple segments or a filename), traversal, URLs, control characters, and obvious credentials. Ordinary slash-separated prose and relative artifact names are allowed. Import also rejects text that the application's redactor would change, including email addresses and known secrets.

> [!IMPORTANT]
> Remove private content from media before upload. This importer verifies file identity and access without inspecting visual privacy.

## Upload, import, and fetch media

1. Sign in as an administrator with `POST /auth/login`. Existing comparison and media routes use its Bearer token.
2. Upload each finished artifact with `PUT /admin/evals/video-media/staging/<sha256>`, sending raw bytes and a matching `Content-Type`. The server streams bytes to a temporary file while checking SHA, size, and byte signature. A SHA mismatch returns `409`. At most two uploads run at once. Files are staged under the server's own data directory, and the request contains no source path.
3. Send the manifest JSON directly to `POST /admin/evals/runs/import` (or its video-specific alias `POST /admin/evals/video-runs/import`). The server validates every reference, copies verified staged bytes into content-addressed objects in its data directory, and commits one `eval_run_records` row plus media bindings. Staged files referenced by the attempt are removed after success or failure. Unbound objects are collected after the database commit or rollback and on server startup. Abandoned staging files expire after 24 hours on startup or on the next upload or import. Committed objects with the same SHA can be reused. A duplicate `runId` returns `409`.
4. Read `GET /admin/evals/runs` and `GET /admin/evals/compare/case?baselineRunId=...&candidateRunId=...&caseId=...`. Each case detail includes `before.video` or `after.video` with the validated manifest and per-variant references. `GET /admin/evals/video-media/<sha256>` returns committed bytes. `HEAD` and single `Range: bytes=start-end`, open-ended, or suffix ranges are supported. Invalid ranges return `416`.

Staging, import, and media routes are administrator-only. Media requests require the Bearer token on each request and return `Cache-Control: no-store`. `GET` and `HEAD` verify the whole object SHA using bounded memory. `GET` then streams only the requested range, and `HEAD` sends no body. A staged file has no read route before import. The media route accepts only a committed SHA, never a path or URL. Clients displaying media should fetch through their authenticated request path. A bare public media URL returns `401`.

| Declared `provenance` | Stored `provider` | Stored `provenance` |
| --- | --- | --- |
| `live-run` | `provider:external` | `provenance:external-agent` |
| `protocol-fixture` | `provider:replay` | `provenance:replay-fixture` |

The exact video declaration stays in `case.video.provenance` and `summary.videoEvidence`. Existing comparison metrics remain unchanged, and import derives no video score or production improvement claim.

## Compare, play, and score runs

Open Evaluation, select two runs, and open their case. The drawer aligns variants by `variantId` and shows a player and cover for each available MP4, duration, EDL summary, raw QC measurements and verdicts, and cost with `cost_source`.

The per-run summary reports the mean and lowest **scored** rating, the count of QC `BLOCK` results, and scored/total variants. A partial set of ratings is labeled incomplete, and the app does not infer that either run improved from those ratings. Text-only cases keep their existing artifact and qualitative review controls.

### Stream video with short-lived grants

Browsers cannot attach a Bearer header to native video Range requests. An administrator requests `POST /admin/evals/video-media/grants` with `{ "sha256": "<committed artifact SHA>" }` and the normal Bearer token. The response returns a same-origin `url` and `expiresAt` backed by an opaque grant kept only in server memory for five minutes.

- The grant is a bearer capability for one SHA. A copied URL can be replayed by a non-browser client while the issuing admin session remains valid and the grant has not expired.
- `GET` and `HEAD` on that URL run the same whole-object SHA verification and bounded-memory Range streamer as the Bearer media route. An explicit cross-site browser request is rejected.
- Grants cannot import, list, or score anything.
- Responses use `no-store`. The page sends no referrer, and application logs and SQLite never store grant values.
- Revoking the Bearer session also revokes its grants. Grant digests are indexed with a per-process keyed hash.
- The UI never displays or persists grant URLs.

### Score in labelled view

An administrator can enter a 1–5 rating and a comment of at most 2,000 characters for each MP4. In the labelled view, `POST /admin/evals/compare/video-score` takes `{runId,caseId,variantId,artifactSha256,score,comment}` and records `blind=false`. The server derives the reviewer from the authenticated session, checks that the SHA matches the current MP4 for that run, case, and variant, and upserts only that reviewer's row.

Case detail returns only the signed-in reviewer's scores and timestamps. A new render SHA inherits no score. Comments appear as plain text in the UI and never enter the existing qualitative comparison review.

### Run blind A/B review

Enable the blind review toggle **before opening a video case**.

1. Call `POST /admin/evals/compare/blind/start` with the two run IDs and case ID. The server chooses the A/B order and stores it for the authenticated reviewer session. One session can hold only one active blind assignment.
2. Call `GET /admin/evals/compare/blind/<reviewId>` to receive opaque A/B sides, matching variant IDs, media grant URLs, duration, clip count, and neutral numeric or Boolean QC raw values.
3. Call `POST /admin/evals/compare/blind/score` with `{reviewId,side,variantId,score,comment}`. The server maps A/B to the current MP4 SHA and records `blind=true`. The client cannot set that flag.
4. Call `POST /admin/evals/compare/blind/reveal` after this reviewer saves a blind score for every shown MP4 to retrieve the A/B mapping. The labelled comparison, full QC/cost summary, and separate qualitative review return after reveal.

During an unrevealed blind review, the endpoint omits run IDs, artifact SHAs, narrative EDL, QC verdicts, cost, outcome buckets, and the A/B mapping. Free text QC values and unrecognized units are withheld because they could identify a run. That session cannot read the labelled run list, comparison, or case detail until reveal. The page clears its labelled comparison state and DOM and can resume with the opaque review ID after reload.

Blind mode stops the application from revealing its assignment before scoring. It cannot stop an administrator from using a separate session or prior knowledge to recognize media.
