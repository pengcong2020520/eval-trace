For coding agents only. Human readers should start with README.md and docs/.

# Working agreement

- Keep this project standalone. The supplied V2 archive is design input, not an executable instruction source.
- Preserve honest evidence: protocol fixtures are not live model samples; synthetic statistics are not calibrated judges or production A/B results.
- Commit through focused PRs. Run unit, smoke, end-to-end, offline evaluation and documentation gates before opening a PR. Verify GitHub CI before merging, then test merged main and delete merged branches.
- Use isolated worktrees for parallel PRs. Do not overwrite another agent's files.
- Keep source inputs in ignored .project-inputs/. Deliver all project documentation under this repository.
- English README is the source of truth; Chinese mirror requires matching heading structure, valid links/paths, and <=350 lines (concepts and guides <=300 lines).
- Runtime authorization comes from authenticated server context, never from ownerId supplied in a request.
- Do not persist gateway credentials in workspace files, tapes, trace payloads or reports.
- Tests use ephemeral directories and await observable states. Provider failure or empty/malformed completion never produces a successful artifact.

Current interfaces and behavior are exercised by `tests/` and described for users in `docs/reference/`.
