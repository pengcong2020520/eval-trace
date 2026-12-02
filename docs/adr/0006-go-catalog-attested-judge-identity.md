# ADR-0006: Distinguish response revisions from Go catalog attestation

- **Status**: Accepted
- **Modules**: `app/eval/revision-evidence.mjs`, `app/eval/judge.mjs`
- **Reader**: Engineers reviewing judge provenance

## Context

A judge can change behind a model alias. Reusing old calibration after that change makes its scores unreliable. The default client therefore requires the response's `system_fingerprint` or `model_revision` to match the configured revision.

OpenCode Go's Responses metadata can omit both fields. Its public catalog separately exposes `id`, `canonical_id`, `release_date` and `last_updated`. Returning the catalog ID as if the response had echoed a weights revision would create false evidence.

Production runtimes also have no public egress. A configured Go sidecar is the parent-owned route to the official HTTPS upstream and catalog.

## Rejected alternatives

- **Invent a response revision**: Changes the evidence and hides the missing field.
- **Trust the model alias alone**: Does not detect catalog changes or model-response mismatches.
- **Fetch a URL supplied by a caller**: Allows untrusted endpoints to manufacture the provenance being checked.
- **Hash the whole catalog record**: Volatile timestamps, account quotas and prices can change without an identity change.

## Decision

Keep `response-revision` as the default. Provide an explicit `catalog-attested` policy for official Go or a trusted, configured Go sidecar.

The direct path is [the official Go endpoint](https://opencode.ai/inference/go/openai/v1); catalog reads use [the public model catalog](https://opencode.ai/inference/go/v1/models). The sidecar path requires `MODEL_BILLING_PROVIDER=opencode-go` and matching judge/catalog bases with the bootstrap `AGENT_GATEWAY_URL`. These values come from operator configuration, never browser input. Sidecar catalog requests carry the parent credential; direct public catalog requests do not.

Before and after both judgment orders, fetch fresh metadata and hash only the four identity fields. Require the same digest, the configured canonical ID, and an exact response model alias. Bind both snapshots, fetch times, transport and URL into `revisionEvidence`. All calibration examples must share that catalog digest; release calls must still match it.

Both requests use the application's own User-Agent and a stable session hash of the normalized rubric and input. Different inputs receive different sessions. Redirects and arbitrary fallback endpoints are denied.

## Consequences

The receipt states `catalog-attested`. It proves which catalog metadata surrounded the requests; it does not prove a physical weights fingerprint or say the response echoed a revision. A vendor change that leaves all four fields unchanged remains outside this attestation's guarantee.

Changing the policy invalidates the prior judge fingerprint and calibration artifact. Missing or drifting metadata stops the gate. Other gateways remain on the strict default; provider prefixes that differ from the response model are rejected until an explicit identity contract is configured.

The policy does not create human labels. At least 50 reviewed examples, balanced classes and the existing calibration thresholds remain required. Connectivity and catalog acceptance are separate from judge quality and DSPy holdout acceptance.
