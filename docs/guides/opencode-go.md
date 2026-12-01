# Connect the native coding Agent to OpenCode Go

> **Audience**: Engineers wiring the model egress service  
> **Time**: About 5 minutes after adding a Go key  
> **Prerequisites**: Node.js 24; an enabled OpenCode Go account for a live probe  
> **Result**: A bounded, authenticated gateway with preserved session and billing metadata

The zero-key Quickstart still uses local fixtures. This guide is the optional live path. The [Go documentation](https://opencode.ai/docs/console/go/) requires coding-agent traffic, a client-specific user agent and stable conversation sessions.

## Keep the three keys in their own places

```mermaid
flowchart LR
  Native[Official native Codex SDK] -->|short-lived runtime capability| Tap[Per-runtime loopback Tap]
  Tap -->|parent virtual key and session hash| Gateway[Go egress gateway]
  Gateway -->|real Go API key| Go[OpenCode Go]
```

The egress service holds `OPENCODE_API_KEY`. The application uses a different, strong `AGENT_GATEWAY_KEY`. A native child receives only its runtime capability; neither parent key belongs in its workspace or environment.

The [proxy](../../app/gateway/go-proxy.mjs) forwards requests. It does not implement another Agent loop or replace the official native SDK.

## Configure the local service

Keep the real Go key in the ignored root `.env`. Set `CODEX_MODEL` to `deepseek-v4.1-flash` and use a separate random parent key of at least 32 printable characters. The default upstream is `https://opencode.ai/inference/go/openai/v1`.

```bash
npm run test:gateway
npm run gateway:start
```

The startup message is:

```text
GO GATEWAY READY
```

The second command loads the root `.env` if present. A container can supply the same documented variables directly. Startup fails if either key is absent, weak, identical or if the upstream is not the approved Go endpoint.

For the production stack, the application uses `http://go-gateway:18080/v1` on its internal network. Only the egress service needs Internet access. The stack owner must enforce that network boundary; the proxy itself is not an OS sandbox.

## Understand accepted requests

Inference allows only `POST /v1/responses` and `POST /v1/chat/completions`. An authenticated `GET /v1/models` fetches the official Go catalog and returns the configured model's selected public metadata. The parent bearer key and `x-opencode-session` containing a 64-character lowercase SHA-256 are required for all three. Aliases are not accepted.

The configured model must match the request exactly. No fallback model is substituted. Missing output limits default to 8,192 tokens; explicit limits above 16,384 are rejected. Library request bodies default to 1 MiB, responses to 8 MiB, concurrency to eight and upstream duration to 60 seconds.

For the vision profile, configure `GATEWAY_MAX_REQUEST_BYTES=33554432` and `GATEWAY_MAX_CONCURRENT=4`. Four 5 MiB images can expand to about 26.7 MiB of Base64 before JSON overhead. The 32 MiB request cap, four requests and the stack's memory limit bound that profile; it does not change the individual file-upload contract. The native Tap must use the same request cap.

The gateway sends `User-Agent: eval-trace/0.2.0`, preserves the trusted session hash and forwards only valid trace context and approved baggage keys. It never forwards caller cookies or credentials. Successful vendor JSON/SSE bytes pass through with backpressure; interrupted streams remain interrupted.

`GET /health` returns process status only. It does not test the key, model availability or the upstream account.

## Run one live coding probe

> [!NOTE]
> This makes one live coding-model request and can consume Go allowance. It is separate from the zero-key CI fixture checks.

```bash
npm run gateway:smoke
```

The [probe](../../app/gateway/go-smoke.mjs) requests a tiny function through the gateway and writes `artifacts/go-gateway-live.json`. Its receipt contains the API ID, model, token counts and allowlisted billing amounts. It contains no key, prompt, model output or raw error body. An unavailable key, rejected request or incomplete billing record exits nonzero.

## Read billing without calling a subscription free

Go may report `usage.cost = 0` while `usage.opencode.list_cost` and `usage.opencode.allowance` are positive. The gateway preserves all three. Cost and list cost are dollar prices; allowance is retained as provider-reported units, not interpreted as dollars. Zero cash charged to one request is not zero subscription cost.

Subscription allocation remains unknown until the application receives an accounting policy. Keep currency conversion and subscription allocation explicit before using a cost-per-adoption or ROI gate.

The observed Go payload supplies a model name and API ID but no immutable provider revision. The probe records `providerRevision: null`; it does not manufacture a version or claim a calibrated judge. The catalog separately exposes a canonical model ID and release metadata. A fresh before/after catalog attestation can detect catalog drift, but it is not proof of immutable model weights. The proxy omits volatile creation timestamps, account quotas and provider configuration from that metadata.

See [environment options](../reference/env-and-config.md) and [commands](../reference/cli-commands.md). Native Agent, container-network and live quality acceptance are separate from this gateway's transport evidence.
