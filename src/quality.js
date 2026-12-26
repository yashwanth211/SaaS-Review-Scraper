const { validDate } = require('./dates');

function rulesFor(options) {
  const minDescriptionLength = Number(options['min-description-length'] ?? 1);
  if (!Number.isSafeInteger(minDescriptionLength) || minDescriptionLength < 1) {
    throw new Error('Minimum description length must be a positive integer.');
  }
  return { minDescriptionLength, requireRating: Boolean(options['require-rating']) };
}

function score(raw, source, required, reasons) {
  const rating = typeof raw === 'string' ? raw.trim() || null : null;
  const result = { rating, ratingValue: null, ratingMax: null, ratingNormalized: null };
  if (raw != null && typeof raw !== 'string') reasons.push('INVALID_RATING');
  else if (!rating || /^n\/a$/i.test(rating)) {
    if (required) reasons.push('RATING_REQUIRED');
  } else {
    const match = rating.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/);
    const max = source === 'trustradius' ? 10 : 5;
    if (!match || Number(match[2]) !== max || Number(match[1]) > max) {
      reasons.push('INVALID_RATING');
    } else {
      result.ratingValue = Number(match[1]);
      result.ratingMax = max;
      result.ratingNormalized = Math.round(result.ratingValue * 10000 / max) / 100;
    }
  }
  return result;
}

function validate(raw, { source, product, startedAt, rules }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { row: null, reasons: ['INVALID_RECORD'] };
  }
  const reasons = [];
  const field = key => {
    if (raw[key] == null) return null;
    if (typeof raw[key] !== 'string') {
      reasons.push('INVALID_' + key.toUpperCase());
      return null;
    }
    return raw[key].trim() || null;
  };
  for (const [key, expected] of [['source', source], ['product', product]]) {
    if (raw[key] != null && field(key)?.toLowerCase() !== expected) reasons.push(key.toUpperCase() + '_MISMATCH');
  }
  const date = field('date');
  if (!validDate(date)) reasons.push('INVALID_DATE');
  else if (date > startedAt.slice(0, 10)) reasons.push('FUTURE_DATE');
  const description = field('description');
  if (!description || description.length < rules.minDescriptionLength) reasons.push('DESCRIPTION_TOO_SHORT');
  const row = {
    source, product, sourceReviewId: field('sourceReviewId'), date,
    title: field('title'), description, reviewer: field('reviewer'),
    ...score(raw.rating, source, rules.requireRating, reasons)
  };
  return { row, reasons: [...new Set(reasons)] };
}

function assess(reviews, rejected, report) {
  const valid = [];
  const quarantine = [];
  function inspect(raw, errors = []) {
    const { row, reasons } = validate(raw, report);
    const issues = [...new Set([...errors, ...reasons])];
    if (issues.length) quarantine.push({ raw, reasons: issues });
    else valid.push(row);
  }
  for (const review of reviews) inspect(review);
  for (const { raw, reasons } of rejected) inspect(raw, reasons);
  const received = reviews.length + rejected.length;
  report.outOfRange ??= 0;
  report.discovered ??= received + report.outOfRange;
  Object.assign(report, {
    received, valid: valid.length, quarantined: quarantine.length,
    qualityPassRate: received ? Math.round(valid.length * 10000 / received) / 100 : null,
    reconciliationDifference: report.discovered - report.outOfRange - received
  });
  if (report.reconciliationDifference || quarantine.length) {
    report.status = valid.length ? 'PARTIAL_SUCCESS' : 'FAILED';
    report.reason ??= report.reconciliationDifference ? 'RECONCILIATION_FAILED' : 'VALIDATION_FAILED';
    report.message ??= report.reconciliationDifference ? 'Unaccounted review cards' : 'See review_quarantine';
  }
  return { valid, quarantine };
}

module.exports = { rulesFor, validate, assess };
