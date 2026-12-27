const test = require('node:test');
const assert = require('node:assert/strict');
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

  function configure(entries, company = 'slack') {
    fs.writeFileSync(config, JSON.stringify({ companies: { [company]: entries } }));
  }

  function write(file, rows) {
    fs.writeFileSync(path.join(dir, file), JSON.stringify(rows));
  }

  function refresh(...args) {
    return execute(['--analytics', '--company', 'slack', '--config', config, ...args], deps);
  }

  return { dir, outputDir, configure, write, refresh, launch, deps, setDay: value => { day = value; } };
}

const fileEntry = (source, file = `${source}.json`) => ({ source, kind: 'file', file, authorized: true });
const review = (sourceReviewId, date = '2025-02-01', rating = '8/10') => ({
  sourceReviewId, date, rating, description: 'Useful review'
});

test('company analytics refreshes multiple authorized files and preserves replay and edit history', async t => {
  const { configure, write, refresh, launch, setDay } = fixture(t);
  configure([fileEntry('trustradius'), fileEntry('g2')]);
  write('trustradius.json', [review('one')]);
  write('g2.json', [review('two', '2025-03-01', '4/5')]);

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
