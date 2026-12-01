# Native media and version catalogue contract

This reference serves application and gateway implementers. It describes trusted JavaScript interfaces; HTTP upload and replay routes belong to the application.

## Attachment bounds

| Field or boundary | Contract |
| --- | --- |
| Attachment count | At most 4 per turn; duplicate paths rejected |
| Path | Exactly `inputs/uploads/<name>`; traversal, backslashes and NUL rejected |
| Text | UTF-8 string, at most 256 KiB, matching SHA-256 |
| Image | JPEG, PNG, GIF or WebP magic must match declared MIME |
| Image bytes | At most 5 MiB; canonical base64 checked before allocation |
| Dimensions | Each side 1..16384; at most 40000000 pixels |
| PNG decode | CRC, IHDR, chunks, zlib scanline length and filter codes checked; at most 64 MiB inflated |
| Other formats | Container/header structure and dimensions checked; native image decoding remains the final decoder |
| Tap request | Image-enabled provider defaults to 32 MiB; text-only defaults to 1 MiB |
| SSE frame | At most 1 MiB per complete or pending frame |

`validateImage(bytes, mime)` also accepts `{ mime }` as its second argument. It returns `{ kind, mime, width, height, size, sha256 }`. `normalizeAttachments` accepts image `{ path, kind: 'image', mime, sha256, base64Content }` or trusted internal `bytes`. Text is `{ path, content, sha256 }`. Model request images must never enter logs or observations as raw base64: observation redaction replaces them with a digest and byte count.

Linux staging directories are root-owned with the owner's group and mode0750. Uploaded originals are root:owner-group0440. Another UID is denied even when it knows the exact image path. The owner's native process can read its original and cannot alter it.

## Catalogue

`loadVersionedCatalogue()` and `loadAgentCatalogue()` load `app/agents/catalogue.json`. Both return the same immutable shape:

| Member | Meaning |
| --- | --- |
| `agentId` | Stable agent identity |
| `stable`, `candidate` | Version-qualified variant IDs |
| `stableVersion`, `candidateVersion` | Aliases of those IDs |
| `versions` | Validated immutable descriptor array |
| `variants` | Version ID to descriptor mapping |
| `hashFor(variant)` | Authoritative descriptor SHA-256 |
| `byHash(hash)` | Resolve a loaded descriptor, or reject |

Each descriptor includes `id`, `version`, `variant`, `hash`, `instructions`, `skills` and `config`. Its canonical hash covers the complete bundle, role text and every skill text. The supplied 1.0.0 and 2.1.0 bundles deliberately share writing content; their declared versions yield distinct hashes without pretending that a candidate has proved better.

The loader rejects traversal before path joining, symlinks, hardlinked sources, files over 256 KiB, unrestricted execution and incomplete workflow declarations. `assertTrustedCatalogue` rejects client-created descriptor objects. Catalogue files are trusted deployment assets; HTTP callers cannot supply them. Legacy native test variants remain supported but cannot provide their own descriptor hash.

## Provider and streaming

The provider exposes `model`, `fastModel`, `supportsImages`, frozen `capabilities`/`modelCapabilities`, `catalogue`, `availableVariants` and `descriptorHashFor(variant)`. The capabilities aliases hold the keyed bootstrap `modelMetadata` object; they are not a network fetch result created by the provider.

`generate` additionally accepts trusted `variant`, `expectedDescriptorHash`, `scene`, configured `selectedModel`, `maxOutputTokens` and `onDelta`. A mismatching hash rejects before dispatch. Output caps accept 1..65536. Images require verified capability for the selected model.

An `onDelta` packet is `{ ownerId, threadId, nativeThreadId, taskId, turnId, itemId, text }`. The second argument supplies an abort `signal`. Only redacted text is emitted. Native turn completion flushes remaining safe fragments, then waits for queued callbacks. A turn admits at most 32 streamed message items to bound redaction buffers.

| Constructor option | Default |
| --- | --- |
| `deltaTimeoutMs` | 5000 per callback |
| `maxPendingDeltaBytes` | 1 MiB |
| `maxPendingDeltas` | 256 |

Failure uses `DELTA_SINK_FAILED`; queue overflow uses `DELTA_BACKPRESSURE_LIMIT`. Both mark the result uncertain and close the owner process so the application can reconcile against its native history. Cancellation may similarly need reconciliation. Application event persistence must honor its lease/fence and callback abort signal.

## Verification commands

```bash
node --test tests/media.test.mjs tests/native.integration.test.mjs tests/observability.test.mjs
node scripts/runtime-docker.mjs
```

The Docker receipt identifies the pinned binary and handwritten protocol fixture. Its image test invokes the actual Codex decoder, inspects model-visible `input_image`, and probes the known path as another UID. It does not prove a paid provider understood the picture or that a cloud deployment is live.
