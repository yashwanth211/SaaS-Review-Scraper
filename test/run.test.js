const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/run');

const options = { company: 'slack', source: 'g2', start_date: '2025-01-01', end_date: '2025-12-31' };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t, status) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-test-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const browser = {
    closed: false,
    async newContext() { return { newPage: async () => ({}) }; },
    async close() { this.closed = true; }
  };
  const reviews = ['SUCCESS', 'PARTIAL_SUCCESS'].includes(status) ? [{ title: 'Saved', date: '2025-02-10', description: 'Works' }] : [];
  const scrape = async () => ({ reviews, report: { status, extracted: reviews.length } });
  return { outputDir, dbPath: ':memory:', browser, launch: async () => browser, strategies: { g2: scrape } };
}

test('a second run keeps the previous data and report', async t => {
  const deps = fixture(t, 'SUCCESS');
  const first = await run(options, deps);
  const second = await run(options, deps);
  assert.equal(first.exitCode, 0);
  assert.ok(deps.browser.closed);
  assert.notEqual(first.dataPath, second.dataPath);
  assert.equal(fs.readdirSync(deps.outputDir).length, 4);
  assert.deepEqual(read(first.dataPath).map(row => row.title), ['Saved']);
  assert.equal(read(first.reportPath).status, 'SUCCESS');
});

test('a verified empty range writes [] and exits successfully', async t => {
  const result = await run(options, fixture(t, 'NO_MATCHING_REVIEWS'));
  assert.equal(result.exitCode, 0);
  assert.deepEqual(read(result.dataPath), []);
});

test('partial extraction saves usable data but exits nonzero', async t => {
  const result = await run(options, fixture(t, 'PARTIAL_SUCCESS'));
  assert.equal(result.exitCode, 1);
  assert.equal(read(result.dataPath).length, 1);
  assert.equal(read(result.reportPath).status, 'PARTIAL_SUCCESS');
});

test('access denial produces only a failure report', async t => {
  const deps = fixture(t, 'ACCESS_DENIED');
  const result = await run(options, deps);
  assert.equal(result.exitCode, 1);
  assert.equal(read(result.reportPath).status, 'ACCESS_DENIED');
  assert.equal(fs.readdirSync(deps.outputDir).length, 1);
});

test('context failure closes the browser and records the cause', async t => {
  const deps = fixture(t);
  deps.browser.newContext = async () => { throw new Error('Context failed'); };
  const result = await run(options, deps);
  assert.ok(deps.browser.closed);
  assert.equal(result.exitCode, 1);
  assert.match(read(result.reportPath).message, /Context failed/);
});

test('invalid CLI input never starts a browser', async t => {
  const deps = fixture(t);
  deps.launch = async () => assert.fail('unexpected launch');
  await assert.rejects(run({ ...options, source: 'constructor' }, deps), /source/i);
  await assert.rejects(run({ ...options, start_date: '2025-02-31' }, deps), /YYYY-MM-DD/);
});
