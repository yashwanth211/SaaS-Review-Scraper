# Working on SaaS Review Scraper

## Start here

1. Read [STATUS.md](STATUS.md) for the last handoff. Verify the active branch, local changes and relevant GitHub diff before relying on it. A workspace copy may differ from `main`.
2. Pick the relevant row below. Read the matching test and implementation first. Use the [README](README.md) for setup, CLI examples and acceptance criteria.

| Change | Start in `src/` | Tests in `test/` |
| --- | --- | --- |
| Local review imports | `import.js`, `import-file.js`, `index.js` | `import.test.js` |
| CLI and run lifecycle | `index.js`, `run.js` | `cli.test.js`, `run.test.js` |
| Source selectors, pagination, access errors | `scrapers/`, `extract.js` | `extraction.test.js` |
| Dates and incremental coverage | `dates.js`, `window.js` | `dates.test.js`, `ingestion.test.js` |
| Validation and corrections | `quality.js`, `quarantine.js`, `reprocess.js` | `quality.test.js` |
| Identity, SQLite and exports | `identity.js`, `store.js`, `output.js` | `ingestion.test.js`, `run.test.js` |
| Review history and migration | `history.js`, `store.js` | `history.test.js` |
| Offline analytics | `analytics.js`, `index.js` | `analytics.test.js` |
| Company review workflow and source configuration | `workflow.js`, `source-config.js`, `index.js`, `analytics.js` | `workflow.test.js` |

## Make a change

- For behavior changes, define the requirement and acceptance examples first. Add a failing test, verify the failure, implement the smallest fix, then refactor. Keep source-specific logic in adapters and shared rules independently testable.
- Use Node.js 24+. Run a focused test such as `node --test test/ingestion.test.js`, then `npm test` for code changes. For docs alone, check links, paths and claims against the target branch.
- Keep tests offline and databases disposable. Only run authorized live collection. Report live checks separately from fixture results.
- Route analytics before ingestion. Explicit company analytics refreshes authorized configured sources unless `--offline` is supplied. Plain analytics and offline analytics remain read-only. Validate the entire configuration before writes or browser launch, and reject ingestion and validation flags in analytics. Keep the analytics reader read-only.
- Keep source configuration and workflow orchestration separate from the adapter registry. Use ordinary Playwright only for authorized web sources. G2 web collection remains on hold.
- Obtain explicit permission to “take control of your laptop” before any desktop or browser control.
- Preserve replay safety. Keep ambiguous reviews distinct, quarantine invalid cards, and never advance a checkpoint on partial results. Test rollback when changing persistence.

## Keep handoffs small

- Do simple work directly. When delegation is authorized and useful, give each agent a narrow task, file ownership and a specific check. Share findings instead of full logs. The lead reviews integration.
- Use focused branch commits. Merge to `main` only with explicit approval for that merge. Keep generated exports, databases and secrets out of Git.
- When work changes hands, refresh [STATUS.md](STATUS.md). Replace stale details with the verified revision, remaining work, checks and next action. Keep durable behavior in the README.
