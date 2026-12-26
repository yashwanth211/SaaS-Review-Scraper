const { createScraper, text, attribute } = require('../extract');
const { publishedDate } = require('../dates');

async function readRating(card) {
  const stars = '.star-rating-component';
  const value = await text(card, stars + ' span.ms-1');
  if (value) return value + '/5';
  const label = await attribute(card, stars, 'aria-label');
  return label ? label.split(' ')[0] + '/5' : 'N/A';
}

module.exports = createScraper({
  name: 'Capterra',
  url: company => company.startsWith('http') ? company : 'https://www.capterra.in/software/' + company,
  card: 'div.review-card',
  next: 'button:has-text("Next")',

  async date(card) {
    const headers = await card.locator('div.text-neutral-90').allInnerTexts();
    return headers.map(header => publishedDate(header, 'capterra')).find(Boolean) ?? headers.join(' ');
  },

  async fields(card) {
    const sections = await card.locator('.text-neutral-99').allInnerTexts();
    return {
      title: await text(card, 'h3', 'Review'),
      description: sections.join('\n').trim(),
      rating: await readRating(card),
      reviewer: await text(card, 'div.fw-600', 'Anonymous')
    };
  }
});
