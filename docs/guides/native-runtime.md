# Run the native Codex harness

> **Audience**: Engineers running a real model or checking the harness<br>
> **Time**: About 10 minutes for the local protocol tests<br>
> **Prerequisites**: Node.js 24 and locked npm dependencies, plus a compatible gateway for live use<br>
> **Result**: A local workbench using Codex, with controlled reads and separate owner workspaces

Run the pinned `@openai/codex` harness against a local fixture to verify protocol behavior without spending model quota, or point three shell variables at a compatible gateway to run live workflows with isolated owner workspaces.

## Check the harness without model spending

```bash
npm ci
node --test tests/native.integration.test.mjs tests/observability.test.mjs tests/three-env-native.test.mjs
```

In these tests, the pinned `@openai/codex` process talks to a handwritten Responses fixture. The fixture checks protocol behavior, including tool calls, revision and failure paths. It does not measure model quality. The same tests run in the core Ubuntu CI job and on macOS.

## Start with three gateway variables

Set `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY` and `CODEX_MODEL` in your shell, then run `npm start`. Complete gateway configuration automatically selects `APP_PROVIDER=native`, and setting it explicitly has the same effect.

```bash
export AGENT_GATEWAY_URL=https://gateway.example/v1
export AGENT_GATEWAY_KEY=your-gateway-key
export CODEX_MODEL=your-model-id
npm start
```

The default listener is `127.0.0.1:4317`, with local `alice`, `bob` and `admin` accounts using `local-demo`. Use a compatible authenticated OpenAI Responses endpoint and a model ID it accepts.

### Runtime isolation and access limits

| Boundary | Behavior |
| --- | --- |
| Credentials | The gateway key stays in the parent process. Codex receives a short-lived loopback capability. |
| Sandbox | Codex runs as the current OS user with `sandbox: read-only` and `approvalPolicy: never`. No root privileges or Docker runtime are required. |
| Workspaces and tools | Each owner has a separate directory workspace and Codex history. The parent offers controlled `skill_read` and attachment `read_file` tools, and the model cannot choose an owner ID. |
| Network exposure | Local demo credentials are for loopback use. Binding `APP_HOST` to a non-loopback interface requires `APP_ADMIN_PASSWORD` with 16–512 characters, provisioning the administrator without demo accounts. |
| Auth and concurrency | The application keeps bearer-token authentication and its four-owner concurrency limit. |

See [configuration](../reference/env-and-config.md) for the remaining settings.

## Price and evaluate live work

Set all three pricing variables to produce estimated cost.

- `MODEL_INPUT_COST_PER_MILLION`
- `MODEL_CACHED_INPUT_COST_PER_MILLION`
- `MODEL_OUTPUT_COST_PER_MILLION`

`MODEL_PRICING_CURRENCY` defaults to CNY. Without complete rates, cost remains unknown and a priced release comparison cannot pass. `CODEX_FAST_MODEL` optionally enables the fast scene.

The evaluation runner signs in as the administrator, provisions a fresh account and workspace for each trial, runs its workflow, checks input and artifact hashes, then removes that trial account. It accepts one through N declarative steps and does not reuse demo users as evaluation slots.

## Diagnose a failed turn

- A disconnected or incomplete model stream is recorded as an error and cannot produce a successful artifact.
- If Codex exits after a turn was sent, the task is `unconfirmed` and requires inspection before a retry.
- Traces end at the human review boundary. A resumed step starts a linked trace.

## Next steps

- Follow [evaluation gates](run-evaluation-gates.md) for a reviewed live run.
- Inspect spans and recovery details in [runtime observations](../reference/runtime-observability.md) and [troubleshooting](../runbooks/troubleshooting.md).
