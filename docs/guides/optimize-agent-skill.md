# Optimize one Agent Pack skill

> **Audience**: Agent builders with reviewed evaluation cases<br>
> **Time**: Depends on provider calls and split sizes<br>
> **Prerequisites**: Node.js 24, a declarative Agent Pack, three disjoint case files, and a configured model gateway<br>
> **Result**: A compilation receipt, a unified `SKILL.md` patch and, when admitted, a new Agent Pack version

Test complete `SKILL.md` candidates inside disposable copies of the selected Agent Pack. The optimizer scores the baseline on train and val, uses train failures and passing examples to propose revisions, and chooses among candidates by val score. Only after the search does it score the winner and baseline on holdout. By default, the winner needs a holdout score of at least 0.90 and must not regress against the baseline.

## Prepare three case files

Create separate `train.json`, `val.json` and `holdout.json` files using the [evaluation case format](../reference/evaluation-artifacts.md). Each file can contain a JSON array or `{ "cases": [...] }`. Every case needs a unique `id`, a prompt and executable L1 assertions.

Use this structure as an example.

```json
[
  {
    "id": "train-001",
    "prompt": "Write a concise release note for the confirmed change.",
    "l1Assertions": {
      "expectedStatus": "completed",
      "mustReadSkill": "release-writer",
      "mustInclude": ["Release note"]
    }
  }
]
```

The three files must use different cases and inputs. The optimizer rejects a repeated ID or a repeated prompt and attachment content even when whitespace differs. Keep holdout cases private from the proposer and from any manual candidate editing.

## Run the compilation

Set `AGENT_GATEWAY_URL`, `AGENT_GATEWAY_KEY` and `CODEX_MODEL` as described in [environment configuration](../reference/env-and-config.md). For native trials, set the three model price variables in that reference as well. Then run the compilation command.

```bash
npm run eval:optimize -- --agent-dir ./packs/release-writer@1.0.0 --skill-id release-writer --train ./cases/train.json --val ./cases/val.json --holdout ./cases/holdout.json --provider native --out-dir ./compiled-packs --report artifacts/skill-optimizer.json
```

The baseline pack is not changed.

## Inspect compilation outputs

| Output | Contents and admission behavior |
| --- | --- |
| JSON receipt | Records split digests, train/val/holdout scores, every search round and the holdout gate |
| `artifacts/SKILL.md.patch` | Unified diff with paths relative to `--agent-dir` |
| `compiled-packs/<agentId>@<next-patch-version>/` | On admission, a standalone pack loadable by the catalogue loader |

A rejected candidate still leaves a receipt and patch for review, returns exit code 1, and creates no admitted pack.

## Switch providers or add an L2 judge

| Option | Behavior |
| --- | --- |
| `--provider external` | Uses the documented external agent URL or command |
| `--provider replay` | Uses handwritten protocol fixtures. A changed skill requires matching replay tapes, and those results do not measure live model quality. |
| `--rubric` and `--calibration` | Together enable an already calibrated binary L2 judge through the documented `EVAL_JUDGE_*` variables. L1 remains a hard gate, and only an explicit `pass === true` counts as an L2 pass. |
| `optimizeSkill` | Lets programmatic callers pass a deterministic proposer and trial runner for key-free unit tests |

## Next steps

- Review case schemas in the [evaluation case format](../reference/evaluation-artifacts.md).
- Verify provider and judge variables in [environment configuration](../reference/env-and-config.md).
