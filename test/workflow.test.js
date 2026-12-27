const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require('../src/index');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-workflow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputDir = path.join(dir, 'output');
  const config = path.join(dir, 'review-sources.json');
  const launch = t.mock.fn(() => { throw new Error('Unexpected browser launch'); });
  let day = '2025-04-01';
  const deps = { outputDir, launch, now: () => new Date(`${day}T12:00:00Z`) };

  function configure(entries, company = 'slack', bom = '') {
    fs.writeFileSync(config, bom + JSON.stringify({ companies: { [company]: entries } }));
  }

  function write(file, rows) {
    fs.writeFileSync(path.join(dir, file), typeof rows === 'string' ? rows : JSON.stringify(rows));
  }

  function refresh(...args) {
    return execute(['--analytics', '--company', 'slack', '--config', config, ...args], deps);
  }

  function checkpoint() {
    const db = new DatabaseSync(path.join(outputDir, 'reviews.sqlite'), { readOnly: true });
    try {
      return db.prepare('SELECT * FROM ingestion_checkpoints').get();
    } finally {
      db.close();
    }
  }

  return { dir, outputDir, configure, write, refresh, checkpoint, launch, deps, setDay: value => { day = value; } };
}

const fileEntry = (source, file = `${source}.json`) => ({ source, kind: 'file', file, authorized: true });
const review = (sourceReviewId, date = '2025-02-01', rating = '8/10') => ({
  sourceReviewId, date, rating, description: 'Useful review'
});
const webEntry = {
  source: 'trustradius', kind: 'web', target: 'https://www.trustradius.com/products/slack/reviews',
  startDate: '2025-01-01', authorized: true
};

test('company analytics refreshes multiple authorized files and preserves replay and edit history', async t => {
  const { configure, write, refresh, launch, setDay } = fixture(t);
  configure([fileEntry('trustradius'), fileEntry('g2', 'g2.csv')]);
  write('trustradius.json', [review('one')]);
  write('g2.csv', 'sourceReviewId,date,rating,description\ntwo,2025-03-01,4/5,Useful review\n');

  const first = await refresh();
  assert.equal(first.exitCode, 0);
  const report = JSON.parse(first.message);
  assert.equal(report.product, 'slack');
  assert.equal(report.status, 'SUCCESS');
  assert.deepEqual(report.analyticsSources.slice().sort(), ['g2', 'trustradius']);
  assert.equal(report.analytics.summary.reviewCount, 2);
  assert.equal(report.analytics.history.edits, 0);
  assert.deepEqual(report.sourceResults.map(item => [item.source, item.kind, item.status]), [
    ['trustradius', 'file', 'SUCCESS'], ['g2', 'file', 'SUCCESS']
  ]);
  for (const result of report.sourceResults) {
    assert.equal(fs.existsSync(result.reportPath), true);
    assert.equal(fs.existsSync(result.dataPath), true);
  }

  setDay('2025-04-02');
  const replay = await refresh();
  assert.equal(replay.exitCode, 0);
  assert.deepEqual(JSON.parse(replay.message).analytics, report.analytics);

  setDay('2025-04-03');
  write('trustradius.json', [review('one', '2025-02-01', '10/10')]);
  const edit = await refresh();
  assert.equal(edit.exitCode, 0);
  const editedReport = JSON.parse(edit.message);
  assert.equal(editedReport.analytics.summary.reviewCount, 2);
  assert.equal(editedReport.analytics.summary.averageScore, 90);
  assert.equal(editedReport.analytics.history.edits, 1);
  assert.equal(editedReport.analytics.history.increases, 1);
  assert.equal(launch.mock.callCount(), 0);
});

test('partial and failed refreshes exclude failed and unconfigured sources with older clean rows', async t => {
  const { configure, write, refresh, launch } = fixture(t);
  const trustradius = fileEntry('trustradius');
  const capterra = fileEntry('capterra');
  const g2 = fileEntry('g2');
  const outdated = review('older');
  configure([trustradius, capterra, g2]);
  write(trustradius.file, [outdated]);
  for (const entry of [capterra, g2]) write(entry.file, [{ ...outdated, rating: '4/5' }]);
  assert.equal((await refresh()).exitCode, 0);

  configure([trustradius, capterra]);
  write(trustradius.file, [review('new'), null]);
  write(capterra.file, '[');
  const partial = await refresh();
  assert.equal(partial.exitCode, 1);
  const report = JSON.parse(partial.message);
  assert.equal(report.status, 'PARTIAL_SUCCESS');
  assert.deepEqual(report.analyticsSources, ['trustradius']);
  assert.equal(report.analytics.summary.reviewCount, 2);
  assert.deepEqual(report.analytics.bySource.map(row => row.source), ['trustradius']);
  assert.deepEqual(report.sourceResults.map(item => item.status), ['PARTIAL_SUCCESS', 'FAILED']);
  assert.equal(report.sourceResults[0].report.quarantined, 1);
  assert.ok(report.sourceResults[1].error);

  write(trustradius.file, [null]);
  const failed = await refresh();
  assert.equal(failed.exitCode, 1);
  const failureReport = JSON.parse(failed.message);
  assert.equal(failureReport.status, 'FAILED');
  assert.deepEqual(failureReport.analyticsSources, []);
  assert.equal(failureReport.analytics, null);
  assert.equal(launch.mock.callCount(), 0);
});

test('selecting a configured source only refreshes that source and accepts a complete empty batch', async t => {
  const { configure, write, refresh, launch } = fixture(t);
  configure([fileEntry('g2'), webEntry]);
  write('g2.json', []);
  const result = await refresh('--source', 'G2');
  assert.equal(result.exitCode, 0);
  const report = JSON.parse(result.message);
  assert.equal(report.status, 'SUCCESS');
  assert.deepEqual(report.analyticsSources, ['g2']);
  assert.equal(report.analytics.summary.reviewCount, 0);
  assert.deepEqual(report.sourceResults.map(item => [item.source, item.report.status]), [['g2', 'NO_MATCHING_REVIEWS']]);
  await assert.rejects(refresh('--source', 'capterra'), /capterra/i);
  assert.equal(launch.mock.callCount(), 0);
});

test('preflight rejects missing, unconfigured, unauthorized, duplicate and invalid sources without side effects', async t => {
  const { dir, outputDir, configure, write, refresh, launch } = fixture(t);
  write('g2.json', [review('one')]);
  await assert.rejects(refresh(), /config|review-sources/i);
  configure([fileEntry('g2')], 'zoom');
  await assert.rejects(refresh(), /slack/i);

  for (const [entry, error] of [
    [{ ...webEntry, authorized: false }, /authoriz/i],
    [fileEntry('g2'), /duplicat/i],
    [{ ...webEntry, kind: 'unknown' }, /kind|unknown/i],
    [{ ...webEntry, startDate: '2025-02-30' }, /date/i],
    [{ ...webEntry, target: 'https://example.org/products/slack/reviews' }, /target|host|url/i],
    [{ ...webEntry, target: 'https://www.trustradius.com/products/zoom/reviews' }, /slack|product|target/i]
  ]) {
    configure([fileEntry('g2'), entry]);
    await assert.rejects(refresh(), error);
    assert.equal(fs.existsSync(outputDir), false);
  }
  configure([{ ...webEntry, source: 'g2', target: 'https://www.g2.com/products/slack/reviews' }]);
  await assert.rejects(refresh(), /g2|web/i);
  fs.writeFileSync(path.join(dir, 'review-sources.json'), '{');
  await assert.rejects(refresh(), /config|json/i);
  assert.equal(fs.existsSync(outputDir), false);
  assert.equal(launch.mock.callCount(), 0);
});

test('authorized web refresh uses full and incremental windows and preserves the checkpoint on access denial', async t => {
  const { configure, refresh, checkpoint, deps, setDay } = fixture(t);
  configure([webEntry]);
  const page = {};
  const close = t.mock.fn(async () => {});
  deps.launch = t.mock.fn(async () => ({ newContext: async () => ({ newPage: async () => page }), close }));
  let response;
  deps.strategies = { trustradius: t.mock.fn(async () => response) };

  async function run(status, mode, start, end, reviews = []) {
    response = { reviews, report: { status, extracted: reviews.length } };
    const result = await refresh();
    const report = JSON.parse(result.message);
    const source = report.sourceResults[0];
    assert.equal(source.report.status, status);
    assert.deepEqual([source.report.mode, source.report.startDate, source.report.endDate], [mode, start, end]);
    const [actualPage, target, range] = deps.strategies.trustradius.mock.calls.at(-1).arguments;
    assert.equal(actualPage, page);
    assert.equal(target, webEntry.target);
    for (const day of [start, end]) assert.equal(range.includes(day), true);
    assert.equal(range.includes('2024-12-31'), false);
    return { ...report, exitCode: result.exitCode };
  }

  const first = await run('SUCCESS', 'full', '2025-01-01', '2025-04-01', [review('one')]);
  assert.equal(first.exitCode, 0);
  assert.equal(checkpoint().through_date, '2025-04-01');

  setDay('2025-04-05');
  const incremental = await run('SUCCESS', 'incremental', '2025-03-25', '2025-04-05', [review('two', '2025-04-04')]);
  assert.equal(incremental.exitCode, 0);
  assert.equal(incremental.analytics.summary.reviewCount, 2);
  const previous = checkpoint();
  assert.equal(previous.through_date, '2025-04-05');

  setDay('2025-04-07');
  const denied = await run('ACCESS_DENIED', 'incremental', '2025-03-29', '2025-04-07');
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.status, 'FAILED');
  assert.deepEqual(denied.analyticsSources, []);
  assert.equal(denied.analytics, null);
  assert.deepEqual(checkpoint(), previous);
  assert.equal(deps.launch.mock.callCount(), 3);
  assert.equal(deps.strategies.trustradius.mock.callCount(), 3);
  assert.equal(close.mock.callCount(), 3);
});

test('the CLI reads a BOM-prefixed default config in the working directory and prints one JSON workflow report', t => {
  const { dir, configure, write } = fixture(t);
  configure([fileEntry('g2')], 'slack', '\uFEFF');
  write('g2.json', [review('one', '2025-02-01', '4/5')]);
  const src = path.join(dir, 'project', 'src');
  fs.cpSync(path.join(__dirname, '../src'), src, { recursive: true });
  const stdout = execFileSync(process.execPath, [path.join(src, 'index.js'), '--analytics', '-c', 'slack'], {
    cwd: dir, encoding: 'utf8', timeout: 10000
  });
  const lines = stdout.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, 1);
  const report = JSON.parse(lines[0]);
  assert.equal(report.status, 'SUCCESS');
  assert.equal(report.analytics.summary.reviewCount, 1);
});
