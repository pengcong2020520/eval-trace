# Contributing to Eval Trace

This page is for developers preparing a change for review.

Full development gates require Node.js 24, Python 3.11 or later and the locked browser tools. CI selects Python 3.11. The three-command Quickstart remains Node-only. Install the development tools, then run the same gates as CI:

```bash
npm ci
npx playwright install chromium
npm run verify
python3 -m unittest discover -s tests -p 'test_*.py'
```

Keep each PR focused on one boundary. Include the problem, resulting behavior, test evidence and remaining infrastructure requirements. After CI passes and the change is merged, rerun the mainline regression and remove the branch.

New regression cases need a stable ID, source description, prompt, and at least one executable assertion. A corrected answer is an example of an acceptable solution, not the only permitted wording. Keep train, validation and holdout examples separate by content fingerprint.

Never label handwritten replay data as captured model output. Never report fixture arithmetic as calibrated judge quality or live A/B significance. A missing sample, invalid number or unavailable external service must remain visible.

Public documents serve one reader and one question. English README is the source of truth; the Chinese mirror follows the same structure and includes the source SHA-256 baseline. Keep commands copyable, outputs separate and internal links valid. Run `npm run docs:check` after editing documentation.
