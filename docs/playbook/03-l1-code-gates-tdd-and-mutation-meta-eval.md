# 3. L1 code gates, Red→Green TDD, and mutation meta-evaluation

Turn deterministic failures into runnable L1 assertions, prove each assertion catches its originating badcase before passing on a corrected answer, and verify the checker itself with mutations. Completing this chapter gives you verified `verified_red_green` cases and a mutation-tested gate suite that runs without model API calls.

Implementations live in `app/eval/doc-checks.mjs`, `app/eval/tdd-verify.mjs`, and `app/eval/meta-eval.mjs`.

## Add deterministic contracts before model judging

Each L1 case supplies `expectedStatus` along with executable skill, literal text, timing, artifact-count, or `checks[]` rules. Unknown or malformed rules fail closed.

| Type | Deterministic question |
| --- | --- |
| `regexInclude` | Are all—or any—required patterns present? |
| `regexExclude` | Are forbidden claims and redline phrases absent? |
| `lengthRange` | Is effective mixed Chinese/English length within bounds? |
| `headings` | Are heading counts and required sections present outside code fences? |
| `urlsFromInputs` | Does every external output URL occur in attachments or explicit allowed URLs? |
| `markdownStructure` | Does the document start correctly and avoid empty headings, empty sections, or unclosed fences? |

`target:"document"` selects the last Markdown or text artifact and falls back to other artifacts. `target:"all"` includes artifact content and reply text. Defaults vary by check, so verify behavior in the [artifact contract](../reference/evaluation-artifacts.md#deterministic-document-checks-checks) before authoring rules. Length checks strip Markdown syntax, fence lines, link URLs, and whitespace before counting.

Run the zero-cost local gates with the command below.

```bash
npm run eval:offline
npm run eval:meta
```

Reports land in ignored `artifacts/`. With `modelApiCalls:0` and handwritten fixture provenance, these runs test the harness itself and do not measure live model quality.

## Verify every regression assertion Red→Green

After saving an L1 annotation, invoke the administrator verification endpoint.

```text
POST /admin/cases/verify-tdd
{"caseId":"case-id","candidateOutput":"optional corrected candidate"}
```

`verifyCaseRedGreen()` checks both directions.

1. **Red** — the assertion must fail on the originating failed output and tools. Passing on the badcase rejects the check with `ASSERTION_TOO_WEAK_PASSED_ON_BADCASE`.
2. **Green** — the assertion must pass on `candidateOutput`, or on the case's `correctedOutput` when omitted. Failing there rejects the check with `ASSERTION_REJECTED_CORRECTED_OUTPUT`.

Successful checks persist `tdd_status:"verified_red_green"`. Failures persist `failed_tdd`. Calibration and L2 cases are unsupported.

For a `mustReadSkill` assertion, Green can synthesize the missing completed `skill_read` observation only when explicit corrected tools were omitted. That models the required fix without claiming the original agent made the call.

> [!IMPORTANT]
> Never weaken an assertion solely to force Red, and never rewrite the badcase into a different example. Fix the rule or the corrected answer, then rerun verification.

## Mutation-test the evaluator itself

A passing suite can mask a checker that silently accepts broken outputs. `npm run eval:meta` first confirms every valid baseline document passes, then mutates those baselines and requires the expected check ID and type to fail.

Shipped deterministic mutations cover short and long length, missing sections and headings, headings hidden inside code fences, fabricated URLs including CJK-adjacent links, missing facts, forbidden redlines, missing heading starts, unclosed fences, and empty sections. The overall gate passes only at **100% baseline acceptance and 100% expected-mutant detection**.

When adding a new rule, follow four steps.

1. Add at least one valid baseline document that should survive.
2. Add a minimal mutant that breaks only the intended rule.
3. Assert the specific check ID and type because an unrelated parser error fails to prove detection.
4. Run `npm run eval:meta` and inspect escaped mutants before trusting new L1 results.

Once deterministic contracts hold, calibrate the residual semantic judge in [chapter 4](04-l2-binary-judge-and-rogan-gladen-calibration.md).
