# SaaS Review Scraper

SaaS Review Scraper is a modular CLI tool designed to extract customer reviews from major SaaS platforms like **G2**, **Capterra**, and **TrustRadius**.
I built this project to demonstrate a robust approach to web scraping, focusing on modular architecture and reliable data extraction.

## Design & Architecture

The core of the application is built using **Node.js** and **Playwright**. I structured the codebase using the **Strategy Design Pattern** to handle the differences between platforms.
Since every site (G2, Capterra, etc.) has a completely different DOM structure and security mechanism, keeping the logic separated in the `src/scrapers/` folder makes the tool easy to maintain and extend. 
If we needed to add a new source later, we wouldn't need to touch the main execution logic.

## How to Run

### Installation
Use Node.js 20 or later. Run `npm ci` and `npx playwright install chromium`.
Only run the browser against sources that have authorized automated collection.
Run `npm test` for offline regression tests.

The tool is controlled entirely via the command line. You need to specify the company, the source, and the date range you are interested in.

Example commands for authorized use

```sh
node src/index.js --company slack --source g2 --start_date 2025-01-01 --end_date 2025-12-31
node src/index.js --company "https://www.capterra.in/software/135003/slack" --source capterra --start_date 2025-01-01 --end_date 2025-12-31
node src/index.js --company slack --source trustradius --start_date 2025-01-01 --end_date 2025-12-31
```

## Extraction requirements

- Accept real calendar dates in `YYYY-MM-DD` format. Include both endpoints using the review's published calendar date, even for timestamps with offsets.
- Check every card on every available page, including reviews listed after an older review. Count missing or invalid dates separately and never substitute today's date.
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
  "status": "PARTIAL_SUCCESS"
}
```

## Code layout

- `src/index.js` parses CLI options and registers the browser and source strategies.
- `src/run.js` validates input, controls the browser lifecycle and selects the exit code.
- `src/scrapers/` defines each site's selectors and review fields.
- `src/extract.js` handles page traversal, classification and counters.
- `src/dates.js` parses publication dates and defines inclusive ranges.
- `src/output.js` writes data and reports without overwriting previous runs.
- `test/` exercises the adapters with simulated pages and uses temporary directories for file tests. The tests do not verify current website access or live selectors.
