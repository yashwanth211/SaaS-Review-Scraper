const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require('../src/index');

const good = { sourceReviewId: '1', date: '2025-08-07', description: ' Useful ', rating: '4.0/5' };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const file = path.join(outputDir, 'reviews.sqlite');
  const deps = { outputDir, now: () => new Date('2025-09-01T00:00Z'),
    launch: async () => ({ newContext: async () => ({ newPage: async () => ({}) }), close: async () => {} }) };
  function query(sql) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  function load(rows, args = [], source = 'capterra', counters = {}, extra = {}) {
    const scrape = async () => ({ reviews: rows, report: { status: rows.length ? 'SUCCESS' : 'NO_MATCHING_REVIEWS',
      extracted: rows.length, discovered: rows.length, ...counters } });
    return execute(['-c', 'slack', '--source', source, '-s', '2025-08-01', '-e', '2025-09-30', ...args],
      { ...deps, strategies: { [source]: scrape }, ...extra });
  }
  function retry(id, patch, extra = {}) {
    const correction = path.join(outputDir, 'correction.json');
    fs.writeFileSync(correction, JSON.stringify(patch));
    return execute(['--reprocess', String(id), '--correction', correction], { ...deps,
      launch: () => assert.fail('unexpected browser'), ...extra });
  }
  return { file, query, load, retry };
}

test('one typed schema across sources, preserved ratings and null for missing scores', async t => {
  const { load, query } = fixture(t);
  for (const [source, rating, value, max] of [['capterra','4.0/5',4,5], ['trustradius','8/10',8,10], ['g2',undefined,null,null]]) {
    const result = await load([{ ...good, rating }], [], source);
    const [row] = read(result.dataPath);
    assert.equal(row.description, 'Useful');
    assert.deepEqual([row.rating, row.ratingValue, row.ratingMax, row.ratingNormalized],
      [rating ?? null, value, max, value === null ? null : 80]);
    assert.equal(result.report.qualityPassRate, 100);
  }
  assert.deepEqual(query('SELECT rating_normalized FROM clean_reviews ORDER BY source').map(r => r.rating_normalized), [80,null,80]);
});

test('validate before deduplication, keep raw failures, and reconcile all cards', async t => {
  const { load, query } = fixture(t);
  const invalid = { ...good, rating: '9/5', date: '2025-02-29', description: '  ' };
  const result = await load([good, good, invalid, { ...good, rating: '8/10' },
    { ...good, rating: 'NaN/5' }, { ...good, date: '2025-09-02' },
    { ...good, source: 'G2', product: 'zoom' }, { ...good, title: 42 }],
    [], 'capterra', { discovered: 10, outOfRange: 2 });
  const r = read(result.reportPath);
  assert.equal(result.exitCode, 1);
  assert.equal(r.status, 'PARTIAL_SUCCESS');
  assert.deepEqual([r.received, r.valid, r.quarantined, r.inserted, r.skipped, r.qualityPassRate, r.reconciliationDifference],
    [8,2,6,1,1,25,0]);
  assert.equal(r.checkpointAfter, null);
  const rejected = query('SELECT * FROM review_quarantine ORDER BY id');
  assert.equal(rejected.length, 6);
  assert.deepEqual(JSON.parse(rejected[0].raw_json), invalid);
  assert.equal(rejected[0].run_id, r.runId);
  assert.equal(JSON.parse(rejected[0].reasons_json).length, 3);
  assert.equal(query('SELECT count(*) AS n FROM clean_reviews')[0].n, 1);
});

test('no denominator yields null and a reconciliation gap blocks the checkpoint', async t => {
  const { load } = fixture(t);
  const bad = await load([good], [], 'capterra', { discovered: 2 });
  assert.equal(bad.report.reconciliationDifference, 1);
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.report.checkpointAfter, null);
  const empty = await load([]);
  assert.equal(empty.report.qualityPassRate, null);
  assert.equal(empty.exitCode, 0);
});

test('reject invalid policy settings and keep optional N/A ratings nullable', async t => {
  const { load } = fixture(t);
  await assert.rejects(load([], ['--min-description-length', '0']), /positive/i);
  const result = await load([{ ...good, rating: 'N/A' }]);
  const [row] = read(result.dataPath);
  assert.equal(row.rating, 'N/A');
  assert.equal(row.ratingNormalized, null);
});

test('correct using original rules, roll back failed export and resolve exactly once', async t => {
  const { load, retry, query } = fixture(t);
  const original = await load([{ ...good, rating: null }], ['--require-rating', '--min-description-length', '10']);
  assert.equal(original.report.status, 'FAILED');
  assert.equal(original.dataPath, null);
  await assert.rejects(retry(1, { description: 'Enough characters' }), /RATING_REQUIRED/);
  await assert.rejects(retry(1, { rating: '5/5' }), /DESCRIPTION/);
  await assert.rejects(retry(1, { source: 'g2' }), /source/i);
  const patch = { rating: '5/5', description: 'Enough characters' };
  await assert.rejects(retry(1, patch, { save() { throw new Error('Disk full'); } }), /Disk full/);
  assert.equal(query('SELECT resolved_run_id FROM review_quarantine')[0].resolved_run_id, null);
  assert.equal(query('SELECT * FROM reviews').length, 0);
  const fixed = await retry(1, patch);
  assert.equal(fixed.report.inserted, 1);
  assert.equal(fixed.report.reconciliationDifference, 0);
  assert.equal((await retry(1, patch)).exitCode, 0);
  const [q] = query('SELECT * FROM review_quarantine');
  assert.equal(q.resolved_run_id, fixed.report.runId);
  assert.equal(JSON.parse(q.raw_json).rating, null);
  assert.equal(query('SELECT * FROM ingestion_runs').length, 2);
  assert.equal(query('SELECT * FROM ingestion_checkpoints').length, 0);
  assert.equal(query('SELECT rating_normalized FROM reviews')[0].rating_normalized, 100);
});

test('upgrade a pre-quality database once without losing existing data', async t => {
  const { file, load, query } = fixture(t);
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE reviews(source TEXT, product TEXT, review_id TEXT, content_hash TEXT, review_date TEXT, title TEXT, description TEXT, rating TEXT, reviewer TEXT, last_changed_run TEXT, PRIMARY KEY(source,product,review_id))");
  for (const rating of ['3/5','12/5']) db.prepare("INSERT INTO reviews VALUES ('capterra','slack',?,'hash','2025-01-01','Title','Body',?,'Sam','old')").run('native:' + rating, rating);
  db.close();
  await load([]);
  await load([]);
  assert.equal(query('SELECT * FROM reviews').length, 2);
  assert.deepEqual(query('SELECT * FROM clean_reviews').map(r => r.rating_normalized), [60]);
  assert.equal(query('SELECT * FROM review_quarantine').length, 1);
});

test('a quarantine does not hide a pagination timeout or its checkpoint impact', async t => {
  const { load } = fixture(t);
  const { report } = await load([good, { ...good, description: '' }], [], 'capterra', {
    status: 'PARTIAL_SUCCESS', reason: 'TIMEOUT', message: 'Timed out on page 2'
  });
  assert.equal(report.reason, 'TIMEOUT');
  assert.equal(report.quarantined, 1);
  assert.equal(report.checkpointAfter, null);
});

test('a malformed row cannot discard the rest of a batch', async t => {
  const { load, query } = fixture(t);
  const { report } = await load([null, good]);
  assert.equal(report.status, 'PARTIAL_SUCCESS');
  assert.equal(report.inserted, 1);
  assert.equal(report.quarantined, 1);
  assert.equal(report.reconciliationDifference, 0);
  assert.equal(query('SELECT raw_json FROM review_quarantine')[0].raw_json, 'null');
});
