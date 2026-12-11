# Real video run protocol

`real-video-run/v1` lets a video producer deliver run metadata and finished media to Eval Trace without a source-code dependency. The [JSON Schema](real-video-run-v1.schema.json) is the exchange contract; `app/server/real-video-runs.mjs` validates it and enforces the additional byte and reference checks below. This is the E1 import and media layer. The comparison player and per-video scoring are separate UI work.

## Manifest

The top level has `schemaVersion`, `runId`, `caseId`, `provenance`, `agent`, `pack`, `models`, `sources`, and `variants`. `runId` is unique in the application. `caseId` plus sorted source SHAs produces the comparison dataset SHA, so runs with different source material show a compatibility warning. `provenance` is explicitly `live-run` or `protocol-fixture`; it is a producer declaration, not proof that a live model or human review occurred.

| Field | Contract |
| --- | --- |
| `agent`, `pack` | Each has a bounded `id` and `version`; no credentials or host paths. |
| `models[]` | Non-secret `{role,id,revision?}` identifiers. One entry per role; no gateway URL or key. |
| `sources[]` | SHA-256 only, with optional `rightsDecision` and `privacyDecision`. No original filename, path, frame, transcript, or account text. |
| `variants[]` | Stable `variantId`, `edlSummary:{durationSec,clipCount,summary}`, `artifacts`, `qc[]`, `cost`, optional `feishuMessageIds[]`. |
| `artifacts.mp4`, `artifacts.cover` | Logical `artifacts/<name>.<extension>` id, lowercase SHA-256, byte count, MIME, width and height; MP4 also has `durationSec`. IDs never resolve against a host directory. |
| `qc[]` | `{id,rawValue,unit?,verdict}` with a raw scalar value and `PASS` or `BLOCK`. `PASS` requires a non-null raw measurement. A run's comparison pass flag means all supplied technical QC results passed; it is not a creative-quality judgment. |
| `cost` | `{amount,currency,cost_source,inputTokens?,outputTokens?}` per variant. `cost_source` is `vendor_receipt`, `configured_rate`, `unpriced_tokens`, or `unknown`. The last two require null amount and currency; unknown cost never becomes zero. |

Artifact MIME is limited to `video/mp4`, `image/jpeg`, and `image/png`, with matching extensions and byte signatures. Each MP4 is at most 64 MiB and each cover at most 8 MiB. The import requires a finished MP4 and cover for every variant, including variants whose QC contains `BLOCK`; a failed render without these files needs a later manifest version. Narrative text rejects path-shaped absolute host references (`/...` or `~/...` with multiple segments or a filename), traversal, URLs, control characters, and obvious credentials, while allowing ordinary slash-separated prose and relative artifact names. Import also rejects text that the application's redactor would change, including email addresses and known secrets. The producer must remove private content from media before upload; this importer verifies file identity and access, not visual privacy.

## Import and retrieve

1. Sign in as an administrator with `POST /auth/login`. Existing comparison and media routes use its Bearer token.
2. Upload each finished artifact with `PUT /admin/evals/video-media/staging/<sha256>`, sending the raw bytes and matching `Content-Type`. The server streams bytes to a temporary file while checking SHA, size, and byte signature; a SHA mismatch returns `409`. At most two uploads run at once. It stages files under its own data directory; the request contains no source path.
3. Send the manifest JSON directly to `POST /admin/evals/runs/import` (or its video-specific alias, `POST /admin/evals/video-runs/import`). The server validates every reference, copies verified staged bytes into content-addressed objects in its data directory, and commits one `eval_run_records` row plus media bindings. Staged files referenced by the attempt are removed after success or failure; unbound objects are collected after the database commit or rollback and on server startup. Abandoned staging files expire after 24 hours on startup or the next upload or import. Already committed objects with the same SHA can be reused. Duplicate `runId` returns `409`.
4. Read `GET /admin/evals/runs` and `GET /admin/evals/compare/case?baselineRunId=...&candidateRunId=...&caseId=...`. Each case detail has `before.video` or `after.video` with the validated manifest and per-variant references. `GET /admin/evals/video-media/<sha256>` returns committed bytes; `HEAD` and single `Range: bytes=start-end`, open-ended, or suffix ranges are supported. Invalid ranges return `416`.

The staging, import, and media routes are administrator-only. Media requests require the Bearer token on each request and return `Cache-Control: no-store`. GET and HEAD verify the whole object SHA using bounded memory; GET then streams only the requested range, while HEAD sends no body. A staged but unimported file has no read route. The route accepts only a committed SHA, never a path or URL. Clients displaying media should fetch with their authenticated request path; a bare public media URL will return `401`.

The stored comparison run uses `provider:external` and `provenance:external-agent` for declared live runs, or `provider:replay` and `provenance:replay-fixture` for protocol fixtures. The exact video declaration remains in `case.video.provenance` and `summary.videoEvidence`. The current comparison metrics remain unchanged; no video score or production improvement claim is derived from import.
