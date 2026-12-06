# Upgrade your own Agent or Role Pack in 30 minutes

> **Audience**: Agent builders comparing two pack revisions or evaluating an existing service/CLI  
> **Time**: About 30 minutes for setup and local trials; live model duration depends on the provider  
> **Prerequisites**: Node.js 24, `npm ci`, an Agent Pack, and a nonempty L1 dataset; live native trials need a gateway  
> **Result**: Hash-bound baseline/candidate receipts with L1, pass^k, retention, latency, cost, and a four-dimension gate

## 0–5 minutes: choose the integration path

| Your starting point | Provider | What Eval Trace owns |
| --- | --- | --- |
| Declarative pack, real Codex | `native` | Workflow, isolated trials, tools, artifacts, usage |
| Existing HTTPS/loopback webhook | `external` + `EXTERNAL_AGENT_URL` | One request per declared step, trial isolation, assertions |
| Existing JSON-lines command | `external` + `EXTERNAL_AGENT_CMD` | The same contract through stdin/stdout |
| Protocol development without a key | `replay` | Deterministic contract evidence only |

An external agent keeps its own internal agent loop and deployment. Eval Trace still supplies the trusted pack, step, attachments, and identity and verifies read-only inputs and final artifacts. The adapter is `app/runtime/external-adapter.mjs`.

## 5–10 minutes: prepare v1 and v2

A standalone pack directory contains `agent.json`, `role.md`, and declared skill files. A versioned catalogue contains `catalogue.json` and version directories. The built-in [catalogue](../../app/agents/catalogue.json) is a working two-version example.

Each bundle declares:

- matching `agent.id` and semantic `agent.version`;
- schema `1.0` or `2.0`, role path, unique tools, and skill paths;
- read-only execution with no native shell/file writes and `approvalPolicy:"never"`;
- 1–10 workflow steps, optional `confirm:true`, and quality/fast output caps.

Copy v1 to v2, increment the version, and change only the intended role, workflow, or skill layer. For a catalogue, point `stable` and `candidate` to their distinct `agentId@version` entries. The loader rejects symlinks, unsafe paths, duplicate identities, and equal stable/candidate hashes. See [chapter 2](../playbook/02-four-layer-context-and-trace-diagnosis.md) before choosing the edit.

Mount one pack for interactive checks:

```bash
npm start -- --agent-dir ./my-pack
```

For an existing agent, start with exactly one transport:

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_URL=http://127.0.0.1:9000/invoke npm start
```

or:

```bash
APP_PROVIDER=external APP_AGENT_DIR=./my-pack EXTERNAL_AGENT_CMD='node ./agent-stdin.mjs' npm start
```

The webhook accepts JSON POST. The CLI reads exactly one JSON line and writes exactly one JSON line followed by a newline. Requests contain `{prompt,step,stepConfig,revision,attachments,agent,ownerId,threadId,taskId}`; responses contain nonempty `text`, optional `tools`, `usage`, and `telemetry`. If asserting a skill, return its explicit `skillName`. Payloads are capped at 1 MiB; remote webhooks require HTTPS.

## 10–15 minutes: write executable cases

Start with 5–20 representative cases, including known badcases. Each needs an ID, prompt, and L1 assertions. Optional `revisions` plus `mustRetainAcrossRevisions` tests F4 state loss.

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

Use your actual declared skill ID. Literal assertions must match the intended output language. Add `regexInclude`, `regexExclude`, `headings`, and `urlsFromInputs` where they express real contracts; do not generate labels with the candidate you are testing. The full schema is in [Evaluation artifacts](../reference/evaluation-artifacts.md#dataset).

## 15–25 minutes: run the same isolated upgrade gate

For two standalone pack directories:

```bash
npm run eval:pack-upgrade -- --baseline-dir ./my-pack-v1 --candidate-dir ./my-pack-v2 --dataset ./cases.json --provider external --repeat 3 --output artifacts/pack-upgrade.json
```

For native Codex, export the three gateway variables and all three model prices, then use `--provider native`:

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

Each trial gets a fresh account, workspace, and session. Reports bind dataset, input, output, and artifact hashes. `pack-upgrade` fails on accuracy, L1 coverage, or pass^k regression and when complete latency/cost evidence is unavailable. `eval:compare` additionally writes multi-turn retention and explicit `pass^k` versus `pass@k` summaries.

## 25–30 minutes: read evidence and choose the next loop

1. Open the JSON and adjacent Markdown report; check `provider`, source, dataset hash, and per-case failures before aggregate rates.
2. Fix deterministic failures first. Add only assertions that fail on the original badcase and pass on a corrected answer.
3. If external usage is absent, L1 can still run but four-dimension Pareto remains unavailable. Return complete `{inputTokens,outputTokens,estimatedCost,currency}` for priced comparisons.
4. Treat `replay` output as protocol evidence. It normally lacks priced cost and cannot establish live quality or independent stability.
5. Optimize only after train/validation/holdout splits exist; use [chapter 5](../playbook/05-l3-multi-turn-revise-pass-k-and-skill-optimizer.md). Add a calibrated L2 judge only with [chapter 4](../playbook/04-l2-binary-judge-and-rogan-gladen-calibration.md) evidence.

The detailed transport reference is [Connect an existing agent](external-agent.md), and all rollout follow-up is in [chapter 6](../playbook/06-lightweight-rollout-and-ab.md). Keep credentials in the parent environment, never in packs, datasets, reports, or trace payloads.
