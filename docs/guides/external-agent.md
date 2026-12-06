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
