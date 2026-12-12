const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dateRange } = require('./dates');
const { newReport } = require('./extract');
const { saveRun } = require('./output');

async function run(options, { launch, strategies, outputDir = path.join(__dirname, '../output') }) {
  const source = options.source.toLowerCase();
  if (!Object.hasOwn(strategies, source)) throw new Error('Unsupported source: ' + source);
  const range = dateRange(options.start_date, options.end_date);
  const started = new Date();
  let browser;
  let reviews = [];
  let report = newReport();
  try {
    browser = await launch();
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
      timezoneId: 'America/New_York'
    });
    const page = await context.newPage();
    ({ reviews, report } = await strategies[source](page, options.company, range));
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

  const product = options.company.split(/[?#]/)[0].split('/').filter(Boolean).pop() || 'product';
  Object.assign(report, {
    runId: randomUUID(), source, product,
    startDate: options.start_date, endDate: options.end_date,
    startedAt: started.toISOString(), durationMs: Date.now() - started
  });
  const complete = ['SUCCESS', 'NO_MATCHING_REVIEWS'].includes(report.status);
  const paths = saveRun(outputDir, report, complete || reviews.length ? reviews : null);
  return { ...paths, report, exitCode: complete && !report.cleanupError ? 0 : 1 };
}

module.exports = { run };
