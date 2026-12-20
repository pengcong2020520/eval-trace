# Contributing to Eval Trace

Prepare a change that passes Eval Trace CI gates and mainline regression. This guide is for developers submitting code, regression cases, or documentation for review.

## Development setup and CI gates

Full development gates require Node.js 24, Python 3.11 or later, and the locked browser tools. CI selects Python 3.11. The three-command Quickstart remains Node-only.

Install the development tools, then run the same gates as CI.

```bash
npm ci
npx playwright install chromium
npm run verify
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Pull request workflow

1. Focus each PR on one boundary.
2. Include the problem, resulting behavior, test evidence, and remaining infrastructure requirements.
3. After CI passes and the change is merged, rerun the mainline regression and remove the branch.

## Regression cases

Each new regression case needs these items.

- Stable ID
- Source description
- Prompt
- At least one executable assertion

A corrected answer illustrates one acceptable solution. Other wordings remain permitted. Keep train, validation, and holdout examples separate by content fingerprint.

## Evidence integrity

> [!IMPORTANT]
> Never label handwritten replay data as captured model output. Never report fixture arithmetic as calibrated judge quality or live A/B significance. A missing sample, invalid number, or unavailable external service must remain visible.

## Documentation changes

Public documents serve one reader and one question. Treat the English README as the source of truth, and match its heading structure in the Chinese mirror.

Keep commands copyable, outputs separate, and internal links valid. Run `npm run docs:check` after editing documentation.
