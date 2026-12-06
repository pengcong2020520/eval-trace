# 3. L1 code gates, Red→Green TDD, and mutation meta-evaluation

Goal: make every deterministic failure executable, prove each new assertion catches its badcase, and test the checker itself. Implementations: `app/eval/doc-checks.mjs`, `app/eval/tdd-verify.mjs`, and `app/eval/meta-eval.mjs`.

## Put deterministic contracts before model judging

An L1 case supplies `expectedStatus` plus executable skill, literal text, timing, artifact-count, or `checks[]` rules. Unknown or malformed rules fail closed. For document agents, zero-dependency checks cover:

| Type | Deterministic question |
| --- | --- |
| `regexInclude` | Are all—or any—required patterns present? |
| `regexExclude` | Are forbidden claims and redline phrases absent? |
| `lengthRange` | Is effective mixed Chinese/English length within bounds? |
| `headings` | Are heading counts and required sections present outside code fences? |
| `urlsFromInputs` | Does every external output URL occur in attachments or explicit allowed URLs? |
| `markdownStructure` | Does the document start correctly and avoid empty headings, empty sections, or unclosed fences? |

`target:"document"` selects the last Markdown/text artifact, falling back to other artifacts; `target:"all"` includes artifact content and reply text. Defaults differ by check, so read the [artifact contract](../reference/evaluation-artifacts.md#deterministic-document-checks-checks) before writing rules. Length strips Markdown syntax, fence lines, link URLs, and whitespace rather than counting raw bytes.

Run the free local gates:

```bash
npm run eval:offline
npm run eval:meta
```

Reports go to ignored `artifacts/`. Their `modelApiCalls:0` and handwritten fixture provenance mean they test the harness, not live model quality.

## Verify a regression assertion Red→Green

After saving an L1 annotation, call the administrator endpoint:

```text
POST /admin/cases/verify-tdd
{"caseId":"case-id","candidateOutput":"optional corrected candidate"}
```

`verifyCaseRedGreen()` evaluates two directions:

1. **Red:** the assertion must fail on the originating failed output and tools. If it passes, `ASSERTION_TOO_WEAK_PASSED_ON_BADCASE` rejects it.
2. **Green:** it must pass on `candidateOutput`, or the case's `correctedOutput` when omitted. Otherwise `ASSERTION_REJECTED_CORRECTED_OUTPUT` rejects it.

Success persists `tdd_status:"verified_red_green"`; failure persists `failed_tdd`. Calibration/L2 cases are unsupported. For a `mustReadSkill` assertion, Green can synthesize the missing completed `skill_read` observation only when no explicit corrected tools were supplied; this models the required fix rather than claiming the original agent called it.

Do not weaken an assertion merely to make Red pass, and do not edit the badcase into a different example. Fix the rule or the corrected answer, then rerun verification.

## Mutation-test the evaluator

A green suite can hide a checker that accepts everything. `npm run eval:meta` first requires all valid baseline documents to pass, then mutates them and requires the expected check ID and type to fail.

The shipped deterministic mutations cover short/long length, missing sections and headings, headings hidden in fences, fabricated URLs including CJK-adjacent links, missing facts, forbidden redlines, missing heading starts, unclosed fences, and empty sections. The overall gate passes only with **100% baseline acceptance and 100% expected-mutant detection**.

When adding a rule:

1. Add at least one valid baseline that should survive.
2. Add a minimal mutant that violates exactly the intended behavior.
3. Assert the specific check, not just any failure; an unrelated parser error is not detection.
4. Run `npm run eval:meta` and inspect escaped mutants before trusting new L1 results.

Once deterministic contracts are stable, measure the residual semantic judge in [chapter 4](04-l2-binary-judge-and-rogan-gladen-calibration.md).
