const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/run');

const full = { company: 'slack', source: 'g2', start_date: '2025-01-01', end_date: '2025-01-31' };
const incremental = { company: 'slack', source: 'g2', mode: 'incremental' };
const review = (id, extra = {}) => ({
  sourceReviewId: String(id), date: '2025-01-29', reviewer: 'Sam', title: 'Feedback',
  description: 'Easy to use', rating: '4/5', ...extra
});
const totals = ({ inserted, updated, skipped }) => [inserted, updated, skipped];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ingestion-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  function query(sql) {
    const db = new DatabaseSync(path.join(outputDir, 'reviews.sqlite'), { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  async function load(rows, options = full, status, overrides = {}) {
    const scrape = async (page, company, range) => {
      const reviews = rows.filter(row => range.includes(row.date));
      return { reviews, report: {
        status: status || (reviews.length ? 'SUCCESS' : 'NO_MATCHING_REVIEWS'),
        extracted: reviews.length
      } };
    };
    return run(options, {
      outputDir, now: () => new Date('2025-02-03T12:00:00Z'),
      launch: async () => ({
        newContext: async () => ({ newPage: async () => ({}) }), close: async () => {}
      }),
      strategies: { g2: scrape, trustradius: scrape }, ...overrides
    });
  }
  const checkpoint = () => query('SELECT through_date FROM ingestion_checkpoints')[0]?.through_date;
  return { query, load, checkpoint };
}

test('full load, replay and append use the same database and retain per-run counters', async t => {
  const { load, query } = fixture(t);
  const rows = Array.from({ length: 110 }, (_, id) => review(id));
  const initial = await load(rows.slice(0, 100));
  assert.deepEqual(totals(initial.report), [100, 0, 0]);
  const before = query('SELECT * FROM reviews ORDER BY review_id');
  const replay = await load(rows.slice(0, 100), { ...full, mode: 'full' });
  assert.deepEqual(totals(read(replay.reportPath)), [0, 0, 100]);
  assert.equal(read(replay.dataPath).length, 100);
  assert.deepEqual(query('SELECT * FROM reviews ORDER BY review_id'), before);
  assert.deepEqual(totals((await load(rows)).report), [10, 0, 100]);
  assert.equal(query('SELECT count(*) AS n FROM reviews')[0].n, 110);
  assert.deepEqual(query('SELECT * FROM ingestion_runs ORDER BY rowid').map(totals),
    [[100, 0, 0], [0, 0, 100], [10, 0, 100]]);
});

test('page duplicates count as skips, last observation wins and edits only update once', async t => {
  const { load, query } = fixture(t);
  const rows = [review(1), review(1, { rating: '3/5' }), review(1, { rating: '3/5' })];
  const first = await load(rows);
  assert.deepEqual(totals(first.report), [1, 0, 2]);
  assert.deepEqual(read(first.dataPath), [{ ...rows[2], source: 'g2', product: 'slack',
    ratingValue: 3, ratingMax: 5, ratingNormalized: 60 }]);
  assert.deepEqual(totals((await load(rows)).report), [0, 0, 3]);
  assert.deepEqual(totals((await load([review(1)])).report), [0, 1, 0]);
  assert.deepEqual(query('SELECT rating FROM reviews').map(r => r.rating), ['4/5']);
});

test('native identifiers are scoped by source and product, including URL aliases', async t => {
  const { load, query } = fixture(t);
  await load([review(1)]);
  await load([review(1)], { ...full, company: 'zoom' });
  await load([review(1, { rating: '8/10' })], { ...full, source: 'trustradius' });
  const alias = { ...full, source: 'TrustRadius', company: 'https://www.trustradius.com/products/Slack/reviews/?page=1' };
  assert.deepEqual(totals((await load([review(1, { rating: '8/10' })], alias)).report), [0, 0, 1]);
  assert.equal(query('SELECT * FROM reviews').length, 3);
  assert.equal(query('SELECT * FROM ingestion_checkpoints').length, 3);
});

test('fallback text changes retain both observations and anonymous titles stay separate', async t => {
  const { load, query } = fixture(t);
  const named = review(0, { sourceReviewId: null });
  await load([named]);
  const edit = { ...named, reviewer: ' sam ', title: 'Updated', description: 'New', rating: '2/5' };
  const anonymous = { ...named, reviewer: 'Anonymous' };
  const result = await load([edit, anonymous, { ...anonymous, title: 'A second review' }]);
  assert.deepEqual(totals(result.report), [3, 0, 0]);
  assert.equal(query('SELECT * FROM reviews').length, 4);
  assert.equal(result.report.identityConflicts.length, 1);
});

test('incremental includes the overlap boundary, ignores older rows and accepts late arrivals', async t => {
  const { load, checkpoint } = fixture(t);
  await load([]);
  assert.equal(checkpoint(), '2025-01-31');
  const rows = ['2025-01-23', '2025-01-24', '2025-02-03', '2025-02-04'].map(date => review(date, { date }));
  const result = await load(rows, incremental);
  assert.equal(result.report.startDate, '2025-01-24');
  assert.equal(result.report.endDate, '2025-02-03');
  assert.deepEqual(read(result.dataPath).map(r => r.date), ['2025-01-24', '2025-02-03']);
  assert.equal(checkpoint(), '2025-02-03');
});

test('partial, denied and retried runs retain good rows without skipping an interval', async t => {
  const { load, checkpoint, query } = fixture(t);
  await load([review(1)]);
  const partial = await load([review(2)], incremental, 'PARTIAL_SUCCESS');
  assert.deepEqual(totals(partial.report), [1, 0, 0]);
  assert.equal(partial.exitCode, 1);
  await load([], incremental, 'ACCESS_DENIED');
  assert.equal(checkpoint(), '2025-01-31');
  const retry = await load([review(1), review(2), review(3)], incremental);
  assert.deepEqual(totals(retry.report), [1, 0, 2]);
  assert.equal(checkpoint(), '2025-02-03');
  assert.equal(query('SELECT * FROM reviews').length, 3);
  assert.equal(query('SELECT * FROM ingestion_runs').length, 4);
});

test('reject unsupported modes, conflicting dates and unseeded incremental runs before launch', async t => {
  const { load } = fixture(t);
  const deps = { launch: () => assert.fail('unexpected launch') };
  await assert.rejects(load([], incremental, null, deps), /--mode full/);
  await load([]);
  await assert.rejects(load([], { ...incremental, company: 'zoom' }, null, deps), /--mode full/);
  await assert.rejects(load([], { ...full, mode: 'invalid' }, null, deps), /mode/i);
  await assert.rejects(load([], { ...full, mode: 'incremental' }, null, deps), /date/i);
});

test('backfills never rewind the checkpoint, jump gaps or advance beyond today', async t => {
  const { load, checkpoint } = fixture(t);
  await load([]);
  await load([], { ...full, end_date: '2025-01-15' });
  await load([], { ...full, start_date: '2025-02-02', end_date: '2025-02-03' });
  assert.equal(checkpoint(), '2025-01-31');
  await load([], { ...full, start_date: '2025-02-01', end_date: '2025-12-31' });
  assert.equal(checkpoint(), '2025-02-03');
});

test('a failed export rolls back the batch and its checkpoint, then retry inserts once', async t => {
  const { load, checkpoint, query } = fixture(t);
  await load([review(1)]);
  const save = () => { throw new Error('Disk full'); };
  await assert.rejects(load([review(2)], incremental, null, { save }), /Disk full/);
  assert.equal(query('SELECT * FROM reviews').length, 1);
  assert.equal(checkpoint(), '2025-01-31');
  assert.deepEqual(totals((await load([review(2)], incremental)).report), [1, 0, 0]);
});

test('browser cleanup failure preserves data but does not advance coverage', async t => {
  const { load, checkpoint } = fixture(t);
  await load([]);
  const launch = async () => ({
    newContext: async () => ({ newPage: async () => ({}) }),
    close: async () => { throw new Error('Browser still open'); }
  });
  const result = await load([review(1)], incremental, null, { launch });
  assert.equal(result.exitCode, 1);
  assert.equal(checkpoint(), '2025-01-31');
  assert.equal(read(result.dataPath).length, 1);
});

test('same display name and date preserve different reviews, even on reversed replay', async t => {
  const { load, query } = fixture(t);
  const first = review(1, { sourceReviewId: null });
  const second = { ...first, title: 'Distinct second title', description: 'Different review' };
  const result = await load([first, second, first]);
  assert.deepEqual(totals(result.report), [2, 0, 1]);
  assert.equal(result.report.reconciliationDifference, 0);
  assert.deepEqual(read(result.dataPath).map(r => r.title), [first.title, second.title]);
  const before = query('SELECT * FROM clean_reviews ORDER BY review_id');
  assert.equal(before.length, 2);
  const conflicts = read(result.reportPath).identityConflicts;
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].reviewIds.sort(), before.map(r => r.review_id));
  assert.deepEqual(JSON.parse(query('SELECT report_json FROM ingestion_runs')[0].report_json).identityConflicts,
    result.report.identityConflicts);
  const replay = await load([second, first], incremental);
  assert.deepEqual(totals(replay.report), [0, 0, 2]);
  assert.deepEqual(query('SELECT * FROM clean_reviews ORDER BY review_id'), before);
});

test('an existing fallback row keeps its ID when a same-title review arrives later', async t => {
  const { load, query } = fixture(t);
  const first = review(1, { sourceReviewId: null });
  const second = { ...first, description: 'A second opinion' };
  await load([first]);
  const [original] = query('SELECT * FROM reviews');
  const addition = await load([second], incremental);
  assert.deepEqual(totals(addition.report), [1, 0, 0]);
  assert.equal(addition.report.identityConflicts.length, 1);
  const edit = await load([{ ...second, rating: '1/5' }], incremental);
  assert.deepEqual(totals(edit.report), [0, 1, 0]);
  const saved = query('SELECT * FROM reviews');
  assert.deepEqual(saved.find(row => row.review_id === original.review_id), original);
  assert.equal(saved.find(row => row.description === second.description).rating, '1/5');
  const other = await load([second], { ...full, company: 'zoom' });
  assert.deepEqual(other.report.identityConflicts, []);
});

test('same text with formatting or score changes still matches, and native IDs allow text edits', async t => {
  const { load, query } = fixture(t);
  const fallback = review(0, { sourceReviewId: null });
  await load([fallback, review(1)]);
  const edit = await load([
    { ...fallback, reviewer: ' sam ', description: 'Easy  to use', rating: '2/5' },
    review(1, { title: 'Edited', description: 'Updated body' })
  ]);
  assert.deepEqual(totals(edit.report), [0, 2, 0]);
  assert.deepEqual(edit.report.identityConflicts, []);
  assert.equal(query('SELECT * FROM reviews').length, 2);
});

test('anonymous reviews sharing a title survive replay and failed exports', async t => {
  const { load, query } = fixture(t);
  const a = review(0, { sourceReviewId: null, reviewer: 'Verified User' });
  const b = { ...a, description: 'Another perspective' };
  await load([a]);
  await assert.rejects(load([a,b], full, null, { save() { throw new Error('Export failed'); } }), /Export failed/);
  assert.equal(query('SELECT * FROM reviews').length, 1);
  assert.deepEqual(totals((await load([a,b])).report), [1, 0, 1]);
  assert.deepEqual(totals((await load([b,a])).report), [0, 0, 2]);
});
