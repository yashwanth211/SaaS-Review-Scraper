const { rulesFor, validate } = require('./quality');

// Keep the original payload immutable, even after a successful correction.
function quarantineStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_quarantine (
      id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, source TEXT NOT NULL, product TEXT NOT NULL,
      raw_json TEXT NOT NULL, reasons_json TEXT NOT NULL, rules_json TEXT NOT NULL,
      legacy_review_id TEXT, resolved_run_id TEXT, resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS quarantine_by_run ON review_quarantine(run_id);
  `);
  const insert = db.prepare(`
    INSERT INTO review_quarantine(run_id, source, product, raw_json, reasons_json, rules_json, legacy_review_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  function add(report, { raw, reasons }, legacyId = null) {
    insert.run(report.runId, report.source, report.product, JSON.stringify(raw),
      JSON.stringify(reasons), JSON.stringify(report.rules), legacyId);
  }
  const find = db.prepare('SELECT * FROM review_quarantine WHERE id = ?');
  const resolve = db.prepare(`
    UPDATE review_quarantine SET resolved_run_id = ?, resolved_at = ?
    WHERE id = ? AND resolved_run_id IS NULL
  `);
  return {
    add,
    get: id => find.get(id),
    resolve(id, report) {
      if (resolve.run(report.runId, report.startedAt, id).changes !== 1) {
        throw new Error('Quarantine entry has already been resolved');
      }
    }
  };
}

// Run once for databases created before typed scores. Never delete legacy rows.
function migrate(db, quarantine) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(reviews)').all();
    if (!columns.some(column => column.name === 'quality_valid')) {
      db.exec(`
        ALTER TABLE reviews ADD COLUMN rating_value REAL;
        ALTER TABLE reviews ADD COLUMN rating_max INTEGER;
        ALTER TABLE reviews ADD COLUMN rating_normalized REAL CHECK(rating_normalized BETWEEN 0 AND 100);
        ALTER TABLE reviews ADD COLUMN quality_valid INTEGER NOT NULL DEFAULT 0;
      `);
      const update = db.prepare(`
        UPDATE reviews SET rating_value = ?, rating_max = ?, rating_normalized = ?, quality_valid = ?
        WHERE source = ? AND product = ? AND review_id = ?
      `);
      const startedAt = new Date().toISOString();
      const rules = rulesFor({});
      for (const old of db.prepare('SELECT * FROM reviews').iterate()) {
        const { source, product, review_id: id, title, description, reviewer, rating } = old;
        const raw = { source, product, date: old.review_date, title, description, reviewer, rating };
        if (id.startsWith('native:')) raw.sourceReviewId = id.slice(7);
        const report = { source, product, startedAt, rules, runId: old.last_changed_run };
        const { row, reasons } = validate(raw, report);
        if (reasons.length) quarantine.add(report, { raw, reasons }, id);
        update.run(row.ratingValue, row.ratingMax, row.ratingNormalized, Number(!reasons.length), source, product, id);
      }
    }
    db.exec('CREATE VIEW IF NOT EXISTS clean_reviews AS SELECT * FROM reviews WHERE quality_valid = 1');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { quarantineStore, migrate };
