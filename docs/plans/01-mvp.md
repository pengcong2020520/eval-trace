# PR 1: A complete local feedback loop

This page is for the project owner reviewing the first delivery. It answers one question: what must work before development fans out into parallel PRs?

## The user journey

Start the application without a model key. Sign in as a demo user, submit the supplied batch-export request, and inspect the outline. Ask for a revision, confirm it, and read the generated Markdown artifact. Give negative feedback. As the reviewer, turn that feedback into an executable regression assertion. The assertion must accept the current output and reject a deliberately damaged output.

The replay server reads checked-in SSE protocol fixtures. These fixtures are handwritten examples, not captured model responses. Changing a prompt outside the fixture catalogue must fail explicitly rather than silently returning a canned answer.

## Included

- Persistent local sessions, tasks, feedback and annotations in SQLite.
- Authenticated owner isolation and administrator-only annotation access.
- A two-step workflow with a review boundary, at most ten revisions, and cancellation.
- Real workspace files: immutable uploads, separate drafts, create-only outputs and SHA-256 verification.
- A responsive browser workbench and numbered event stream.
- Strict semantic tape fingerprints, missing-tape rejection and executable L1 assertions.
- Pull-request unit, HTTP, browser, offline-evaluation, documentation and packaged-deployment gates.

## Acceptance evidence

Every command below must complete successfully before the PR is opened:

```bash
npm run verify
```

The HTTP test covers the whole feedback loop and a red/green regression. The browser test repeats the visible journey on desktop and mobile, including page refresh. Negative tests cover another user's session, a non-admin queue request, malformed model completion, input mutation and duplicate feedback.

GitHub checks must then pass on the PR commit. After merging, main receives the same checks and the local merged checkout is retested. The merged branch is deleted locally and remotely.

## Boundaries

The local demo does not claim Linux uid isolation, real model quality, a calibrated LLM judge, live Langfuse storage, PostgreSQL shard fencing or production A/B significance. Those require the later adapters and real infrastructure acceptance. Package deployment smoke verifies the distributed application archive; no production server has been selected for deployment.

## Source review

The source archive contains five design volumes and reference modules, but no runnable application, package lock or replay tapes. Seven reference module tests pass. Audit reproduced semantic fingerprint collisions, wrong-skill acceptance, invalid statistical inputs passing gates, unsafe shadow tool defaults and deep PII leaks. These observations define the subsequent work; archive claims of measured production results are not reused as project evidence.
