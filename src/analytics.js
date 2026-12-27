const { DatabaseSync } = require('node:sqlite');
const { existsSync } = require('node:fs');
const path = require('node:path');

const reviewMetrics = `
  COUNT(*) AS reviewCount,
  COUNT(rating_normalized) AS ratedCount,
  COUNT(*) - COUNT(rating_normalized) AS unratedCount,
  ROUND(AVG(rating_normalized), 2) AS averageScore`;

const historyMetrics = `
  COUNT(*) AS edits,
  COUNT(ratingDelta) FILTER (WHERE ratingDelta <> 0) AS ratingChanges,
  COUNT(ratingDelta) FILTER (WHERE ratingDelta > 0) AS increases,
  COUNT(ratingDelta) FILTER (WHERE ratingDelta < 0) AS decreases`;

function openAnalyticsDatabase(dbPath) {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    if (error.errcode === 14 && !existsSync(dbPath)) {
      throw new Error(`Review database is missing at ${dbPath}. Import or scrape reviews first.`, { cause: error });
    }
    throw error;
  }
}

function readAnalytics(filters, {
  outputDir = path.join(__dirname, '../output'), dbPath = path.join(outputDir, 'reviews.sqlite'), sources
} = {}) {
  const { product, source } = filters;
  const conditions = [
    ['review.product = ?', product], ['review.source = ?', source]
  ].filter(([, value]) => value !== null);
  const clauses = conditions.map(([clause]) => clause);
  const parameters = conditions.map(([, value]) => value);
  if (sources !== undefined) {
    clauses.push(sources.length ? `review.source IN (${sources.map(() => '?').join(', ')})` : '0');
    parameters.push(...sources);
  }
  const filterSql = clauses.map(clause => `AND ${clause}`).join(' ');
  const db = openAnalyticsDatabase(dbPath);

  try {
    // All queries observe the same state even if ingestion commits during this report.
    db.exec('BEGIN');
    const { objects } = db.prepare(`
      SELECT COUNT(*) AS objects FROM sqlite_schema
      WHERE (type = 'view' AND name = 'clean_reviews')
         OR (type = 'table' AND name = 'review_history')
    `).get();
    if (objects !== 2) {
      throw new Error(`Review database at ${dbPath} is not initialized for analytics. Import or scrape reviews first.`);
    }

    const current = `
      WITH current_reviews AS (
        SELECT substr(review_date, 1, 7) AS month, product, source, rating_normalized
        FROM clean_reviews AS review WHERE 1 = 1 ${filterSql}
      )`;
    const by = columns => db.prepare(`
      ${current}
      SELECT ${columns}, ${reviewMetrics} FROM current_reviews
      GROUP BY ${columns} ORDER BY ${columns}
    `).all(...parameters);
    const ratingDistribution = db.prepare(`
      ${current}, bins(maxScore) AS (VALUES (20), (40), (60), (80), (100))
      SELECT bins.maxScore, COUNT(current_reviews.rating_normalized) AS count
      FROM bins LEFT JOIN current_reviews
        ON current_reviews.rating_normalized <= bins.maxScore
       AND (bins.maxScore = 20 OR current_reviews.rating_normalized > bins.maxScore - 20)
      GROUP BY bins.maxScore ORDER BY bins.maxScore
    `).all(...parameters);

    const changes = `
      WITH edits AS (
        SELECT substr(review.valid_from, 1, 7) AS month,
               review.rating_normalized - prior.rating_normalized AS ratingDelta
        FROM review_history AS review
        JOIN review_history AS prior ON prior.source = review.source
          AND prior.product = review.product AND prior.review_id = review.review_id
          AND prior.version = review.version - 1
        WHERE review.version > 1 ${filterSql}
      )`;
    const result = {
      filters,
      summary: db.prepare(`${current} SELECT ${reviewMetrics} FROM current_reviews`).get(...parameters),
      monthly: by('month'),
      byProduct: by('product'),
      bySource: by('source'),
      byProductSource: by('product, source'),
      ratingDistribution,
      history: {
        ...db.prepare(`${changes} SELECT ${historyMetrics} FROM edits`).get(...parameters),
        monthly: db.prepare(`
          ${changes}
          SELECT month, ${historyMetrics} FROM edits GROUP BY month ORDER BY month
        `).all(...parameters)
      }
    };
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

module.exports = { readAnalytics };
