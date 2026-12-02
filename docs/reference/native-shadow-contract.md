# Native shadow execution contract

This reference serves maintainers connecting rollout policy to the native provider. Shadow runs compare a candidate without creating a user artifact or changing the user's conversation.

`createNativeShadowExecutor({ provider, services, shadowOwnerId })` returns an executor with `run({ sourceOwnerId, taskId, inputSnapshot, canaryHash, step, signal })`. The snapshot is `{ text, files }`; each file is immutable UTF-8 `{ path, content, sha256 }` under `inputs/uploads/`. At most four files are admitted, with 256 KiB per file. Images are explicitly unsupported in this executor.

Bootstrap passes the same `shadowOwnerId` to `createNativeProvider`. That identity always receives only the core `skill_read` and `read_file` tools, even when primary users have registered application write tools. The trusted Tap allowlist also removes Codex's built-in `request_user_input` from model requests, so a shadow sample cannot wait for a person. Native shell and file writes retain the provider's read-only sandbox. A request field cannot turn a primary owner into the shadow owner.

The executor validates the trusted catalogue's candidate descriptor against the current shadow policy, hash and version. It reserves `services.capacity` with `shadow: true`; queued primary work or the reserved primary slot skips shadow without calling the model or creating ledger records. The application must reserve its primary owners and maintain `primaryQueueDepth` on that same capacity object.

Wire the executor directly as `services.shadow`. Wrapping it in the legacy `ShadowRunner` would reserve the same owner twice.

Every executed sample creates a separate native thread and service session/task under the shadow owner. Task, turn and usage facts carry `isShadow: true`, and the observation environment is `shadow`. Model usage is retained when a completed response fails the writing contract. Unknown pricing fails with an explicit reason and no fabricated zero-cost record. Interrupted native execution remains unconfirmed.

The result reports status, candidate identity, contract outcome and usage, with an empty artifact list. Output stays in the shadow trace; the executor never writes an application artifact or records adoption. Production runs require Linux UID isolation; local tests identify their unisolated protocol-fixture boundary.

Run the real pinned binary against a handwritten gateway fixture:

```bash
node --test tests/native-shadow.test.mjs
node scripts/runtime-docker.mjs
```

These tests prove the native tool inventory, snapshot binding, separate ledger and shared capacity behavior. They make no paid model calls and do not establish candidate quality or live provider availability.
