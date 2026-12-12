const test = require('node:test');
const assert = require('node:assert/strict');
const { dateRange, publishedDate } = require('../src/dates');

test('an older review must not hide later matches in an unsorted feed', () => {
  const range = dateRange('2025-08-01', '2025-08-31');
  const dates = ['27 October 2025', '29 August 2025', '22 July 2025', '11 August 2025', '28 April 2025'];
  assert.deepEqual(dates.map(d => publishedDate(d, 'capterra')).filter(range.includes),
    ['2025-08-29', '2025-08-11']);
});

test('include both boundaries in the original publication timezone', () => {
  const range = dateRange('2025-08-01', '2025-08-31');
  for (const value of ['2025-08-01T00:00:00+05:30', '2025-08-31T23:59:59.999-07:00']) {
    assert.equal(range.includes(publishedDate(value, 'g2')), true);
  }
  assert.equal(range.includes('2025-09-01'), false);
});

test('handle both TrustRadius day formats and Capterra date labels', () => {
  for (const d of ['November 3, 2025', 'November 03, 2025']) {
    assert.equal(publishedDate(d, 'trustradius'), '2025-11-03');
  }
  assert.equal(publishedDate('Reviewed 29 February 2024', 'capterra'), '2024-02-29');
});

test('missing, malformed and impossible publication dates remain unknown', () => {
  for (const source of ['g2', 'capterra', 'trustradius']) {
    for (const d of [null, undefined, '', 'unknown']) assert.equal(publishedDate(d, source), null);
  }
  for (const d of ['2025-02-29', '2025-02-31T12:00:00Z', '2025-08-01Tbroken']) {
    assert.equal(publishedDate(d, 'g2'), null);
  }
  assert.equal(publishedDate('31 April 2025', 'capterra'), null);
  assert.equal(publishedDate('April 31, 2025', 'trustradius'), null);
});

test('reject invalid, ambiguous and reversed CLI ranges', () => {
  for (const d of ['2025-02-29', '2025-2-01', '20250201', '2025-01-01T12:30Z']) {
    assert.throws(() => dateRange(d, '2025-12-31'), /YYYY-MM-DD/);
  }
  assert.throws(() => dateRange('2025-02-01', '2025-01-01'), /after/);
  assert.ok(dateRange('2025-02-01', '2025-02-01').includes('2025-02-01'));
});
