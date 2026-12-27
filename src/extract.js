const { validDate } = require('./dates');
const { createHash } = require('node:crypto');

const PAGE_TIMEOUT = 15000;

function newReport() {
  return { pages: 0, discovered: 0, extracted: 0, outOfRange: 0, invalidDates: 0, failed: 0 };
}

function stop(report, reason, message) {
  report.reason = reason;
  report.message = message;
  report.status = report.extracted ? 'PARTIAL_SUCCESS' : reason;
}

async function collectCard(card, adapter, range, reviews, report, rejected) {
  report.discovered++;
  const raw = { source: adapter.name };
  try {
    raw.date = await adapter.date(card) ?? null;
    const dated = validDate(raw.date);
    if (dated && !range.includes(raw.date)) {
      report.outOfRange++;
      return;
    }
    const sourceReviewId = (await card.getAttribute('data-review-id'))?.trim();
    if (sourceReviewId) raw.sourceReviewId = sourceReviewId;
    Object.assign(raw, await adapter.fields(card));
    if (!dated || !raw.description) {
      if (!dated) report.invalidDates++;
      else report.failed++;
      rejected.push({ raw, reasons: [dated ? 'DESCRIPTION_REQUIRED' : 'INVALID_DATE'] });
      return;
    }
    reviews.push(raw);
    report.extracted++;
  } catch (error) {
    report.failed++;
    report.firstCardError ??= error.message;
    rejected.push({ raw, reasons: ['EXTRACTION_ERROR'] });
  }
}

async function advance(page, adapter, previous) {
  for (const next of await page.locator(adapter.next).all()) {
    if (!await next.isVisible() || !await next.isEnabled()) continue;
    await next.click({ timeout: PAGE_TIMEOUT });
    await page.waitForFunction(({ selector, previous }) => {
      const cards = Array.from(document.querySelectorAll(selector));
      return cards.length > 0 && JSON.stringify(cards.map(c => c.innerText)) !== previous;
    }, { selector: adapter.card, previous }, { timeout: PAGE_TIMEOUT });
    return true;
  }
  return false;
}

// Each site supplies just its URL, selectors and card readers.
function createScraper(adapter) {
  return async (page, company, range) => {
    const reviews = [];
    const rejected = [];
    const report = newReport();
    const seen = new Set();
    try {
      const response = await page.goto(adapter.url(company), { waitUntil: 'domcontentloaded', timeout: 60000 });
      const status = response?.status();
      if (status >= 400) {
        report.httpStatus = status;
        stop(report, [401, 403].includes(status) ? 'ACCESS_DENIED' : 'HTTP_ERROR', 'HTTP ' + status);
        return { reviews, report, rejected };
      }
      await adapter.prepare?.(page);
      while (true) {
        await page.waitForSelector(adapter.card, { timeout: PAGE_TIMEOUT });
        const cards = page.locator(adapter.card);
        const snapshot = JSON.stringify(await cards.allInnerTexts());
        const key = createHash('sha256').update(snapshot).digest('hex');
        if (seen.has(key)) throw new Error('Repeated review page');
        seen.add(key);
        const elements = await cards.all();
        if (!elements.length) throw new Error('Review cards disappeared');
        for (const card of elements) {
          await collectCard(card, adapter, range, reviews, report, rejected);
        }
        report.pages++;
        if (!await advance(page, adapter, snapshot)) break;
      }
      if (report.failed || report.invalidDates) {
        stop(report, 'FAILED', 'One or more review cards could not be parsed');
      } else {
        report.status = reviews.length ? 'SUCCESS' : 'NO_MATCHING_REVIEWS';
      }
    } catch (error) {
      stop(report, error.name === 'TimeoutError' ? 'TIMEOUT' : 'FAILED', error.message);
    }
    return { reviews, report, rejected };
  };
}

async function text(card, selector, fallback = '') {
  const field = card.locator(selector).first();
  return await field.count() ? (await field.innerText()).trim() || fallback : fallback;
}

async function attribute(card, selector, name) {
  const field = card.locator(selector).first();
  return await field.count() ? field.getAttribute(name) : null;
}

module.exports = { createScraper, text, attribute, newReport };
