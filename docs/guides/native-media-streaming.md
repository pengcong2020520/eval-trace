# Observe an image turn without losing the native history

**Audience**: maintainers integrating the authenticated application with native Codex.
**Time**: 15 minutes.
**Prerequisites**: the [native runtime](native-runtime.md), Node 24 and the pinned Codex package.
**Result**: binary image input, redacted incremental text and a reproducible agent version share one task identity.

A turn can begin with a screenshot and finish with a Markdown outline. The application owns the uploaded bytes and the workflow; Codex owns its native conversation. This boundary lets the user confirm an outline without starting a second conversation.

## Admit images with trusted evidence

Images are disabled by default. The native provider never fetches a model catalogue on its own. Bootstrap reads an authenticated gateway catalogue, validates its provenance, then passes the configured model and metadata:

```js
const provider = createNativeProvider({
  // Existing credentials, isolated data directory and gateway configuration.
  model: 'configured-vision-model',
  supportsImages: true,
  modelMetadata: {
    'configured-vision-model': {
      modelId: 'configured-vision-model',
      inputs: ['text', 'image'],
      verified: true,
      source: 'official-provider-metadata',
      evidenceId: 'authenticated-model-catalogue-receipt',
    },
  },
});
```

The same record may use `live-capability-test` when a real provider test supplies the evidence. These values belong to trusted bootstrap code. An upload or message field cannot enable vision. Each turn checks its selected model again, including an optional fast model.

Validate the bytes at upload time with `validateImage`, bind their SHA-256, then pass an attachment containing `path`, `kind`, `mime`, `sha256` and `base64Content`. The provider checks the hash again and writes the actual bytes into the owner's private workspace. Codex receives a native `localImage` reference and turns it into `input_image`. Text references remain text; `read_file` never decodes an image into prompt text.

## Persist deltas before reporting success

Pass a trusted `onDelta(delta, { signal })` callback to `generate`. The frozen delta carries the application owner, thread and task, alongside the verified native thread, turn and item IDs. Persist it using the application's own sequence and fence; a reconnect should replay that persisted sequence.

```js
await provider.generate({
  ownerId, threadId, taskId, prompt, step: 'outline', attachments,
  variant: provider.catalogue.stable,
  expectedDescriptorHash: provider.catalogue.hashFor(provider.catalogue.stable),
  onDelta: async (delta, { signal }) => {
    await appendDurableEvent(delta.taskId, delta.text, { signal });
  },
});
```

Only verified notifications for the current native turn reach this callback. A streaming redactor retains split credential fragments until it can redact them safely. Callbacks execute in order; generation waits for persistence before returning success. Cancellation suppresses queued delivery. A failed or stalled sink makes the result uncertain and closes that owner's runtime. Respect the supplied abort signal when writing to storage: abandoning an uncooperative callback cannot undo a write it already started.

## Keep model selection separate from output length

`scene` chooses the bundle's output cap: quality 8192 or fast 2048 in the supplied versions. An explicit configured `selectedModel` keeps that model even when the scene is fast. Without explicit selection, a configured `fastModel` provides the fast default. The Tap inserts the trusted `max_output_tokens` into every Responses request.

The Tap buffers complete SSE frames. It validates terminal status, usage and the Go model identity before forwarding the terminal bytes. CRLF and LF framing survive unchanged. A wrong Go model ends the stream without a successful completion or billing receipt.

Continue with the exact limits and public interfaces in [the media contract](../reference/native-media-contract.md). The synthetic native tests prove transport and isolation; real model image comprehension still needs a separate authenticated provider receipt.
