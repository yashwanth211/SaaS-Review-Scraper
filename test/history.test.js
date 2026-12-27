const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/run');
const { reprocess } = require('../src/reprocess');

const full = { company: 'slack', source: 'g2', start_date: '2025-01-01', end_date: '2025-01-31' };
const review = {
  sourceReviewId: '1', date: '2025-01-29', reviewer: 'Sam', title: 'Feedback',
  description: 'Easy to use', rating: '4/5'
};
const firstTime = '2025-02-03T12:00:00.000Z';
const secondTime = '2025-02-04T12:00:00.000Z';
const thirdTime = '2025-02-05T12:00:00.000Z';

function fixture(t) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const file = path.join(outputDir, 'reviews.sqlite');
  function query(sql, ...params) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare(sql).all(...params); } finally { db.close(); }
  }
  function load(reviews, time = firstTime, options = full, extra = {}) {
    const scrape = async () => ({ reviews, report: {
      status: reviews.length ? 'SUCCESS' : 'NO_MATCHING_REVIEWS', extracted: reviews.length
    } });
    return run(options, {
      outputDir, now: () => new Date(time), strategies: { g2: scrape, trustradius: scrape },
      launch: async () => ({
        newContext: async () => ({ newPage: async () => ({}) }), close: async () => {}
      }), ...extra
    });
  }
  function retry(id, patch, time, extra = {}) {
    const correction = path.join(outputDir, 'correction.json');
    fs.writeFileSync(correction, JSON.stringify(patch));
    return reprocess({ reprocess: String(id), correction }, {
      outputDir, now: () => new Date(time), ...extra
    });
  }
  const history = () => query('SELECT * FROM review_history ORDER BY source, product, review_id, version');
  return { file, query, load, retry, history };
}

test('history keeps typed snapshots of each final change, including a return to prior content', async t => {
  const { load, query, history } = fixture(t);
  const original = await load([review]);
  const key = query('PRAGMA table_info(review_history)').filter(column => column.pk).sort((a, b) => a.pk - b.pk);
  assert.deepEqual(key.map(column => column.name), ['source', 'product', 'review_id', 'version']);
  const [clean] = query('SELECT * FROM clean_reviews');
  assert.deepEqual({ ...history()[0] }, {
    ...clean, version: 1, valid_from: firstTime, valid_to: null, is_current: 1
  });

  const edited = { ...review, title: 'Revised feedback', rating: '3.5/5' };
  const duplicateBatch = [review, { ...review, rating: '2/5' }, edited];
  const change = await load(duplicateBatch, secondTime);
  await load(duplicateBatch, thirdTime);
  assert.equal(history().length, 2);
  const restored = await load([review], thirdTime);

  const rows = history();
  assert.deepEqual(rows.map(r => [r.version, r.valid_from, r.valid_to, r.is_current, r.last_changed_run]), [
    [1, firstTime, secondTime, 0, original.report.runId],
    [2, secondTime, thirdTime, 0, change.report.runId],
    [3, thirdTime, null, 1, restored.report.runId]
  ]);
  assert.deepEqual(rows.map(r => [r.title, r.rating, r.rating_value, r.rating_max, r.rating_normalized]), [
    ['Feedback', '4/5', 4, 5, 80],
    ['Revised feedback', '3.5/5', 3.5, 5, 70],
    ['Feedback', '4/5', 4, 5, 80]
  ]);
  assert.equal(rows[0].content_hash, rows[2].content_hash);
  assert.equal(query('SELECT last_changed_run FROM clean_reviews')[0].last_changed_run, restored.report.runId);

  const asOf = time => query(`
    SELECT version FROM review_history
    WHERE source = 'g2' AND product = 'slack' AND review_id = 'native:1'
      AND valid_from <= ? AND (valid_to IS NULL OR ? < valid_to)
  `, time, time).map(r => r.version);
  assert.deepEqual(asOf('2025-02-03T11:59:59.999Z'), []);
  assert.deepEqual(asOf(firstTime), [1]);
  assert.deepEqual(asOf('2025-02-04T11:59:59.999Z'), [1]);
  assert.deepEqual(asOf(secondTime), [2]);
  assert.deepEqual(asOf(thirdTime), [3]);
});

test('equal and earlier observation times advance by one millisecond within each review scope', async t => {
  const { load, history } = fixture(t);
  await load([review]);
  await load([review], firstTime, { ...full, company: 'zoom' });
  await load([{ ...review, rating: '8/10' }], firstTime, { ...full, source: 'trustradius' });
  await load([{ ...review, rating: '3/5' }]);
  await load([{ ...review, rating: '2/5' }], '2025-02-01T00:00:00.000Z');

  const bumped = '2025-02-03T12:00:00.001Z';
  const bumpedAgain = '2025-02-03T12:00:00.002Z';
  assert.deepEqual(history().map(r => [r.source, r.product, r.version, r.valid_from, r.valid_to]), [
    ['g2', 'slack', 1, firstTime, bumped],
    ['g2', 'slack', 2, bumped, bumpedAgain],
    ['g2', 'slack', 3, bumpedAgain, null],
    ['g2', 'zoom', 1, firstTime, null],
    ['trustradius', 'slack', 1, firstTime, null]
  ]);
});

test('history tracks partial successes and corrections and survives failed exports', async t => {
  const { load, retry, query, history } = fixture(t);
  const original = await load([review]);
  const invalid = { ...review, rating: '8/5' };
  const partial = await load([invalid, { ...review, sourceReviewId: '2', rating: null }], secondTime);
  assert.equal(partial.report.status, 'PARTIAL_SUCCESS');
  const before = history();
  assert.deepEqual(before.map(r => [r.review_id, r.version, r.rating_value, r.last_changed_run]), [
    ['native:1', 1, 4, original.report.runId],
    ['native:2', 1, null, partial.report.runId]
  ]);
  const cleanBefore = query('SELECT * FROM clean_reviews ORDER BY review_id');
  const failure = { save() { throw new Error('Export failed'); } };
  await assert.rejects(load([{ ...review, rating: '2/5' }], thirdTime, full, failure), /Export failed/);
  assert.throws(() => retry(1, { rating: '9/5' }, thirdTime), /INVALID_RATING/);
  assert.throws(() => retry(1, { rating: '5/5' }, thirdTime, failure), /Export failed/);
  assert.deepEqual(history(), before);
  assert.deepEqual(query('SELECT * FROM clean_reviews ORDER BY review_id'), cleanBefore);
  assert.equal(query('SELECT resolved_run_id FROM review_quarantine')[0].resolved_run_id, null);

  const corrected = retry(1, { rating: '5/5' }, thirdTime);
  const saved = history();
  assert.deepEqual(saved.map(r => [r.review_id, r.version, r.rating, r.valid_from, r.valid_to]), [
    ['native:1', 1, '4/5', firstTime, thirdTime],
    ['native:1', 2, '5/5', thirdTime, null],
    ['native:2', 1, null, secondTime, null]
  ]);
  assert.equal(saved[1].last_changed_run, corrected.report.runId);
  assert.equal(retry(1, { rating: '5/5' }, thirdTime).exitCode, 0);
  assert.deepEqual(history(), saved);
});

test('opening a legacy database backfills valid rows once with their original run time when available', async t => {
  const { file, load, query, history } = fixture(t);
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE reviews (source TEXT, product TEXT, review_id TEXT, content_hash TEXT,
        review_date TEXT, title TEXT, description TEXT, rating TEXT, reviewer TEXT,
        last_changed_run TEXT, PRIMARY KEY(source, product, review_id));
      CREATE TABLE ingestion_runs (run_id TEXT PRIMARY KEY, source TEXT, product TEXT, mode TEXT,
        started_at TEXT, start_date TEXT, end_date TEXT, status TEXT, inserted INTEGER, updated INTEGER,
        skipped INTEGER, report_json TEXT);
      INSERT INTO ingestion_runs VALUES
        ('old', 'g2', 'slack', 'full', '2025-01-31T15:45:00.000Z', '2025-01-01', '2025-01-31',
          'SUCCESS', 1, 0, 0, '{}'),
        ('bad-clock', 'g2', 'slack', 'full', 'invalid', '2025-01-01', '2025-01-31',
          'SUCCESS', 1, 0, 0, '{}');
      INSERT INTO reviews VALUES
        ('g2', 'slack', 'native:1', 'old-hash', '2025-01-29', 'Feedback', 'Body', '4/5', 'Sam', 'old'),
        ('g2', 'slack', 'native:2', 'missing-hash', '2025-01-29', NULL, 'Body', NULL, NULL, 'missing'),
        ('g2', 'slack', 'native:3', 'bad-clock-hash', '2025-01-29', NULL, 'Body', '3/5', NULL, 'bad-clock'),
        ('g2', 'slack', 'native:4', 'invalid-hash', '2025-01-29', NULL, 'Body', '9/5', NULL, 'old');
    `);
  } finally { db.close(); }

  const beforeMigration = new Date().toISOString();
  await load([]);
  const afterMigration = new Date().toISOString();
  const rows = history();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].valid_from, '2025-01-31T15:45:00.000Z');
  const clean = query('SELECT * FROM clean_reviews ORDER BY review_id');
  for (const [i, { version, valid_from, valid_to, is_current, ...snapshot }] of rows.entries()) {
    assert.deepEqual(snapshot, { ...clean[i] });
    assert.deepEqual([version, valid_to, is_current], [1, null, 1]);
    if (i > 0) {
      assert.equal(valid_from, new Date(valid_from).toISOString());
      assert.ok(valid_from >= beforeMigration && valid_from <= afterMigration);
    }
  }
  assert.equal(query('SELECT legacy_review_id FROM review_quarantine')[0].legacy_review_id, 'native:4');
  await load([], secondTime);
  assert.deepEqual(history(), rows);
});
