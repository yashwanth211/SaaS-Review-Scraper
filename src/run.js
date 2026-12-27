const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { newReport } = require('./extract');
const { saveRun } = require('./output');
const { productKey } = require('./identity');
const { planWindow } = require('./window');
const { assess, rulesFor } = require('./quality');
const { openStore } = require('./store');

async function extract(launch, scrape, company, range) {
  let browser;
  let reviews = [];
  let rejected = [];
  let report = newReport();
  try {
    browser = await launch();
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
      timezoneId: 'America/New_York'
    });
    const page = await context.newPage();
    ({ reviews, report, rejected = [] } = await scrape(page, company, range));
  } catch (error) {
    report.status = error.name === 'TimeoutError' ? 'TIMEOUT' : 'FAILED';
    report.message = error.message;
  } finally {
    try {
      await browser?.close();
    } catch (error) {
      report.cleanupError = error.message;
    }
  }
  return { reviews, report, rejected };
}

async function run(options, {
  launch, strategies, outputDir = path.join(__dirname, '../output'),
  dbPath = path.join(outputDir, 'reviews.sqlite'), now = () => new Date(),
  connect = openStore, save = saveRun, autoWindow = false
}) {
  const rules = rulesFor(options);
  const source = options.source.toLowerCase();
  if (!Object.hasOwn(strategies, source)) throw new Error('Unsupported source: ' + source);
  const product = productKey(options.company);
  const started = now();
  const store = connect(dbPath);
  try {
    const startedAt = started.toISOString();
    const previous = store.checkpoint(source, product);
    const today = startedAt.slice(0, 10);
    let windowOptions = options;
    if (autoWindow) {
      windowOptions = previous ? { mode: 'incremental' } : { start_date: options.start_date, end_date: today };
    }
    const { mode, startDate, endDate, range } = planWindow(windowOptions, previous, today);
    const { reviews, report, rejected } = await extract(launch, strategies[source], options.company, range);
    Object.assign(report, {
      runId: randomUUID(), rules, source, product, mode, startDate, endDate,
      startedAt, durationMs: now() - started
    });
    const batch = assess(reviews, rejected, report);
    const success = ['SUCCESS', 'NO_MATCHING_REVIEWS'].includes(report.status);
    const complete = success && !report.cleanupError;
    const paths = store.ingest(batch, report, complete, unique =>
      save(outputDir, report, success || unique.length ? unique : null)
    );
    return { ...paths, report, exitCode: complete ? 0 : 1 };
  } finally {
    store.close();
  }
}

module.exports = { run };
