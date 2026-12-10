# Connect an existing agent

> **Audience**: Engineers evaluating an agent owned by another project<br>
> **Time**: About 10 minutes once the agent endpoint or command exists<br>
> **Prerequisites**: Node.js 24, an Agent Pack and a webhook or CLI program<br>
> **Result**: The workbench drives the existing agent through its declared workflow

Set `APP_PROVIDER=external`, `APP_AGENT_DIR` to the Agent Pack root, and exactly one transport:

- `EXTERNAL_AGENT_URL`: an HTTPS endpoint or loopback HTTP endpoint accepting JSON POST.
- `EXTERNAL_AGENT_CMD`: a command that reads one JSON line from stdin and writes one JSON line to stdout.

The request is `{prompt,step,stepConfig,revision,attachments,agent,ownerId,threadId,taskId}`. Each attachment is `{path,content,sha256}`; `agent` carries the trusted role, skills, version, hash and workflow. Return `{text,tools?,usage?,telemetry?}`. `text` must be nonempty. `tools` is an array of observed tool calls; if a case asserts a skill read, include its explicit `skillName`. Usage, when reported, includes `inputTokens`, `outputTokens`, `estimatedCost` and `currency`. Missing usage leaves cost unavailable but does not turn a valid L1 answer into a failure.

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_URL=https://agent.example/invoke npm start
```

The adapter sends one request per declared step; your program owns any internal agent loop. The workbench validates input hashes, checks read-only `inputs/` after each trial, records observation spans, and caps each transport payload at 1 MiB. The CLI runs with a temporary working directory and without gateway or administrator credentials. External agents need their own deployment and secret management. See the [pack upgrade guide](upgrade-agent-pack.md) to compare revisions.

## Score the Feishu team pack offline

`examples/feishu-ai-team` is a standalone pack for a four-step static-page team: product, designer, developer, then walkthrough. It publishes `feishu-ai-team@1.0.0` and `feishu-ai-team@2.0.0`. Six cases live in `examples/feishu-ai-team/dataset-core-6.jsonl`.

`scripts/feishu-team-adapter.mjs` is the command bridge. The workbench starts it in a temporary directory, so `node scripts/feishu-team-adapter.mjs` works only when that command resolves from an arbitrary working directory. Use an absolute script path, or put a `node` shim on `PATH`.

`FEISHU_TEAM_EVAL_MODE=replay` is the default. It returns fixture text, tool reads, zero CNY usage, and `telemetry.roleStep` without a model call and without a sibling checkout. Set `FEISHU_TEAM_REPO` only when you also want the sibling contract checker. `FEISHU_TEAM_EVAL_MODE=live` imports that repository and needs `FEISHU_TEAM_MODEL_BASE_URL`, `FEISHU_TEAM_MODEL_API_KEY`, and `FEISHU_TEAM_MODEL_NAME` (or `MODEL_BASE_URL`, `MODEL_API_KEY`, and `MODEL_NAME`). Each external step waits at most 180 seconds. Names and defaults are in [environment and configuration](../reference/env-and-config.md).

In live mode, `ft-05` loads the dataset's attached incomplete project. The product, designer, and developer slots preserve that project without a model call, then walkthrough inspects the missing full-state route and quota display. For `ft-06`, product runs in chat mode; if it makes no proposal and creates no PRD, the adapter records that result and carries it through the remaining slots without authoring a site. Those skipped slots report no model usage. Replay results remain protocol fixtures, not live model samples.
