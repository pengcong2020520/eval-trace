# Connect an existing agent

> **Audience**: Engineers evaluating an agent owned by another project<br>
> **Time**: About 10 minutes once the agent endpoint or command exists<br>
> **Prerequisites**: Node.js 24, an Agent Pack and a webhook or CLI program<br>
> **Result**: The workbench drives the existing agent through its declared workflow

Point Eval Trace at a webhook or CLI command to run an existing agent through each step of a declared Agent Pack workflow while recording observation spans, input checks and read-only enforcement.

## Configure the transport

Set `APP_PROVIDER=external`, set `APP_AGENT_DIR` to the Agent Pack root, and configure exactly one transport.

| Variable | Accepted value |
| --- | --- |
| `EXTERNAL_AGENT_URL` | An HTTPS endpoint or loopback HTTP endpoint accepting JSON POST |
| `EXTERNAL_AGENT_CMD` | A command that reads one JSON line from stdin and writes one JSON line to stdout |

## Follow the JSON contract

The workbench sends `{prompt,step,stepConfig,revision,attachments,agent,ownerId,threadId,taskId}` once per declared step. Each attachment is `{path,content,sha256}`, and `agent` carries the trusted role, skills, version, hash and workflow.

Return `{text,tools?,usage?,telemetry?}` from your agent.

- `text` must be nonempty.
- `tools` is an array of observed tool calls. If a case asserts a skill read, include its explicit `skillName`.
- `usage`, when reported, includes `inputTokens`, `outputTokens`, `estimatedCost` and `currency`. Missing usage leaves cost unavailable and does not turn a valid L1 answer into a failure.

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_URL=https://agent.example/invoke npm start
```

## Enforce boundaries and limits

Your program owns any internal agent loop because the adapter sends one request per declared step. The workbench validates input hashes, checks read-only `inputs/` after each trial, records observation spans, and caps each transport payload at 1 MiB.

The CLI runs with a temporary working directory and without gateway or administrator credentials. External agents need their own deployment and secret management.

## Score the Feishu team pack offline

`examples/feishu-ai-team` is a standalone pack for a four-step static-page team covering product, designer, developer and walkthrough. It publishes `feishu-ai-team@1.0.0` and `feishu-ai-team@2.0.0`, with six cases in `examples/feishu-ai-team/dataset-core-6.jsonl`.

`scripts/feishu-team-adapter.mjs` is the command bridge. The workbench starts it in a temporary directory, so `node scripts/feishu-team-adapter.mjs` works only when that command resolves from an arbitrary working directory. Use an absolute script path, or put a `node` shim on `PATH`.

| Mode | Required settings | Behavior |
| --- | --- | --- |
| `FEISHU_TEAM_EVAL_MODE=replay` (default) | Optional `FEISHU_TEAM_REPO` for the sibling contract checker | Returns fixture text, tool reads, zero CNY usage and `telemetry.roleStep` without a model call and without a sibling checkout |
| `FEISHU_TEAM_EVAL_MODE=live` | `FEISHU_TEAM_REPO` plus `FEISHU_TEAM_MODEL_BASE_URL`, `FEISHU_TEAM_MODEL_API_KEY` and `FEISHU_TEAM_MODEL_NAME` (or `MODEL_BASE_URL`, `MODEL_API_KEY` and `MODEL_NAME`) | Imports the sibling repository and runs live model calls |

Each external step waits at most 180 seconds. Two cases have special live-mode handling.

- `ft-05` loads the dataset's attached incomplete project. The product, designer and developer slots preserve that project without a model call, then walkthrough inspects the missing full-state route and quota display.
- `ft-06` runs product in chat mode. If it makes no proposal and creates no PRD, the adapter records that result and carries it through the remaining slots without authoring a site. Those skipped slots report no model usage.

> [!NOTE]
> Replay results remain protocol fixtures (no live model samples).

## Review rejected work before comparing versions

A CrewOS rejection is a candidate for a regression test. The comparison and pack-upgrade commands stop before executing either version when a row only checks formatting or still needs a business rule. This also applies to old exports that only carry the rejection reason.

For an explicit correction, check that the exported rule rejects the original answer and accepts the corrected one. For an ambiguous rejection, create a separate reviewed case with the intended behavior and verify it on both answers. Keep the original rejection for reference. An automatically extracted correction does not count as human review for a live run.

## Next steps

- Review variable names and defaults in [environment and configuration](../reference/env-and-config.md).
- Compare pack revisions with the [pack upgrade guide](upgrade-agent-pack.md).
