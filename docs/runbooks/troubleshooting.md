# Troubleshoot the local replay workbench

This page is for operators resolving an observed local error.

## Replay tape missing

The request differs from the supplied fixture catalogue or a tape file is absent. Restore the prefilled scenario and rerun the offline gate. Do not substitute a canned success for a missing fixture.

## Task needs review or fails

Inspect the task's checks and error field. A response without a valid completed event must fail. Confirm only a waiting task; do not turn a failed provider result into an output artifact.

## Another user's session is missing

A 404 is the intentional ownership boundary. Sign in as the owner of that session. Ordinary users cannot inspect the reviewer queue.

## Browser tests cannot launch

Install the locked test tools and Chromium:

```bash
npm ci
npx playwright install chromium
```

## Service restarted mid-task

An interrupted execution becomes `unconfirmed` rather than completed. Inspect the workspace before retrying; the application must not infer success from a partial file.

## Documentation gate reports a stale translation

Update the Chinese mirror from the English source and refresh its source SHA-256 comment. The gate verifies structure and baseline as well as links and commands.
