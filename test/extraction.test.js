const test = require('node:test');
const assert = require('node:assert/strict');
const { dateRange } = require('../src/dates');
const g2 = require('../src/scrapers/g2');
const capterra = require('../src/scrapers/capterra');
const trustradius = require('../src/scrapers/trustradius');

const range = dateRange('2025-08-01', '2025-08-31');
const timeout = () => Object.assign(new Error('Timed out'), { name: 'TimeoutError' });

// Only implement the browser operations used by the three adapters.
function card(date, body = 'Useful product') {
  return {
    async getAttribute() { return null; },
    locator(selector) {
      const isDate = /date|neutral-90/i.test(selector);
      const isBody = /reviewBody|longForm|neutral-99/.test(selector);
      const value = isDate ? date : isBody ? body : 'Example';
      return {
        first() { return this; },
        async count() { return value == null ? 0 : 1; },
        async innerText() { return value; },
        async allInnerTexts() { return value == null ? [] : [value]; },
        async getAttribute(name) { return name === 'content' ? date : '8'; }
      };
    }
  };
}

function browserPage(pages, status = 200, nextControls = []) {
  let index = 0;
  return {
    async goto() { return { status: () => status }; },
    async waitForSelector(selector, options) {
      assert.ok(options.timeout > 0, 'page waits must be bounded');
      if (!pages[index]?.length) throw timeout();
    },
    async waitForTimeout() {},
    async evaluate() {},
    async waitForFunction() { if (!pages[index]?.length) throw timeout(); },
    locator(selector) {
      if (selector.includes('Next')) {
        const controls = (nextControls[index] ?? (index + 1 < pages.length ? [{}] : []))
          .map(({ visible = true, enabled = true }) => ({
            async isVisible() { return visible; },
            async isEnabled() { return enabled; },
            async click() {
              assert.ok(visible && enabled, 'only a visible, enabled Next control can be clicked');
              index++;
            }
          }));
        return {
          first() { return controls[0] ?? { async isVisible() { return false; } }; },
          async all() { return controls; }
        };
      }
      return {
        first() { return this; },
        async all() { return pages[index]; },
        async allInnerTexts() { return ['Page ' + index]; },
        async count() { return pages[index].length; },
        async isVisible() { return false; }
      };
    }
  };
}

for (const [name, scrape, old, valid] of [
  ['G2', g2, '2025-07-22', '2025-08-11T23:59:00-07:00'],
  ['Capterra', capterra, '22 July 2025', '11 August 2025'],
  ['TrustRadius', trustradius, 'July 22, 2025', 'August 11, 2025']
]) {
  test(name + ' keeps valid reviews after older cards and across pages', async () => {
    const page = browserPage([[card(old), card(valid)], [card(valid, 'Second review')]]);
    const { reviews, report } = await scrape(page, 'slack', range);
    assert.deepEqual(reviews.map(r => r.date), ['2025-08-11', '2025-08-11']);
    assert.equal(reviews[1].description, 'Second review');
    assert.equal(report.status, 'SUCCESS');
    assert.equal(report.pages, 2);
    assert.equal(report.discovered, 3);
    assert.equal(report.outOfRange, 1);
    assert.equal(report.extracted, 2);
  });

  test(name + ' distinguishes a valid empty range from invalid dates', async () => {
    const empty = await scrape(browserPage([[card(old)]]), 'slack', range);
    assert.equal(empty.report.status, 'NO_MATCHING_REVIEWS');
    const invalid = await scrape(browserPage([[card(null), card('bad date')]]), 'slack', range);
    assert.equal(invalid.report.status, 'FAILED');
    assert.equal(invalid.report.invalidDates, 2);
    assert.deepEqual(invalid.reviews, []);
  });
}

for (const [name, scrape, date] of [
  ['Capterra', capterra, '11 August 2025'],
  ['TrustRadius', trustradius, 'August 11, 2025']
]) {
  for (const [state, unavailable] of [['hidden', { visible: false }], ['disabled', { enabled: false }]]) {
    test(name + ' follows one enabled, visible Next control after a ' + state + ' match', async () => {
      const page = browserPage([[card(date)], [card(date, 'Second page')]], 200, [
        [unavailable, {}, {}],
        [{ enabled: false }]
      ]);
      const { reviews, report } = await scrape(page, 'slack', range);
      assert.equal(report.status, 'SUCCESS');
      assert.equal(report.pages, 2);
      assert.deepEqual(reviews.map(review => review.description), ['Useful product', 'Second page']);
    });
  }

  test(name + ' completes at a disabled final Next control', async () => {
    const page = browserPage([[card(date)]], 200, [[{ enabled: false }]]);
    const { report } = await scrape(page, 'slack', range);
    assert.equal(report.status, 'SUCCESS');
    assert.equal(report.pages, 1);
  });
}

test('G2 stops on a 403 without waiting for a review or a manual check', async () => {
  const page = browserPage([], 403);
  page.waitForSelector = () => assert.fail('must stop at HTTP denial');
  const { report } = await g2(page, 'slack', range);
  assert.equal(report.status, 'ACCESS_DENIED');
  assert.equal(report.httpStatus, 403);
});

test('G2 selector timeout is bounded and does not claim a CAPTCHA', async () => {
  const { report } = await g2(browserPage([[]]), 'slack', range);
  assert.equal(report.status, 'TIMEOUT');
  assert.equal(report.pages, 0);
});

test('server errors are distinct from an empty range', async () => {
  const { report } = await capterra(browserPage([], 503), 'slack', range);
  assert.equal(report.status, 'HTTP_ERROR');
  assert.equal(report.httpStatus, 503);
});

test('failed cards are counted and do not discard valid reviews', async () => {
  const page = browserPage([[card('11 August 2025'), card(null), card('12 August 2025', ''), {
    locator() { throw new Error('Detached review'); }
  }]]);
  const { report, reviews } = await capterra(page, 'slack', range);
  assert.equal(report.status, 'PARTIAL_SUCCESS');
  assert.equal(report.discovered, 4);
  assert.equal(report.invalidDates, 1);
  assert.equal(report.failed, 2);
  assert.equal(reviews.length, 1);
});

test('a later timeout keeps the first page and exposes why the run stopped', async () => {
  const page = browserPage([[card('11 August 2025')], []]);
  const { report, reviews } = await capterra(page, 'slack', range);
  assert.equal(report.status, 'PARTIAL_SUCCESS');
  assert.equal(report.reason, 'TIMEOUT');
  assert.equal(reviews.length, 1);
});

test('capture a native review identifier when the card provides one', async () => {
  const item = card('11 August 2025');
  item.getAttribute = async name => name === 'data-review-id' ? 'review-97' : null;
  const { reviews } = await capterra(browserPage([[item]]), 'slack', range);
  assert.equal(reviews[0].sourceReviewId, 'review-97');
});

test('bad dates and empty bodies retain recoverable fields for quarantine', async () => {
  const page = browserPage([[card('not a date'), card('12 August 2025', '')]]);
  const { rejected } = await capterra(page, 'slack', range);
  assert.equal(rejected.length, 2);
  assert.equal(rejected[0].raw.date, 'not a date');
  assert.equal(rejected[0].raw.description, 'Useful product');
  assert.equal(rejected[1].raw.date, '2025-08-12');
});
