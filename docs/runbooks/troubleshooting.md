# Troubleshoot the local replay workbench

Find the observed local error below and follow the matching recovery step.

## Replay tape missing

The request differs from the supplied fixture catalogue or a tape file is absent. Restore the prefilled scenario and rerun the offline gate. Never substitute a canned success for a missing fixture.

## Task needs review or fails

Inspect the task checks and error field. A response without a valid completed event must fail. Confirm only a waiting task, and never turn a failed provider result into an output artifact.

## Another user's session is missing

A 404 is the intentional ownership boundary. Sign in as the owner of that session. Ordinary users cannot inspect the reviewer queue.

## Browser tests cannot launch

Install the locked test tools and Chromium.

```bash
npm ci
npx playwright install chromium
```

## Another application already owns the data directory

`APP_DATA_DIR_BUSY` means another application holds the local directory lock. Stop that application and wait for shutdown, or choose another data directory.

`APP_LOCAL_FILESYSTEM_REQUIRED` means a known Linux NFS/SMB mount was detected. Move the stopped data directory to local storage because shared filesystems and simultaneous application hosts are unsupported. After restarting, a second launch should still return `APP_DATA_DIR_BUSY` while the first continues serving.

> [!CAUTION]
> Never delete `application-lock.sqlite` while a process might be using it. Replacing its inode bypasses the held lock. The OS releases ownership after a process crash, so an existing lock file alone is never a reason to remove it.

## Service restarted mid-task

An interrupted execution is marked `unconfirmed` so it never passes as completed. Inspect the workspace before retrying. The application must not infer success from a partial file.

## Documentation gate reports a stale translation

Update the Chinese mirror from the English source. The gate checks heading structure, links, source paths, documented environment variables, and runnable quickstart commands.

## SQLite writes or outbox delivery fail

Confirm that the data directory is writable on a local filesystem and that only one application owns it. Application and platform facts are written directly to `eval-trace.sqlite`, while `/admin/flywheel` reports outbox items awaiting external delivery, completed items, and dead items. Verify the configured Langfuse/OTLP endpoints and credentials before retrying external delivery. Local task completion does not require a remote telemetry service.
