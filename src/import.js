const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validDate } = require('./dates');
const { newReport } = require('./extract');
const { productKey } = require('./identity');
const { readImportFile } = require('./import-file');
const { saveRun } = require('./output');
const { assess, rulesFor } = require('./quality');
const { openStore } = require('./store');

function observedRange(reviews, today) {
  let startDate;
  let endDate;
  for (const review of reviews) {
    const date = typeof review?.date === 'string' ? review.date.trim() : null;
    if (!validDate(date)) continue;
    if (!startDate || date < startDate) startDate = date;
    if (!endDate || date > endDate) endDate = date;
  }
  return { startDate: startDate ?? today, endDate: endDate ?? today };
}

function importReviews(options, {
  outputDir = path.join(__dirname, '../output'), dbPath = path.join(outputDir, 'reviews.sqlite'),
  connect = openStore, save = saveRun, now = () => new Date()
} = {}) {
  const { source } = options;
  const rules = rulesFor(options);
  const product = productKey(options.company);
  const started = now();
  const startedAt = started.toISOString();
  const { reviews, inputFile, inputSha256 } = readImportFile(options.import);
  const report = {
    ...newReport(), ...observedRange(reviews, startedAt.slice(0, 10)),
    mode: 'import', runId: randomUUID(), rules, source, product, startedAt,
    inputFile, inputSha256, discovered: reviews.length, extracted: reviews.length,
    status: reviews.length ? 'SUCCESS' : 'NO_MATCHING_REVIEWS'
  };
  const batch = assess(reviews, [], report);
  report.durationMs = now() - started;
  const success = ['SUCCESS', 'NO_MATCHING_REVIEWS'].includes(report.status);
  const store = connect(dbPath);
  try {
    const paths = store.ingest(batch, report, false, unique =>
      save(outputDir, report, success || unique.length ? unique : null)
    );
    return { ...paths, report, exitCode: success ? 0 : 1 };
  } finally {
    store.close();
  }
}

module.exports = { importReviews };
