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

// The old fallback key identifies a candidate group, not necessarily one review.
// Keep case and punctuation so genuinely different texts remain recoverable.
function textKey(review) {
  const clean = value => (value || '').trim().replace(/\s+/g, ' ');
  return hash([clean(review.title), clean(review.description)]);
}

function matchReviews(reviews, findCandidates, legacyId) {
  const groups = new Map();
  const unique = new Map();
  for (const review of reviews) {
    const base = legacyId ?? reviewId(review);
    if (legacyId || base.startsWith('native:')) {
      unique.set(base, review);
      continue;
    }

    if (!groups.has(base)) {
      const candidates = findCandidates(base);
      groups.set(base, new Map(candidates.map(row => [textKey(row), row.review_id])));
    }
    const ids = groups.get(base);
    const key = textKey(review);
    // Keep existing IDs, including the first observation stored before this fix.
    if (!ids.has(key)) ids.set(key, ids.size ? base + ':' + key : base);
    unique.set(ids.get(key), review);
  }

  const conflicts = [];
  for (const [fallbackId, ids] of groups) {
    if (ids.size > 1) conflicts.push({ fallbackId, reviewIds: [...ids.values()].sort() });
  }
  return { unique, conflicts };
}

module.exports = { productKey, reviewId, contentHash, matchReviews };
