const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require('../src/index');

const scope = ['--company', 'slack', '--source', 'trustradius'];
const now = () => new Date('2025-02-03T23:30:00-04:00');
const review = { sourceReviewId: '1', date: '2025-02-01', description: 'Useful review', rating: '8/10' };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const totals = ({ inserted, updated, skipped }) => [inserted, updated, skipped];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputDir = path.join(dir, 'output');
  const launch = t.mock.fn(() => { throw new Error('Unexpected browser launch'); });
  t.after(() => assert.equal(launch.mock.callCount(), 0));
  function write(name, bytes) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  }
  function load(file, args = [], overrides = {}) {
    return execute(['--import', file, ...scope, ...args], { outputDir, now, launch, ...overrides });
  }
  function query(sql) {
    const db = new DatabaseSync(path.join(outputDir, 'reviews.sqlite'), { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  return { write, load, query, outputDir };
}

test('imports BOM-prefixed JSON, records raw provenance, and updates review history only on changes', async t => {
  const { write, load, query } = fixture(t);
  const earlier = { ...review, sourceReviewId: '2', date: ' 2025-01-31 ' };
  const bytes = Buffer.from('\uFEFF' + JSON.stringify([review, earlier, review]));
  const file = write('original.JSON', bytes);
  const first = await load(file);
  const report = read(first.reportPath);
  assert.equal(first.exitCode, 0);
  assert.equal(report.status, 'SUCCESS');
  assert.equal(report.mode, 'import');
  assert.equal(report.inputFile, 'original.JSON');
  assert.equal(report.inputSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual([report.startDate, report.endDate], ['2025-01-31', '2025-02-01']);
  assert.deepEqual([report.discovered, report.extracted, report.received, report.valid, report.outOfRange,
    report.quarantined, report.reconciliationDifference], [3, 3, 3, 3, 0, 0, 0]);
  assert.deepEqual(totals(report), [2, 0, 1]);
  assert.deepEqual(read(first.dataPath).map(row => [row.source, row.product, row.ratingNormalized]),
    [['trustradius', 'slack', 80], ['trustradius', 'slack', 80]]);
  assert.deepEqual(totals((await load(file)).report), [0, 0, 3]);
  const csv = write('replay.csv', 'sourceReviewId,date,description,rating\n1,2025-02-01,Useful review,8/10\n');
  assert.deepEqual(totals((await load(csv)).report), [0, 0, 1]);
  const change = await load(write('updated.json', JSON.stringify([{ ...review, rating: '5/10' }])));
  assert.deepEqual(totals(change.report), [0, 1, 0]);
  assert.deepEqual(query(`SELECT version, rating, is_current FROM review_history
    WHERE review_id = 'native:1' ORDER BY version`).map(row => [row.version, row.rating, row.is_current]),
    [[1, '8/10', 0], [2, '5/10', 1]]);
  assert.deepEqual(query('SELECT mode FROM ingestion_runs ORDER BY rowid').map(row => row.mode),
    ['import', 'import', 'import', 'import']);
  assert.deepEqual(query('SELECT * FROM ingestion_checkpoints'), []);
});

test('imports CSV with quoted commas, quoted newlines, escaped quotes, and blank optional fields', async t => {
  const { write, load } = fixture(t);
  const file = write('reviews.CSV', '\uFEFFdate,description,title,reviewer,rating,source,product,sourceReviewId\r\n' +
    '\r\n2025-01-31,"Useful, quick\r\nand reliable","Sam said ""great""",,8/10,TrustRadius,SLACK,001\r\n' +
    '2025-02-02,"A second\nreview",,,,,,\n');
  const result = await load(file);
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.received, 2);
  const [first, second] = read(result.dataPath);
  assert.deepEqual([first.sourceReviewId, first.description, first.title, first.reviewer, first.ratingValue],
    ['001', 'Useful, quick\r\nand reliable', 'Sam said "great"', null, 8]);
  assert.deepEqual([second.date, second.description, second.title, second.reviewer, second.rating, second.sourceReviewId],
    ['2025-02-02', 'A second\nreview', null, null, null, null]);
});

test('assesses complete JSON batches with existing validation rules and quarantines the original rejected records', async t => {
  const { write, load, query } = fixture(t);
  const rejected = [
    { ...review, source: 'g2', product: 'zoom', date: ' 2025-01-01 ' },
    { ...review, rating: null, description: 'short', date: '2025-02-30' },
    { ...review, rating: 8 },
    null,
    []
  ];
  const file = write('mixed.json', JSON.stringify([...rejected, review]));
  const result = await load(file, ['--require-rating', '--min-description-length', '6']);
  const { report } = result;
  assert.equal(result.exitCode, 1);
  assert.equal(report.status, 'PARTIAL_SUCCESS');
  assert.deepEqual([report.startDate, report.endDate], ['2025-01-01', '2025-02-01']);
  assert.deepEqual([report.received, report.valid, report.quarantined, report.qualityPassRate,
    report.reconciliationDifference], [6, 1, 5, 16.67, 0]);
  assert.equal(read(result.dataPath).length, 1);
  const quarantine = query('SELECT raw_json, reasons_json FROM review_quarantine ORDER BY id');
  assert.deepEqual(quarantine.map(row => JSON.parse(row.raw_json)), rejected);
  assert.deepEqual(quarantine.map(row => JSON.parse(row.reasons_json).sort()), [
    ['PRODUCT_MISMATCH', 'SOURCE_MISMATCH'], ['DESCRIPTION_TOO_SHORT', 'INVALID_DATE', 'RATING_REQUIRED'],
    ['INVALID_RATING'], ['INVALID_RECORD'], ['INVALID_RECORD']
  ]);
});

test('empty JSON arrays and header-only CSVs complete successfully with the UTC day as their range', async t => {
  const { write, load, query } = fixture(t);
  for (const file of [write('empty.json', '[]'), write('empty.csv', 'date,description\r\n')]) {
    const result = await load(file);
    assert.equal(result.exitCode, 0);
    assert.equal(result.report.status, 'NO_MATCHING_REVIEWS');
    assert.deepEqual([result.report.startDate, result.report.endDate], ['2025-02-04', '2025-02-04']);
    assert.deepEqual(read(result.dataPath), []);
  }
  assert.deepEqual(query('SELECT * FROM ingestion_checkpoints'), []);
});

test('an all-invalid import writes only a failure report and quarantines each record', async t => {
  const { write, load, query, outputDir } = fixture(t);
  const result = await load(write('bad.json', JSON.stringify([null, { ...review, date: '2025-02-30' }])));
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.status, 'FAILED');
  assert.deepEqual([result.report.startDate, result.report.endDate], ['2025-02-04', '2025-02-04']);
  assert.equal(result.dataPath, null);
  assert.deepEqual(fs.readdirSync(outputDir).filter(name => name.endsWith('.json')), [path.basename(result.reportPath)]);
  assert.equal(query('SELECT * FROM review_quarantine').length, 2);
  assert.deepEqual(query('SELECT * FROM reviews'), []);
  assert.deepEqual(query('SELECT * FROM review_history'), []);
  assert.deepEqual(query('SELECT * FROM ingestion_checkpoints'), []);
});

test('rejects malformed formats and conflicting flags before creating a database or exports', async t => {
  const { write, load, outputDir } = fixture(t);
  for (const [name, contents] of [
    ['incomplete.json', '['], ['object.json', '{}'], ['unsupported.txt', '[]'],
    ['encoding.json', Buffer.concat([Buffer.from('["'), Buffer.from([0xFF]), Buffer.from('"]')])],
    ['missing-header.csv', 'date,title\n'], ['unknown-header.csv', 'date,description,body\n'],
    ['duplicate-header.csv', 'date,description,date\n'], ['empty.csv', ''],
    ['short-row.csv', 'date,description\n2025-02-01,Valid\n2025-02-02\n'],
    ['long-row.csv', 'date,description\n2025-02-01,Body,Extra\n'],
    ['open-quote.csv', 'date,description\n2025-02-01,"unfinished'],
    ['stray-quote.csv', 'date,description\n2025-02-01,un"quoted\n'],
    ['quote-suffix.csv', 'date,description\n2025-02-01,"quoted"suffix\n']
  ]) {
    await assert.rejects(load(write(name, contents)), error => error.code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION', name);
  }
  const file = write('valid.json', '[]');
  for (const args of [
    ['--mode', 'full'], ['--start_date', '2025-02-01'], ['-e', '2025-02-01'],
    ['--reprocess', '1'], ['--correction', 'correction.json']
  ]) {
    await assert.rejects(load(file, args), error => error.code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION', args[0]);
  }
  assert.deepEqual(fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [], []);
});

test('export failure rolls back import reviews, history, quarantines, and the run', async t => {
  const { write, load, query } = fixture(t);
  const original = await load(write('first.json', JSON.stringify([review])));
  const changed = { ...review, rating: '3/10' };
  const file = write('mixed.json', JSON.stringify([changed, null]));
  await assert.rejects(load(file, [], { save() { throw new Error('Disk full'); } }), /Disk full/);
  assert.equal(query('SELECT rating FROM reviews')[0].rating, '8/10');
  assert.equal(query('SELECT * FROM review_history').length, 1);
  assert.deepEqual(query('SELECT * FROM review_quarantine'), []);
  assert.deepEqual(query('SELECT run_id FROM ingestion_runs').map(row => row.run_id), [original.report.runId]);
  assert.deepEqual(totals((await load(file)).report), [0, 1, 0]);
});

test('a successful import leaves an existing scrape checkpoint in place', async t => {
  const { write, load, query, outputDir } = fixture(t);
  const scrape = async () => ({ reviews: [], report: { status: 'NO_MATCHING_REVIEWS', extracted: 0 } });
  const seed = await execute([...scope, '-s', '2025-01-01', '-e', '2025-01-31'], {
    outputDir, now, strategies: { trustradius: scrape },
    launch: async () => ({ newContext: async () => ({ newPage: async () => ({}) }), close: async () => {} })
  });
  assert.equal(seed.report.checkpointAfter, '2025-01-31');
  const checkpoint = query('SELECT * FROM ingestion_checkpoints');
  const result = await load(write('later.json', JSON.stringify([review])));
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.checkpointBefore, '2025-01-31');
  assert.equal(result.report.checkpointAfter, '2025-01-31');
  assert.deepEqual(query('SELECT * FROM ingestion_checkpoints'), checkpoint);
});

test('the CLI imports a relative file from its working directory using an isolated project copy', t => {
  const { write } = fixture(t);
  const file = write('reviews.json', JSON.stringify([review]));
  const cwd = path.dirname(file);
  const project = path.join(cwd, 'project');
  const source = path.join(project, 'src');
  fs.cpSync(path.join(__dirname, '../src'), source, { recursive: true });
  const stdout = execFileSync(process.execPath, [
    path.join(source, 'index.js'), '--import', path.basename(file), ...scope
  ], { cwd, encoding: 'utf8', timeout: 10000 });
  const [reportLine] = stdout.split(/\r?\n/);
  const report = JSON.parse(reportLine);
  assert.equal(report.status, 'SUCCESS');
  assert.equal(report.inputFile, 'reviews.json');
  assert.deepEqual(totals(report), [1, 0, 0]);
  assert.ok(fs.existsSync(path.join(project, 'output', 'reviews.sqlite')));
});
