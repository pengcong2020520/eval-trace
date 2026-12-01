# Evaluation package acceptance

This record is for the project owner reviewing the evaluation work package. It separates implemented contracts and local evidence from external model acceptance.

## Implemented

- Validated datasets, legal pass^k counts, rubric-specific calibration and strict Pareto/regression decisions.
- Two-order binary judge requests with exact quotes, response model/revision checks and unique request receipts.
- Fixed-slot scheduling and server lease/reset admission for native trials; task-scoped usage and currency checks.
- Fifty actual application security denials, with unchanged input/task state, plus a distinct opt-in native redteam set.
- Standalone Python data validation and real DSPy compile/export gates. Static exports exclude model connection credentials.

## Local evidence

The following initial checks were run on 2026-12-01. The latest integrated verification is recorded below.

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

## Integrated follow-up on 2026-12-02

The branch was safely rebased onto main `1d6ed29`, retaining the squashed native/data implementations without replaying their development commits. Full `npm run verify` passed: 77 Node tests passed, one Linux-only snapshot test was skipped on macOS, four browser tests passed, the offline gate passed 3/3, 37 documents passed their contracts, and the packaged application completed its smoke workflow.

Python discovery ran all eight validation/protocol tests on the available local interpreters (3.9.6 and 3.12.14). Core CI now explicitly provisions Python 3.11 and runs `unittest` discovery. The Node-only Quickstart also passed with only the Node executable directory on PATH.

Go compatibility tests verify the application's User-Agent, case-stable session header, strict default revision policy, explicit trusted-sidecar configuration, before/after catalog proof, drift rejection, and Node/Python digest agreement. Verified cash billing stays separate from unknown subscription allocation; ROI cost availability stays false for zero or incomplete denominators.

Two actual anonymous reads of the official Go model catalog returned the same four-field identity digest for `deepseek/deepseek-v4.1-flash-1017`. The ignored receipt is `artifacts/go-catalog-connectivity.json`, labeled `public-catalog-connectivity` with zero model calls and `calibrated: false`. This is public metadata connectivity, not judge calibration or a holdout result.

## External acceptance still required

The live HTTP runner requires the runtime package's durable lease/reset API, actual priced native usage and a trusted variant. Its handshake is tested with protocol fixtures; integration must test the actual service after both packages are merged.

No live judge calibration, native pass^3, model prompt-injection or DSPy holdout score is claimed. Those runs need configured model/gateway credentials, response-revision or explicitly catalog-attested identity evidence, actual human calibration labels and disjoint reviewed optimization datasets. A live command returns failure when any prerequisite is absent. Public catalog identity does not establish model quality or a physical weights fingerprint.

GitHub CI, PR creation, merge and post-merge main checks are performed by the integration owner on the final rebased commit. This local record does not claim those steps have occurred.
