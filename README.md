# SaaS Review Scraper

[Current work](STATUS.md) · [Contributor and agent guide](AGENTS.md)

SaaS Review Scraper is a modular CLI tool designed to extract customer reviews from major SaaS platforms like **G2**, **Capterra**, and **TrustRadius**.
I built this project to demonstrate a robust approach to web scraping, focusing on modular architecture and reliable data extraction.

## Design & Architecture

The core of the application is built using **Node.js** and **Playwright**. I structured the codebase using the **Strategy Design Pattern** to handle the differences between platforms.
Since every site (G2, Capterra, etc.) has a completely different DOM structure and security mechanism, keeping the logic separated in the `src/scrapers/` folder makes the tool easy to maintain and extend. 
The adapter registry is separate from workflow orchestration. Adding a source requires registering its adapter in the registry. Shared traversal and ingestion logic remain in their existing modules.

## How to Run

### Installation
Use Node.js 24 or later for built-in SQLite. Run `npm ci` and `npx playwright install chromium`.
Only run the browser against sources that have authorized automated collection.
Run `npm test` for offline regression tests.

The tool is controlled entirely via the command line. Specify a company and source. Full loads also require a date range.

Example commands for authorized use

```sh
node src/index.js --company slack --source g2 --start_date 2025-01-01 --end_date 2025-12-31
node src/index.js --company "https://www.capterra.in/software/135003/slack" --source capterra --start_date 2025-01-01 --end_date 2025-12-31
node src/index.js --company slack --source trustradius --start_date 2025-01-01 --end_date 2025-12-31
```

## Incremental ingestion

Start with a full load for each product and source. Existing commands default to `--mode full`. An incremental run without a successful baseline stops before browser launch and explains how to create one.

```sh
node src/index.js --company slack --source trustradius --mode full --start_date 2025-01-01 --end_date 2025-12-31
node src/index.js --company slack --source trustradius --mode incremental
```

- Full runs scan the requested dates and upsert matching reviews. They never clear existing rows.
- Incremental runs derive both dates from the previous checkpoint and today's UTC date. They revisit the checkpoint day and the preceding seven calendar days. Omit both date flags in this mode. Sites may still require all pages to be read. Use a full backfill for older edits and late arrivals.
- The local database in `output/reviews.sqlite` has five tables. `review_history` stores historical versions, `reviews` stores the latest version, `ingestion_runs` records run statistics and `ingestion_checkpoints` tracks successful coverage per source and product. `review_quarantine` stores rejected cards and tracks corrections. Keep this file between runs. Existing JSON files are not imported automatically.
- Prefer a native review ID when provided by a card. Otherwise use a fingerprint of the reviewer and publication day. For anonymous cards, use the title as an extra discriminator, or the body if no useful title exists. Fallback identity is approximate. If the same fallback key has different titles or descriptions, keep both observations under separate IDs and list the ambiguous group in `identityConflicts` in the run report. This applies within a batch and across runs. A genuine text edit without a native ID can appear as another review. Check flagged groups before aggregating.
- An independent content hash detects edits. For native IDs, edits still update one row. For fallback IDs, matching title and body text (ignoring extra whitespace) identify the same observation, so rating-only changes update that row. Repeated observations within a batch use the last value. Two authors with the same display name, date and identical text remain indistinguishable without a stable source ID. Each JSON snapshot contains one copy per identity, including unchanged reviews. The report counts every valid card exactly once across `inserted`, `updated` and `skipped`. Skips include duplicates and unchanged rows.
- Complete runs, including verified empty ranges, can advance a checkpoint through the requested end date, capped at today. A backfill cannot move it backward or jump over a gap. Partial runs keep usable records but never advance the checkpoint. Retrying is safe.

### Acceptance checks

| Scenario | Expected result |
| --- | --- |
| Load 100, replay 100, then add 10 | 100 inserts, then 100 skips, then 10 inserts and 100 skips |
| Rating changes for an existing identity | One update and no extra row |
| Same review on two pages | One stored row and one snapshot entry |
| Same fallback key with two distinct texts | Two stored rows, two snapshot entries when both are present and one flagged group |
| Reverse the order and replay | Same IDs and two skips |
| Rerun a window where a previous version lost a review | Keep the existing row and add the missing text when the source returns it again |
| Same ID on a different source or product | Separate rows and checkpoints |
| Failed or partial run followed by retry | Checkpoint holds until success, no duplicate rows |
| Review published during the overlap arrives late | Captured on the next incremental run |

## Review history

Keep a Type 2 history in `review_history` while preserving the existing current views. No new CLI options are needed.

- Key each version by `source`, `product`, `review_id` and 1-based `version`. Store a full typed snapshot of the `clean_reviews` columns, including `rating_normalized` and `last_changed_run`.
- Use inclusive `valid_from` and exclusive `valid_to` as UTC ISO timestamps with milliseconds. The current version has `valid_to` NULL and `is_current` 1. Closed versions have `is_current` 0.
- Use the run observation time for each change. If it ties or precedes the previous boundary, use that boundary plus 1 ms.
- On first open, backfill valid existing rows with the last changed run's `started_at` when available, otherwise the migration time. Older versions cannot be reconstructed.
- Create versions only for inserted or changed valid rows, including successful corrections and valid rows from partial runs. Replays, invalid rows and failed exports create no versions. Fallback IDs follow the existing ambiguity rules.

### Acceptance checks

| Scenario | Expected result |
| --- | --- |
| Insert, edit, replay | Versions 1 and 2 remain, with one current row |
| Tied or regressing observation time | New boundary is 1 ms after the previous boundary |
| First open on an existing database | One version per valid row, using the run start or migration time |
| Correction or partial run with valid changes | Versions are recorded for committed changes |
| Invalid row or failed export | No version is added |

Query the state at a UTC instant using the same timestamp format as the stored boundaries.

~~~sql
SELECT *
FROM review_history
WHERE valid_from <= '2025-06-01T12:00:00.000Z'
  AND (valid_to IS NULL OR valid_to > '2025-06-01T12:00:00.000Z')
  AND source = 'g2' AND product = 'slack'
ORDER BY review_id;
~~~

## Review data quality

Validate each in-range card before deduplication. Keep dates as ISO calendar days and trim text fields. A valid review needs a real publication day no later than today (UTC) and a nonempty description. The run supplies the source and product. Conflicting source or product labels are invalid.

- Preserve the original rating string and derive numeric `ratingValue`, `ratingMax` and `ratingNormalized` (0–100, two decimal places). Capterra and G2 use five points, TrustRadius ten. Both 4/5 and 8/10 yield 80. Missing or N/A ratings have null numeric values. Reject malformed ratings, wrong scales and out-of-bounds values.
- Use `--require-rating` to reject unrated reviews and `--min-description-length 20` to require at least 20 characters. The default minimum is one. Reprocessing applies the original rules.
- Store invalid cards in `review_quarantine` with their original payload, source, product, run and reason codes. Keep any available fields on extraction errors. A run with rejects returns a nonzero exit code and keeps the prior checkpoint. Valid rows still load.
- The pass rate is the percentage of validated cards that passed before deduplication. An empty denominator gives null. The reconciliation difference is discovered minus out-of-range, quarantined, inserted, updated and skipped counts. Any nonzero difference prevents checkpoint advancement.
- A correction must pass validation and upsert once. Keep the rejection for audit, link its resolution to a new run, and leave the source checkpoint unchanged. Retrying a resolved ID is a no-op. A failed export must roll back the correction.

### Inspect and correct rejected reviews

The first run upgrades the existing SQLite file in place. Back up the file before starting. Legacy records stay in `reviews`, including any invalid rows flagged with `quality_valid = 0`. Use `clean_reviews` for analytics. An upgrade checks the legacy rows once against the default rules. Subsequent runs apply the selected rules to incoming cards.

```sql
SELECT source, product, COUNT(*) AS reviews, AVG(rating_normalized) AS mean_score
FROM clean_reviews GROUP BY source, product;

SELECT id, source, product, run_id, reasons_json, raw_json
FROM review_quarantine WHERE resolved_run_id IS NULL ORDER BY id;
```

If ID 7 has a malformed rating, verify the original score and put the corrected fields in a local JSON file. For example, for a four-star Capterra review, save `{"rating":"4/5"}` in `output/correction.json`.

```sh
node src/index.js --reprocess 7 --correction output/correction.json
```

This runs offline. Editable fields are `date`, `title`, `description`, `reviewer` and `rating`. Use the original source and product. The command keeps the raw payload and reasons, records the correction run ID and returns success on replay. Corrections may update an existing review, so check the current version before applying one. An unsuccessful correction leaves the entry open. Run the original window again to advance its checkpoint after fixing source problems.

A repeated bad card produces a separate rejection per occurrence. Exceptions during extraction can leave only a partial payload. The current G2 adapter does not extract ratings, so requiring a rating will quarantine its cards.

## Local review imports

Import an explicitly authorized local file without launching a browser.

```sh
node src/index.js --import reviews.csv --company slack --source trustradius
```

Use a UTF-8 `.csv` or `.json` file (extensions are case insensitive; a BOM is allowed). JSON must be an array of records. CSV requires unique, canonical header names in any order. Required columns are `date` and `description`. Optional columns are `sourceReviewId`, `title`, `reviewer`, `rating`, `source` and `product`. CSV supports escaped quotes, quoted commas and newlines, and LF or CRLF. Blank records are skipped and blank optional values become null. Header-only CSV and `[]` are valid empty imports.

Dates must be ISO calendar days and ratings must be strings on the source's scale. Use `g2`, `capterra` or `trustradius` as the source. Populated source and product fields must match the target. Unknown JSON fields are ignored by validation. Invalid records, including invalid types, are quarantined.

Import mode supports the validation flags above. Omit date, mode and reprocess flags. Imports use the same validation, storage and export transaction as other ingestion runs. Identical replays skip records, and changes to native reviews retain history. Imports never advance source checkpoints. Existing files are never imported automatically.

Reports include the input basename as `inputFile` and the SHA-256 of the raw bytes as `inputSha256`. The date window uses the minimum and maximum observed trimmed ISO dates, or the UTC run day when none are available.

| Scenario | Expected result |
| --- | --- |
| Valid or empty import | Exit 0 |
| Invalid records alongside valid records | Quarantine invalid records, retain valid records, exit 1 |
| Identical replay or changed native review | Skip unchanged records or retain a new history version |
| Malformed CSV quoting, headers or field counts | Fail before opening the database, write no output |
| Any import | Leave source checkpoints unchanged |

## Extraction requirements

- Accept real calendar dates in `YYYY-MM-DD` format. Include both endpoints using the review's published calendar date, even for timestamps with offsets.
- Check every card on every available page, including reviews listed after an older review. Follow the first visible, enabled Next control and end pagination when none is available. Count missing or invalid dates separately and never substitute today's date.
- Report the run status, pages processed, cards discovered, reviews saved, out-of-range cards, invalid dates and extraction failures. The four card counts must sum to the number discovered on completed pages.
- Return exit code 0 for success or a verified empty range. A missing review container, HTTP error, timeout or failed extraction must produce a nonzero exit code. Stop on access denial. Never wait indefinitely for user input.
- Keep the reviews JSON array separate from its run report. Preserve good records on partial runs and keep earlier runs intact. A failed run without usable data should write only a report.

## Reading a run report

The CLI prints the report and writes it under `output/`. Each filename includes the product, source, UTC run date and a unique run ID. The review array uses `.json` and its companion report uses `.report.json`.

| Status | Meaning | Review file |
| --- | --- | --- |
| `SUCCESS` | All discovered cards were processed and some matched | Matching reviews |
| `NO_MATCHING_REVIEWS` | All discovered cards were outside the date range | Empty array |
| `PARTIAL_SUCCESS` | Some reviews were collected before a failure or some cards were invalid | Usable reviews |
| `ACCESS_DENIED` | Initial navigation returned HTTP 401 or 403 | None |
| `HTTP_ERROR` | Initial navigation returned another HTTP error | None |
| `TIMEOUT` | An operation timed out before any usable data was collected | None |
| `FAILED` | No usable data was collected and an error occurred | None |

Check `reason`, `message`, `httpStatus` and `firstCardError` when present. A timeout alone cannot identify a CAPTCHA. A browser cleanup error also makes the exit code nonzero.

For example, if a page contains five reviews and only two qualify, the counters might look like this.

```json
{
  "pages": 1,
  "discovered": 5,
  "extracted": 2,
  "outOfRange": 2,
  "invalidDates": 1,
  "failed": 0,
  "received": 3,
  "valid": 2,
  "quarantined": 1,
  "qualityPassRate": 66.67,
  "inserted": 2,
  "updated": 0,
  "skipped": 0,
  "reconciliationDifference": 0,
  "status": "PARTIAL_SUCCESS"
}
```

## Code layout

- `src/index.js` parses CLI options and routes commands.
- `src/workflow.js` coordinates company refreshes and analytics. `src/source-config.js` validates the authorized source configuration.
- `src/run.js` validates input, controls the browser lifecycle and selects the exit code.
- `src/scrapers/` defines each site's selectors and review fields.
- `src/extract.js` handles page traversal, classification and counters.
- `src/dates.js` parses publication dates and defines inclusive ranges.
- `src/quality.js` enforces the schema and computes validation metrics.
- `src/quarantine.js` migrates previous databases and manages rejection records.
- `src/reprocess.js` handles offline corrections.
- `src/import.js` and `src/import-file.js` handle local import runs and file parsing.
- `src/history.js` manages review history and its initial backfill.
- `src/store.js` commits reviews, run history, quarantine changes and checkpoints together.
- `src/output.js` writes data and reports without overwriting previous runs.
- `test/` exercises the adapters with simulated pages and uses temporary directories for file tests. The tests do not verify current website access or live selectors.

## Offline analytics

```sh
node src/index.js --analytics
node src/index.js --analytics --offline --company slack --source trustradius
```

Plain analytics without a company and analytics with --offline read the initialized `output/reviews.sqlite` offline and writes one JSON object to stdout. Company and source filters are independently optional. Company uses the same product normalization as ingestion, and sources are `g2`, `capterra` and `trustradius`. Do not combine analytics with dates, mode, import, reprocessing, correction or validation flags. A missing or uninitialized database produces a clear error. An initialized database with no matching reviews is valid.

The command performs no migrations, writes, browser launches, live scraping or checkpoint updates. Current metrics use only `clean_reviews`, excluding invalid and older versions.

### JSON contract

- `filters` contains `product` and `source`, with null for omitted filters.
- `summary` contains `reviewCount`, `ratedCount`, `unratedCount` and `averageScore`. Scores are normalized to 0–100 and averages are rounded to two decimals. The average is null without ratings.
- `monthly` contains `month` (publication YYYY-MM) and the same metrics. `byProduct`, `bySource` and `byProductSource` contain their corresponding keys and metrics.
- Arrays are sorted by their keys ascending. Months without reviews are omitted.
- `ratingDistribution` contains `{maxScore,count}` for upper bounds 20, 40, 60, 80 and 100. Each bin excludes its lower bound except the first includes zero. Fractional scores are included and missing ratings stay outside the bins.
- `history` contains `edits`, `ratingChanges`, `increases`, `decreases` and `monthly` entries with `month`, `edits`, `ratingChanges`, `increases` and `decreases`. Each version above 1 paired with its preceding version for the same source, product and review ID counts as an edit in its `valid_from` observation month. Rating changes require two different non-null scores. Baselines and transitions involving missing ratings do not count as rating changes.

For example, two current reviews rated 4/5 and 8/10 yield `{"reviewCount":2,"ratedCount":2,"unratedCount":0,"averageScore":80}` in `summary`. Both fall in the bin with `maxScore:80`.

History begins at the first recorded observation or migration baseline. Earlier versions cannot be reconstructed. Analytics describes stored observations and does not verify live source data.

## Company review workflow

For an explicitly configured company, one command refreshes authorized sources and then analyzes the stored clean reviews.

~~~powershell
Copy-Item review-sources.example.json review-sources.json
node src/index.js --analytics --company slack
node src/index.js --analytics --company slack --source trustradius
~~~

The example uses three **fictional** reviews in `examples/slack-synthetic.csv`. Copying the example creates a local configuration. Edit it only for sources you have permission to use. The real `review-sources.json` is ignored by Git. Paths in a file entry are relative to the configuration file directory. To use another configuration for a company refresh, supply `--config <path>`. The default is `review-sources.json` in the current working directory.

The configuration has a `companies` object keyed by normalized product name. Each value is an array with one entry per source. Supported source names are `g2`, `capterra` and `trustradius`. Every entry must explicitly set `authorized` to true. The example file entry uses `kind: "file"` and a local CSV or JSON path. A web entry uses `kind: "web"`, an exact HTTPS product `target` on the matching Capterra or TrustRadius host, and an ISO calendar `startDate`. Confirm the target and permission before enabling collection. G2 web collection remains on hold. Authorized G2 files are supported.

Web collection uses ordinary Playwright and stops on access denial. The first run covers the configured start date through the current UTC day. After a successful baseline, subsequent runs use the existing incremental checkpoint and overlap. Partial runs do not advance checkpoints. File imports never advance web checkpoints. No live collection was verified for this workflow.

The flow is configuration validation → selected source refreshes → clean stored reviews → analytics. Configuration and selection errors stop before writes or browser launch. `--source` selects a configured source for the company. Use `--analytics --offline` to query existing data without loading configuration or refreshing. Plain `--analytics` without a company is also read-only. Date, ingestion and validation flags are rejected in analytics mode.

Company refresh returns one JSON object with `product`, `status`, `sourceResults`, `analyticsSources` and `analytics`. Each source result includes `source`, `kind` and `status`, with `report`, `reportPath`, `dataPath` or `error` when available. Source results describe the current refresh. Analytics includes accumulated valid current records for usable refreshed sources, including records from earlier runs. Complete sources, including verified empty results, and partial sources with valid records are usable. Failed and unconfigured sources are excluded. Analytics is null when no source is usable.

| Acceptance scenario | Expected result |
| --- | --- |
| All selected sources complete, including verified empty | `SUCCESS`, exit 0 |
| At least one usable source and at least one failure or partial result | `PARTIAL_SUCCESS`, exit 1 |
| No usable source | `FAILED`, exit 1, analytics null |
| Missing configuration, unknown company or invalid configuration | Fail before writes or browser launch |
| Offline or no-company analytics | No writes, browser launch or checkpoint updates |
| Repeat a file or successful web refresh | Deduplicate stored reviews; web resumes from its checkpoint |
