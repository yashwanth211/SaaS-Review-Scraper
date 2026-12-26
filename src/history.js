const schema = `
  CREATE TABLE review_history (
    source TEXT NOT NULL, product TEXT NOT NULL, review_id TEXT NOT NULL,
    content_hash TEXT NOT NULL, review_date TEXT, title TEXT, description TEXT,
    rating TEXT, reviewer TEXT, last_changed_run TEXT NOT NULL,
    rating_value REAL, rating_max INTEGER,
    rating_normalized REAL CHECK(rating_normalized BETWEEN 0 AND 100),
    quality_valid INTEGER NOT NULL CHECK(quality_valid = 1),
    version INTEGER NOT NULL CHECK(version >= 1),
    valid_from TEXT NOT NULL, valid_to TEXT, is_current INTEGER NOT NULL,
    PRIMARY KEY (source, product, review_id, version),
    CHECK ((is_current = 1 AND valid_to IS NULL) OR (is_current = 0 AND valid_to IS NOT NULL))
  );
  CREATE UNIQUE INDEX review_history_current ON review_history(source, product, review_id)
    WHERE is_current = 1;
`;

const snapshotColumns = `source, product, review_id, content_hash, review_date, title, description,
  rating, reviewer, last_changed_run, rating_value, rating_max, rating_normalized, quality_valid`;

function initialize(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // The table and its baseline are created atomically, once per database.
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'review_history'").get();
    if (!exists) db.exec(schema);
    const insert = db.prepare(`
      INSERT INTO review_history (${snapshotColumns}, version, valid_from, valid_to, is_current)
      SELECT ${snapshotColumns}, ?, ?, NULL, 1 FROM clean_reviews
      WHERE source = ? AND product = ? AND review_id = ?
    `);
    if (!exists) {
      const migratedAt = new Date().toISOString();
      const baseline = db.prepare(`
        SELECT clean.source, clean.product, clean.review_id, runs.started_at
        FROM clean_reviews AS clean
        LEFT JOIN ingestion_runs AS runs ON runs.run_id = clean.last_changed_run
      `);
      for (const { source, product, review_id, started_at } of baseline.iterate()) {
        const timestamp = Date.parse(started_at);
        const validFrom = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : migratedAt;
        insert.run(1, validFrom, source, product, review_id);
      }
    }
    db.exec('COMMIT');
    return insert;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function historyStore(db) {
  const insert = initialize(db);
  const current = db.prepare(`
    SELECT version, valid_from FROM review_history
    WHERE source = ? AND product = ? AND review_id = ? AND is_current = 1
  `);
  const close = db.prepare(`
    UPDATE review_history SET valid_to = ?, is_current = 0
    WHERE source = ? AND product = ? AND review_id = ? AND version = ?
  `);

  return {
    append(source, product, id, startedAt) {
      const previous = current.get(source, product, id);
      const timestamp = Date.parse(startedAt);
      const effective = previous ? Math.max(timestamp, Date.parse(previous.valid_from) + 1) : timestamp;
      const validFrom = new Date(effective).toISOString();
      if (previous) close.run(validFrom, source, product, id, previous.version);
      insert.run((previous?.version ?? 0) + 1, validFrom, source, product, id);
    }
  };
}

module.exports = { historyStore };
