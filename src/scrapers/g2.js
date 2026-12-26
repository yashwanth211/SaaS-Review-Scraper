const { createScraper, text, attribute } = require('../extract');
const { publishedDate } = require('../dates');

module.exports = createScraper({
  name: 'G2',
  url: company => 'https://www.g2.com/products/' + company + '/reviews',
  card: 'article',
  next: 'a:has-text("Next"), [rel="next"]',

  async date(card) {
    const value = await attribute(card, 'meta[itemprop="datePublished"]', 'content');
    return publishedDate(value, 'g2') ?? value;
  },

  async fields(card) {
    return {
      title: await text(card, 'h3', 'Review'),
      description: (await text(card, '[itemprop="reviewBody"]')).replace(/\n/g, ' '),
      reviewer: await text(card, '[itemprop="author"]', 'Anonymous')
    };
  }
});
