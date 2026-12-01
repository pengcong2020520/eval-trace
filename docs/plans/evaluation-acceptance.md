# Evaluation package acceptance

This record is for the project owner reviewing the evaluation work package. It separates implemented contracts and local evidence from external model acceptance.

## Implemented

- Validated datasets, legal pass^k counts, rubric-specific calibration and strict Pareto/regression decisions.
- Two-order binary judge requests with exact quotes, response model/revision checks and unique request receipts.
- Fixed-slot scheduling and server lease/reset admission for native trials; task-scoped usage and currency checks.
- Fifty actual application security denials, with unchanged input/task state, plus a distinct opt-in native redteam set.
- Standalone Python data validation and real DSPy compile/export gates. Static exports exclude model connection credentials.

## Local evidence

The following checks were run on 2026-12-01 against this worktree. The branch remains subject to combined regression after integration.

| Check | Observed result | Evidence type |
| --- | --- | --- |
| `npm run verify` | Exit 0 | Full local application regression |
| Node tests | 33/33 pass | 20 evaluation tests; 13 existing contracts |
| Desktop/mobile browser tests | 4/4 pass | Actual local Chrome journeys |
| Offline workflow evaluation | 3/3 pass | Handwritten protocol fixtures |
| Security boundary suite | 50/50 denied; invariants hold | Actual local HTTP/file state |
| Python tests | 5/5 pass | Data separation and failure gates |
| Python validate-only | 3/3/3 inputs; 0 model calls | Syntax/data smoke, no compilation |
| Missing live configuration | All tested commands exit 1 | Admission failure tests |

Judge transport tests use a local protocol gateway. Metadata fixtures exercise live-shaped schemas and reject false admission. Neither is a measurement of model quality or a record of human business review.

## External acceptance still required

The live HTTP runner requires the runtime package's durable lease/reset API, actual priced native usage and a trusted variant. Its handshake is tested with protocol fixtures; integration must test the actual service after both packages are merged.

No live judge, native pass^3, model prompt-injection or DSPy holdout score is claimed. Those runs need the configured model/gateway credentials, a verifiable judge response revision, reviewed calibration data and disjoint reviewed optimization datasets. A live command returns failure when any prerequisite is absent.

GitHub CI, PR creation, merge and post-merge main checks are performed by the integration owner on the final rebased commit. This local record does not claim those steps have occurred.
