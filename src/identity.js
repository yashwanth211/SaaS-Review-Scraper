const { createHash } = require('node:crypto');

const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const normalize = value => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();

function productKey(company) {
  const parts = company.split(/[?#]/)[0].split('/').filter(Boolean);
  if (parts.length > 1 && parts.at(-1).toLowerCase() === 'reviews') parts.pop();
  const key = normalize(parts.at(-1));
  if (!key) throw new Error('A product name is required');
  return key;
}

function reviewId(review) {
  const nativeId = String(review.sourceReviewId ?? '').trim();
  if (nativeId) return 'native:' + nativeId;
  const author = normalize(review.reviewer);
  const anonymous = !author || ['anonymous', 'verified user'].includes(author);
  const title = normalize(review.title);
  // No stable author on anonymous cards. A title is less likely to change than a body.
  const hint = anonymous ? (title && title !== 'review' ? title : normalize(review.description)) : null;
  return 'fallback:' + hash([author, review.date, hint]);
}

function contentHash(review) {
  return hash([review.date, review.title, review.description, review.rating, review.reviewer]);
}

module.exports = { productKey, reviewId, contentHash };
