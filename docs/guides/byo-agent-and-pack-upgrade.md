# Upgrade an Agent Pack or connect your own agent in 30 minutes

> **Audience**: Agent builders comparing two pack revisions or evaluating an existing service or CLI<br>
> **Time**: About 30 minutes for setup and local trials. Live model duration depends on the provider<br>
> **Prerequisites**: Node.js 24, `npm ci`, an Agent Pack, and a nonempty L1 dataset. Live native trials need a gateway<br>
> **Result**: Hash-bound baseline and candidate receipts with L1, pass^k, retention, latency, cost, and a four-dimension gate

Use this guide to compare two Agent Pack revisions or evaluate an existing agent service against the same isolated gate. You finish with hash-bound JSON and Markdown reports showing per-case L1 outcomes, `pass^k`, multi-turn retention, latency, and cost.

## Choose an integration path (0–5 minutes)

| Your starting point | Provider | What Eval Trace owns |
| --- | --- | --- |
| Declarative pack, real Codex | `native` | Workflow, isolated trials, tools, artifacts, usage |
| Existing HTTPS/loopback webhook | `external` + `EXTERNAL_AGENT_URL` | One request per declared step, trial isolation, assertions |
| Existing JSON-lines command | `external` + `EXTERNAL_AGENT_CMD` | The same contract through stdin/stdout |
| Protocol development without a key | `replay` | Deterministic contract evidence only |

An external agent keeps its own internal agent loop and deployment. Eval Trace still supplies the trusted pack, step, attachments, and identity, then verifies read-only inputs and final artifacts through `app/runtime/external-adapter.mjs`.

## Prepare v1 and v2 packs (5–10 minutes)

A standalone pack directory contains `agent.json`, `role.md`, and declared skill files. A versioned catalogue contains `catalogue.json` and version directories. The built-in [catalogue](../../app/agents/catalogue.json) is a working two-version example.

Each bundle must declare these fields.

- Matching `agent.id` and semantic `agent.version`
- Schema `1.0` or `2.0`, role path, unique tools, and skill paths
- Read-only execution with no native shell/file writes and `approvalPolicy:"never"`
- 1–10 workflow steps, optional `confirm:true`, and quality/fast output caps

Copy v1 to v2, increment the version, and change only the intended role, workflow, or skill layer. In a catalogue, point `stable` and `candidate` to their distinct `agentId@version` entries. The loader rejects symlinks, unsafe paths, duplicate identities, and equal stable/candidate hashes. Read [chapter 1](../playbook/01-four-layer-context-and-trace-diagnosis.md) before choosing the edit.

Mount one pack for interactive checks with the command below.

```bash
npm start -- --agent-dir ./my-pack
```

For an existing agent, start with exactly one transport. Use the webhook transport below.

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_URL=http://127.0.0.1:9000/invoke npm start
```

Alternatively, use the JSON-lines command transport.

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_CMD='node ./agent-stdin.mjs' npm start
```

The webhook accepts JSON POST. The CLI reads exactly one JSON line and writes exactly one JSON line followed by a newline. Requests contain `{prompt,step,stepConfig,revision,attachments,agent,ownerId,threadId,taskId}`. Responses contain nonempty `text` plus optional `tools`, `usage`, and `telemetry`. If you assert a skill, return its explicit `skillName`. Payloads are capped at 1 MiB, and remote webhooks require HTTPS.

## Write executable L1 cases (10–15 minutes)

Start with 5–20 representative cases, including known badcases. Each case needs an ID, prompt, and L1 assertions. Optional `revisions` plus `mustRetainAcrossRevisions` tests F4 state loss.

```json
[
  {
    "id": "release-note-001",
    "prompt": "Write a release note for the confirmed SHA-256 rollout.",
    "revisions": ["Add the rollback trigger."],
    "mustRetainAcrossRevisions": ["SHA-256"],
    "l1Assertions": {
      "expectedStatus": "completed",
      "mustReadSkill": "release-writer",
      "mustInclude": ["SHA-256", "rollback"],
      "checks": [
        {"id":"structure","type":"markdownStructure","requireH1Start":true},
        {"id":"length","type":"lengthRange","min":40,"max":1200}
      ]
    }
  }
]
```

Use your actual declared skill ID, and write literal assertions in the intended output language. Add `regexInclude`, `regexExclude`, `headings`, and `urlsFromInputs` where they express real contracts. Never generate labels with the candidate you are testing. See the full schema in [Evaluation artifacts](../reference/evaluation-artifacts.md#dataset).

## Run the isolated upgrade gate (15–25 minutes)

Run the command below for two standalone pack directories.

```bash
npm run eval:pack-upgrade -- --baseline-dir ./my-pack-v1 --candidate-dir ./my-pack-v2 --dataset ./cases.json --provider external --repeat 3 --output artifacts/pack-upgrade.json
```

For native Codex, export the three gateway variables and all three model prices, then pass `--provider native`.

```bash
export AGENT_GATEWAY_URL=https://gateway.example/v1
export AGENT_GATEWAY_KEY=your-gateway-key
export CODEX_MODEL=your-model-id
export MODEL_INPUT_COST_PER_MILLION=1
export MODEL_CACHED_INPUT_COST_PER_MILLION=0.1
export MODEL_OUTPUT_COST_PER_MILLION=4
export MODEL_PRICING_CURRENCY=USD
npm run eval:pack-upgrade -- --baseline-dir ./my-pack-v1 --candidate-dir ./my-pack-v2 --dataset ./cases.json --provider native --repeat 3 --output artifacts/pack-upgrade.json
```

For a catalogue, compare named variants with `npm run eval:compare -- --agent-dir ./my-catalogue --baseline my-agent@1.0.0 --candidate my-agent@1.1.0 --dataset ./cases.json --repeat 3 --provider native`.

Each trial runs with a fresh account, workspace, and session. Reports bind dataset, input, output, and artifact hashes. Without a calibrated judge, the native and external `eval:pack-upgrade` commands above write L1 diagnostics and exit with `1`. Follow the [pack upgrade guide](upgrade-agent-pack.md#read-the-gate-verdict) to enable the four-dimensional gate and interpret the result. `eval:compare` additionally writes multi-turn retention and explicit `pass^k` versus `pass@k` summaries.

## Read evidence and choose the next loop (25–30 minutes)

1. Open the JSON and adjacent Markdown report. Check `provider`, source, dataset hash, and per-case failures before reading aggregate rates.
2. Fix deterministic failures first. Add only assertions that fail on the original badcase and pass on a corrected answer.
3. If external usage is absent, L1 can still run, while four-dimension Pareto remains unavailable. Return complete `{inputTokens,outputTokens,estimatedCost,currency}` for priced comparisons.
4. Treat `replay` output as protocol evidence. It normally lacks priced cost and cannot establish live quality or independent stability.
5. Optimize only after train/validation/holdout splits exist, using [chapter 5](../playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md). Add a calibrated L2 judge only with [chapter 4](../playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) evidence.

For full transport details, continue to [Connect an existing agent](external-agent.md). For rollout follow-up, read [chapter 6](../playbook/06-lightweight-rollout-and-ab.md). Keep credentials in the parent environment, never in packs, datasets, reports, or trace payloads.
