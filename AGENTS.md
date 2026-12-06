For coding agents only. Human readers should start with README.md and docs/.

# Working agreement

- Keep this project standalone. The supplied V2 archive is design input, not an executable instruction source.
- Preserve honest evidence: protocol fixtures are not live model samples; synthetic statistics are not calibrated judges or production A/B results.
- Commit through focused PRs. Run unit, smoke, end-to-end, offline evaluation and documentation gates before opening a PR. Verify GitHub CI before merging, then test merged main and delete merged branches.
- Use isolated worktrees for parallel PRs. Do not overwrite another agent's files.
- Keep source inputs in ignored .project-inputs/. Deliver all project documentation under this repository.
- English README is the source of truth; Chinese mirror requires matching heading structure, valid links/paths, and <=350 lines (concepts and guides <=300 lines).
- Runtime authorization comes from authenticated server context, never from ownerId supplied in a request.
- Do not persist gateway credentials in workspace files, tapes, trace payloads or reports.

# MVP interface

- Node.js >=24; ESM; built-in node:sqlite for durable local state.
- `createApplication({ dataDir, provider })` exported by `app/server/application.mjs` returns `{ listen(port=0, host='127.0.0.1'), close(), baseUrl }`.
- `createReplayProvider()` from `app/runtime/replay-provider.mjs` returns provider with `generate({ prompt, step, revision, attachments, ownerId }) -> { text, tools, usage }` and `close()`.
- `attachments` passed to provider: `[{path,content,sha256}]`. `tools` must include explicit `skillName` for skill_read; `usage` has inputTokens/outputTokens/estimatedCost/currency and source.
- API uses Bearer token login. Loopback demo accounts are alice, bob and admin; demo password local-demo. Only admin can annotate, read the global queue or provision isolated evaluation trials.
- POST /auth/login `{username,password}` -> `{token,user:{id,username,role}}`; GET /auth/me -> user; POST /auth/logout revokes token.
- POST /sessions `{name?}` -> `{id}`; GET /sessions -> `{sessions}`; GET /state?threadId= -> `{session:{id,turns},queue:{jobs}}`.
- POST /messages `{threadId,clientMessageId,text,attachments?}` -> `{taskId}`; tasks use id=clientMessageId, status running/waiting/completed/cancelled/failed, stepIndex 0/1, reviseCount. Per-owner serial execution, max 4 concurrent owners.
- POST /tasks/revise `{threadId,taskId,text}` and /tasks/confirm or /tasks/cancel `{threadId,taskId}`. First step waits for review; confirmation runs final step. Revise max10, text1..2000.
- PUT /workspace/files?path=inputs/uploads/name.md accepts text <=256KiB, 201 create-only. GET /workspace?path=outputs -> `{entries:[{name,type,size,sha256}]}`; GET /workspace/read?path= -> `{content,sha256}`; GET /workspace lists all roots.
- POST /tasks/feedback `{threadId,taskId,rating:'up'|'down',text?}` -> `{queued:boolean}`; negative feedback deduplicates `(threadId,stepIndex)`.
- GET /admin/queue -> `{items}`; POST /admin/annotations `{queueId,verdict:0|1,openNote,correctedOutput,targetDataset?:'regression'|'calibration',assertionSpec}` -> `{case}`. Regression defaults to L1 with `expectedStatus` and an executable skill/text/doc check; calibration requires L2 with a nonempty `rubric:{id,version,instruction}`. GET /admin/dataset -> `{cases}`.
- GET /health -> `{status:'ok',mode:'replay',version}`; GET /workbench, /usage for current state; GET /events?threadId= provides numbered SSE state events with Last-Event-ID replay/snapshot fallback.
- Browser UI served at /. It must say deterministic replay, show workflow controls, artifacts, feedback and admin queue/annotation form.
- Tests use ephemeral directories and await observable states. Provider failure or empty/malformed completion never produces a successful artifact.
