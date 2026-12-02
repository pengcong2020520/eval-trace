# Knowledgebase and proposal contracts

This reference is for developers integrating shared-resource approval. The knowledgebase is a durable local SQLite service. Its two initial documents are explicitly marked project fixtures; they are not imported production knowledge.

## Read and propose

Authenticated users can call `GET /knowledgebase?q=` and `GET /knowledgebase/:id`. Search returns source-labeled metadata and excerpts. A read returns content, SHA-256 and monotonic revision. Native `kb_search` and `kb_read` use the authenticated runtime owner.

Native `kb_submit_revision` creates a pending task. It cannot apply a revision. The stored proposal binds document ID, base hash, base revision, candidate content hash and proposal hash. `propose_task` similarly creates an undispatched follow-up write-spec task. At most three pending proposals exist in one session.

`POST /tasks/propose` accepts the existing session/source task with a workflow of `write-spec` or `kb-submit-revision`. Write-spec parameters contain `text`; shared revision parameters contain `id`, `expectedSha256`, optional `expectedRevision` and `content`. A reason is required. The resource permission is checked again at confirmation.

## Approve an exact revision

Only an administrator can apply a shared revision. Its owner can use the normal confirm control if that owner is an administrator. Other pending shared requests appear at `GET /admin/proposals`. `POST /admin/proposals/confirm` accepts `{ownerId,taskId,proposalHash}`. The server reads the durable proposal; request contents cannot replace its approved body or base.

The knowledgebase uses compare-and-swap on hash and revision, rejects unchanged content and preserves immutable history and audit rows. Revision checking detects a return to the same content after intervening edits. A replayed confirmation can recover the same already-approved candidate after an interrupted cross-store acknowledgement.

In PostgreSQL mode, the application holds the current control mapping lease while applying a shared local revision. A stale control epoch or unavailable data plane prevents approval. The local knowledgebase is not advertised as a distributed PostgreSQL document replica.

## Runtime boundaries

Native tools include skill reading, bound attachment reading, owner workspace listing, knowledgebase reads and pending proposals. Workflow artifact writes remain controlled by the host application. There is no direct native shared-document writer or automatic proposal approval. The dedicated shadow owner receives exactly skill_read and read_file.

Diagnostics retain observed tool feed bytes and redacted payloads. Owner files and shared documents have separate permissions. Unknown tools are denied by the runtime and parent handler.

## Rollout valuation

A fresh policy has no known business value. `POST /admin/rollout/value` requires an administrator, the current `expectedRevision`, a typed `currency` (CNY or USD), positive `unitValue` and a valuation `note`. It can run only while the experiment is off. The server audits this operator declaration; it does not invent a value per adoption.

A/B and guardrails keep costs in the policy currency. Unknown business value, mixed currencies and zero/unknown ROI denominators prevent promotion. Go's marginal cash bill does not include an unallocated subscription, so a zero bill cannot create a profitable release decision.
