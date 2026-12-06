# Local UI and HTTP contracts

All data routes require a Bearer token. The server derives the owner from that token. Unknown or foreign sessions return 404; administrator-only routes return 403 to ordinary users.

| Route | Contract |
| --- | --- |
| `POST /auth/login` | Demo username/password → token and viewer |
| `GET /auth/me` | Authenticated viewer |
| `POST /auth/logout` | Revoke the current token |
| `POST /sessions` | Create an owner session |
| `GET /sessions` | List the owner's sessions |
| `POST /messages` | Idempotent task submission |
| `GET /state?threadId=` | Execution attempts and task states |
| `GET /events?threadId=` | Numbered SSE state updates |
| `POST /tasks/revise` | Waiting task, 1–2000 character note |
| `POST /tasks/confirm` | Continue a waiting workflow |
| `POST /tasks/cancel` | Stop further workflow dispatch |
| `PUT /workspace/files?path=` | Create an immutable upload |
| `GET /workspace` | Authorized file entries and SHA-256 |
| `GET /workspace/read?path=` | Authorized text and SHA-256 |
| `POST /tasks/feedback` | Update rating, deduplicate failure cluster and merge triage reasons |
| `POST /tasks/adopt` | Record artifact adoption and bounded edit distance; enqueue `high_edit_distance` when above threshold |
| `GET /admin/queue` | Reviewer queue with deduplicated triage reasons |
| `POST /admin/annotations` | Save note, optional slice metadata (`tier`, `tags`, `caseType`) and executable assertion |
| `GET /admin/dataset` | Reviewed regression and calibration cases |
| `POST /admin/dataset/export` | Export `all` (default), `regression`, `calibration` or leakage-free `dspy` splits with manifest |

The workflow has two steps. Outline generation ends in waiting. A revision repeats the outline, at most ten times. Confirmation starts final generation. A completed task must have a real create-only artifact. Triage automatically deduplicates on `(owner, thread, task, step)` and merges `explicit_negative_feedback`, `high_revision_count`, `task_failed`, `high_edit_distance` and opt-in `stratified_positive_sample` reasons into `reasons`.

The replay catalogue is exposed by `GET /demo-scenario`. It contains the supplied request and revision. Unsupported semantic requests fail; they are never presented as a model answer.
