const { createScraper, text, attribute } = require('../extract');
const { publishedDate } = require('../dates');

module.exports = createScraper({
  name: 'TrustRadius',
  url: company => company.startsWith('http') ? company : 'https://www.trustradius.com/products/' + company + '/reviews',
  card: 'article',
  next: 'a[aria-label="Next Page"], a:has-text("Next")',

  async prepare(page) {
    if (await page.locator('article').count()) return;
    const viewAll = page.locator('a:has-text("View all reviews")').first();
    if (await viewAll.isVisible()) await viewAll.click();
  },

  async date(card) {
    const value = await text(card, '[class*="Header_date"]');
    return publishedDate(value, 'trustradius') ?? value;
  },

  async fields(card) {
    const sections = await card.locator('[class*="ReviewAnswer_longForm"]').allInnerTexts();
    const rating = await attribute(card, '[data-testid="stars-container"]', 'data-rating');
    return {
      title: await text(card, 'h4, [class*="Header_heading"]', 'Review'),
      description: sections.join('\n\n').trim(),
      rating: rating ? rating + '/10' : 'N/A',
      reviewer: await text(card, '[class*="Byline_name"]', 'Verified User')
    };
  }
});
