const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execute } = require('../src/index');

const target = ['-c', 'slack', '--source', 'g2'];
const dates = ['-s', '2025-08-01', '-e', '2025-08-31'];

function fixture(t) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-cli-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const launch = async () => ({
    newContext: async () => ({ newPage: async () => ({}) }),
    close: async () => {}
  });
  const rows = [
    { description: 'Works', sourceReviewId: 'a', date: '2025-08-30', title: 'First' },
    { description: 'Works', sourceReviewId: 'b', date: '2025-09-01', title: 'New' }
  ];
  const g2 = async (page, product, range) => {
    const reviews = rows.filter(row => range.includes(row.date));
    return { reviews, report: { status: 'SUCCESS', extracted: reviews.length } };
  };
  return { outputDir, launch, strategies: { g2 }, now: () => new Date('2025-09-01T08:00Z') };
}

test('legacy CLI arguments seed the first run and --mode incremental resumes it', async t => {
  const deps = fixture(t);
  const full = await execute([...target, ...dates], deps);
  assert.equal(full.report.mode, 'full');
  assert.equal(full.report.inserted, 1);
  const next = await execute([...target, '--mode', 'incremental'], deps);
  assert.equal(next.report.mode, 'incremental');
  assert.equal(next.report.inserted, 1);
  assert.equal(next.report.skipped, 1);
  assert.equal(next.report.checkpointAfter, '2025-09-01');
});

test('CLI requires a company, source and full-load dates, and rejects unknown flags', async t => {
  const deps = fixture(t);
  await assert.rejects(execute(['--source', 'g2', ...dates], deps), /company/);
  await assert.rejects(execute(['--company', 'slack', ...dates], deps), /source/);
  await assert.rejects(execute([...target, '--mode', 'full'], deps), /date/i);
  await assert.rejects(execute([...target, '--unknown'], deps), /unknown/i);
});
