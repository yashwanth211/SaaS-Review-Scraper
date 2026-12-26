const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openStore } = require('./store');
const { assess } = require('./quality');
const { newReport } = require('./extract');
const { saveRun } = require('./output');

function patchReview(entry, filename) {
  const patch = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!patch || Array.isArray(patch) || typeof patch !== 'object' || !Object.keys(patch).length) {
    throw new Error('Supply a nonempty JSON object with corrected fields.');
  }
  const editable = ['date', 'title', 'description', 'reviewer', 'rating'];
  for (const key of Object.keys(patch)) {
    if (!editable.includes(key)) throw new Error('Cannot patch ' + key);
  }
  // The original run owns the product and source even if the raw labels were wrong.
  return { ...JSON.parse(entry.raw_json), ...patch, source: entry.source, product: entry.product };
}

function reprocess(options, {
  outputDir = path.join(__dirname, '../output'), dbPath = path.join(outputDir, 'reviews.sqlite'),
  connect = openStore, save = saveRun, now = () => new Date()
} = {}) {
  const id = Number(options.reprocess);
  if (!Number.isSafeInteger(id) || id <= 0 || !options.correction) {
    throw new Error('Use --reprocess <positive ID> --correction <file.json>');
  }
  const store = connect(dbPath);
  try {
    const entry = store.rejection(id);
    if (!entry) throw new Error('Unknown quarantine ID ' + id);
    if (entry.resolved_run_id) {
      return { exitCode: 0, message: 'Already resolved by run ' + entry.resolved_run_id };
    }
    const started = now();
    const raw = patchReview(entry, options.correction);
    const report = {
      ...newReport(), mode: 'reprocess', runId: randomUUID(), quarantineId: id,
      originalRunId: entry.run_id, rules: JSON.parse(entry.rules_json),
      startedAt: started.toISOString(), startDate: raw.date, endDate: raw.date,
      source: entry.source, product: entry.product, discovered: 1, extracted: 1, status: 'SUCCESS'
    };
    const batch = assess([raw], [], report);
    if (batch.quarantine.length) {
      throw new Error('Correction failed validation: ' + batch.quarantine[0].reasons.join(', '));
    }
    report.durationMs = now() - started;
    const paths = store.ingest(batch, report, false, rows => save(outputDir, report, rows), entry);
    return { ...paths, report, exitCode: 0 };
  } finally {
    store.close();
  }
}

module.exports = { reprocess };
