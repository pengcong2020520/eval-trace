# Go gateway acceptance

This package supplies a transparent egress service. The official native Codex SDK still owns the Agent loop. App/container wiring is a separate integration step.

## Actual live transport evidence

One coding request passed through the authenticated proxy to Go:

| Field | Observed value |
| --- | --- |
| API ID | `resp_707541cbfc954a059a6b3cd024e9a39f` |
| Model | `deepseek-v4.1-flash` |
| Input / output / total tokens | 67 / 42 / 109 |
| Vendor cash cost, USD | 0 |
| Vendor list cost, USD | 0.00003525 |
| Reported allowance | 0.00002115; provider-defined units |

The sanitized receipt is `artifacts/go-gateway-live.json`. It contains no key, model output or raw error. The real key remained in the ignored root environment file. A temporary parent key authenticated the local probe.

An actual authenticated catalog request through the proxy also returned HTTP 200. It exposed canonical ID `deepseek/deepseek-v4.1-flash-1017`, last-updated date `2026-10-17`, and text/JPEG/PNG/GIF/WebP input modalities. Its sanitized entry digest was `79629ac1441ca1ccc5aca9a34b50ea1d6c2b35380a3000eb2ffa355459b7d3df`.

These prove live transport and available model metadata. They do not prove image understanding, calibrated judge quality or immutable provider weights. The live response supplied no provider revision. Subscription cost allocation and allowance-unit interpretation remain unspecified.

## Local regression

Gateway fixtures verify credential replacement, exact session header, model-only routing, JSON/SSE billing preservation, timeout, concurrency, abort and backpressure. Negative requests fail before the upstream. The catalog returns only the configured public model's selected metadata, omitting account data and volatile creation timestamps.

After rebasing on merged native main, `npm run verify` passed 63 Node cases (62 passed; one explicit macOS Linux-boundary skip), four desktop/mobile browser cases, three offline cases, 33 document gates and packaged boot. The native Linux CI job reruns that boundary without the platform skip.

The complete local verification also covers the existing replay application, HTTP smoke, desktop/mobile journeys, offline contracts, documentation and packaged boot. Ordinary CI uses only protocol fixtures; it never spends the Go key.

## Integration requirements

The app uses `http://go-gateway:18080/v1` on an internal network. It holds only the parent virtual key, and the native child holds only its runtime capability. The sidecar alone holds the real Go key and has Internet egress.

The image profile requires a configured 32 MiB request cap, four active requests and a matching native Tap limit. Image magic, individual 5 MiB file limits and actual native vision input need the host's own smoke test. A larger proxy request cap is not evidence that those checks already passed.
