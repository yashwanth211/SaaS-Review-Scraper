const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require('../src/index');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-analytics-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputDir = path.join(dir, 'output');
  const dbPath = path.join(outputDir, 'reviews.sqlite');
  const input = path.join(dir, 'reviews.json');
  const launch = t.mock.fn(() => { throw new Error('Unexpected browser launch'); });
  t.after(() => assert.equal(launch.mock.callCount(), 0));
  const deps = { outputDir, launch };

  function load(company, source, rows, day = '2025-04-01') {
    fs.writeFileSync(input, JSON.stringify(rows));
    return execute(['--import', input, '--company', company, '--source', source], {
      ...deps, now: () => new Date(`${day}T12:00:00Z`)
    });
  }

  function writeDatabase(sql) {
    const db = new DatabaseSync(dbPath);
    try { db.exec(sql); } finally { db.close(); }
  }

  function snapshot() {
    return fs.readdirSync(outputDir).sort().map(name => [name, fs.readFileSync(path.join(outputDir, name))]);
  }

  const analytics = (...args) => execute(['--analytics', ...args], deps);
  async function report(...args) {
    const result = await analytics(...args);
    assert.equal(result.exitCode, 0);
    return JSON.parse(result.message);
  }

  return { outputDir, load, writeDatabase, snapshot, analytics, report };
}

const totals = (reviewCount, ratedCount, averageScore) => ({
  reviewCount, ratedCount, unratedCount: reviewCount - ratedCount, averageScore
});
const edits = (edits, increases, decreases) => ({
  edits, ratingChanges: increases + decreases, increases, decreases
});
const distribution = (...counts) => [20, 40, 60, 80, 100].map((maxScore, i) => ({ maxScore, count: counts[i] }));
const review = (sourceReviewId, date, rating) => ({ sourceReviewId, date, rating, description: 'Useful review' });

test('analytics aggregates current clean reviews and compares successive edits within each review scope', async t => {
  const { load, report, snapshot, writeDatabase } = fixture(t);
  const shared = review('shared', '2025-01-12', '8/10');
  const first = await load('slack', 'trustradius', [shared, shared,
    review('unrated', '2025-03-15', 'N/A'), review('invalid', '2025-02-10', '11/10')]);
  assert.equal(first.report.quarantined, 1);
  assert.equal(first.report.skipped, 1);

  const capterra = review('shared', '2025-03-03', '0/5');
  const g2 = { ...shared, rating: '3/5' };
  await load('zoom', 'capterra', [capterra]);
  await load('zoom', 'g2', [review('shared', '2025-03-02', '5/5')]);
  await load('zoom', 'trustradius', [review('shared', '2025-03-20', '3.14/10')]);
  await load('slack', 'g2', [g2, review('zero', '2025-03-01', '0/5')]);
  for (const [day, rating, title] of [
    ['2025-04-02', '9/10'], ['2025-05-01', '6/10'], ['2025-05-02', null],
    ['2025-06-01', '7/10'], ['2025-06-02', '7/10', 'Edited title'], ['2025-07-01', '7/10', 'Edited title']
  ]) {
    await load('slack', 'trustradius', [{ ...shared, rating, title }], day);
  }
  await load('slack', 'g2', [{ ...g2, rating: '2/5' }], '2025-05-01');
  await load('zoom', 'capterra', [{ ...capterra, rating: '1/5' }], '2025-06-01');

  // Legacy databases retain rejected rows in reviews, but the clean view hides them.
  writeDatabase(`
    INSERT INTO reviews (source, product, review_id, content_hash, review_date, last_changed_run, quality_valid)
    VALUES ('g2', 'invalid-product', 'native:legacy', 'old-hash', '2025-02-10', 'legacy', 0);
    INSERT INTO ingestion_checkpoints VALUES ('trustradius', 'slack', '2025-03-31', 'legacy');
  `);
  const before = snapshot();
  assert.deepEqual(await report(), {
    filters: { product: null, source: null },
    summary: totals(7, 6, 43.57),
    monthly: [
      { month: '2025-01', ...totals(2, 2, 55) },
      { month: '2025-03', ...totals(5, 4, 37.85) }
    ],
    byProduct: [
      { product: 'slack', ...totals(4, 3, 36.67) },
      { product: 'zoom', ...totals(3, 3, 50.47) }
    ],
    bySource: [
      { source: 'capterra', ...totals(1, 1, 20) },
      { source: 'g2', ...totals(3, 3, 46.67) },
      { source: 'trustradius', ...totals(3, 2, 50.7) }
    ],
    byProductSource: [
      { product: 'slack', source: 'g2', ...totals(2, 2, 20) },
      { product: 'slack', source: 'trustradius', ...totals(2, 1, 70) },
      { product: 'zoom', source: 'capterra', ...totals(1, 1, 20) },
      { product: 'zoom', source: 'g2', ...totals(1, 1, 100) },
      { product: 'zoom', source: 'trustradius', ...totals(1, 1, 31.4) }
    ],
    ratingDistribution: distribution(2, 2, 0, 1, 1),
    history: { ...edits(7, 2, 2), monthly: [
      { month: '2025-04', ...edits(1, 1, 0) },
      { month: '2025-05', ...edits(3, 0, 2) },
      { month: '2025-06', ...edits(3, 1, 0) }
    ] }
  });

  const product = await report('--offline', '-c', 'https://example.com/products/SLACK/reviews?sort=new');
  assert.deepEqual(product.filters, { product: 'slack', source: null });
  assert.deepEqual(product.summary, totals(4, 3, 36.67));
  assert.deepEqual(product.history, { ...edits(6, 1, 2), monthly: [
    { month: '2025-04', ...edits(1, 1, 0) },
    { month: '2025-05', ...edits(3, 0, 2) },
    { month: '2025-06', ...edits(2, 0, 0) }
  ] });
  const source = await report('--source', 'TRUSTRADIUS');
  assert.deepEqual(source.filters, { product: null, source: 'trustradius' });
  assert.deepEqual(source.summary, totals(3, 2, 50.7));
  assert.equal(source.history.edits, 5);

  assert.deepEqual(await report('--offline', '--company', ' Slack ', '--source', 'TrustRadius'), {
    filters: { product: 'slack', source: 'trustradius' },
    summary: totals(2, 1, 70),
    monthly: [{ month: '2025-01', ...totals(1, 1, 70) }, { month: '2025-03', ...totals(1, 0, null) }],
    byProduct: [{ product: 'slack', ...totals(2, 1, 70) }],
    bySource: [{ source: 'trustradius', ...totals(2, 1, 70) }],
    byProductSource: [{ product: 'slack', source: 'trustradius', ...totals(2, 1, 70) }],
    ratingDistribution: distribution(0, 0, 0, 1, 0),
    history: { ...edits(5, 1, 1), monthly: [
      { month: '2025-04', ...edits(1, 1, 0) },
      { month: '2025-05', ...edits(2, 0, 1) },
      { month: '2025-06', ...edits(2, 0, 0) }
    ] }
  });
  assert.deepEqual(snapshot(), before);
});

test('analytics returns empty aggregates for an initialized database without reviews', async t => {
  const { load, report } = fixture(t);
  await load('slack', 'trustradius', []);
  assert.deepEqual(await report(), {
    filters: { product: null, source: null },
    summary: totals(0, 0, null),
    monthly: [], byProduct: [], bySource: [], byProductSource: [],
    ratingDistribution: distribution(0, 0, 0, 0, 0),
    history: { ...edits(0, 0, 0), monthly: [] }
  });
});

test('the CLI prints one JSON report and assigns exact rating cutoffs to the lower bin', async t => {
  const { load, outputDir, snapshot } = fixture(t);
  const scores = [0, 2, 2.01, 4, 4.01, 6, 6.01, 8, 8.01, 10];
  await load('slack', 'trustradius', scores.map((score, i) => review(String(i), '2025-03-01', `${score}/10`)));
  const before = snapshot();
  const project = path.dirname(outputDir);
  const src = path.join(project, 'src');
  fs.cpSync(path.join(__dirname, '../src'), src, { recursive: true });

  const stdout = execFileSync(process.execPath, [path.join(src, 'index.js'), '--analytics'], {
    cwd: project, encoding: 'utf8', timeout: 10000
  });
  const lines = stdout.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, 1);
  const report = JSON.parse(lines[0]);
  assert.deepEqual(report.summary, totals(10, 10, 50.04));
  assert.deepEqual(report.ratingDistribution, distribution(2, 2, 2, 2, 2));
  assert.deepEqual(snapshot(), before);
});

test('analytics rejects ingestion and validation options before opening a database', async t => {
  const { analytics, outputDir } = fixture(t);
  for (const args of [
    ['--start_date', '2025-01-01'], ['-e', '2025-01-31'], ['--mode', 'full'],
    ['--import', 'reviews.json'], ['--reprocess', '1'], ['--correction', 'correction.json'],
    ['--require-rating'], ['--min-description-length', '1']
  ]) {
    await assert.rejects(analytics(...args), /analytics.*(?:without|cannot|does not|only)/i, args[0]);
  }
  await assert.rejects(analytics('--source', 'other'), /unsupported source/i);
  await assert.rejects(analytics('--config', 'sources.json'), /company/i);
  await assert.rejects(analytics('--offline', '--config', 'sources.json'), /offline|config/i);
  assert.equal(fs.existsSync(outputDir), false);
});

test('analytics explains missing and legacy databases without creating files or migrating', async t => {
  const { analytics, outputDir, writeDatabase, snapshot } = fixture(t);
  await assert.rejects(analytics(), /database.*(?:missing|not found|does not exist|initializ)/i);
  assert.equal(fs.existsSync(outputDir), false);

  fs.mkdirSync(outputDir);
  writeDatabase('CREATE TABLE reviews (review_id TEXT);');
  const before = snapshot();
  await assert.rejects(analytics(), /database.*(?:legacy|schema|upgrad|initializ)/i);
  assert.deepEqual(snapshot(), before);
});
