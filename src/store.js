const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { matchReviews, contentHash } = require('./identity');
const { quarantineStore, migrate } = require('./quarantine');
const { historyStore } = require('./history');
const { nextCheckpoint } = require('./window');

const schema = `
  CREATE TABLE IF NOT EXISTS reviews (
    source TEXT NOT NULL, product TEXT NOT NULL, review_id TEXT NOT NULL,
    content_hash TEXT NOT NULL, review_date TEXT, title TEXT, description TEXT,
    rating TEXT, reviewer TEXT, last_changed_run TEXT NOT NULL,
    PRIMARY KEY (source, product, review_id)
  );
  CREATE TABLE IF NOT EXISTS ingestion_runs (
    run_id TEXT PRIMARY KEY, source TEXT NOT NULL, product TEXT NOT NULL,
    mode TEXT NOT NULL, started_at TEXT NOT NULL, start_date TEXT NOT NULL,
    end_date TEXT NOT NULL, status TEXT NOT NULL, inserted INTEGER NOT NULL,
    updated INTEGER NOT NULL, skipped INTEGER NOT NULL, report_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ingestion_checkpoints (
    source TEXT NOT NULL, product TEXT NOT NULL, through_date TEXT NOT NULL,
    run_id TEXT NOT NULL, PRIMARY KEY (source, product)
  );
`;

function openStore(filename) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(schema);
    return createStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function createStore(db) {
  const quarantine = quarantineStore(db);
  migrate(db, quarantine);
  const history = historyStore(db);
  const readCheckpoint = db.prepare(
    'SELECT through_date FROM ingestion_checkpoints WHERE source = ? AND product = ?'
  );
  const checkpoint = (source, product) => readCheckpoint.get(source, product)?.through_date ?? null;
  const advance = db.prepare(`
    INSERT INTO ingestion_checkpoints (source, product, through_date, run_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(source, product) DO UPDATE SET through_date = excluded.through_date, run_id = excluded.run_id
  `);
  // The fallback prefix contains only "fallback:" and a fixed-length hex digest.
  const candidates = db.prepare(`
    SELECT review_id, title, description FROM reviews
    WHERE source = ? AND product = ? AND review_id GLOB ?
  `);
  const lookup = db.prepare(
    'SELECT content_hash, quality_valid FROM reviews WHERE source = ? AND product = ? AND review_id = ?'
  );
  const upsert = db.prepare(`
    INSERT INTO reviews (source, product, review_id, content_hash, review_date, title,
                         description, rating, reviewer, last_changed_run, rating_value,
                         rating_max, rating_normalized, quality_valid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(source, product, review_id) DO UPDATE SET
      content_hash = excluded.content_hash, review_date = excluded.review_date,
      title = excluded.title, description = excluded.description, rating = excluded.rating,
      reviewer = excluded.reviewer, last_changed_run = excluded.last_changed_run,
      rating_value = excluded.rating_value, rating_max = excluded.rating_max,
      rating_normalized = excluded.rating_normalized, quality_valid = 1
  `);
  const log = db.prepare(`
    INSERT INTO ingestion_runs (run_id, source, product, mode, started_at, start_date, end_date,
                                status, inserted, updated, skipped, report_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function record(report) {
    log.run(report.runId, report.source, report.product, report.mode, report.startedAt,
      report.startDate, report.endDate, report.status, report.inserted, report.updated,
      report.skipped, JSON.stringify(report));
  }

  function ingest({ valid: reviews, quarantine: rejects }, report, complete, publish, correction) {
    const { source, product, runId } = report;
    // Never hold the database lock while navigating a site.
    db.exec('BEGIN IMMEDIATE');
    try {
      // Resolve identities under the same write lock as the upserts.
      const { unique, conflicts } = matchReviews(
        reviews, base => candidates.all(source, product, base + '*'), correction?.legacy_review_id
      );
      report.identityConflicts = conflicts;
      const counts = { inserted: 0, updated: 0, skipped: reviews.length - unique.size };
      for (const rejection of rejects) quarantine.add(report, rejection);
      if (correction) quarantine.resolve(correction.id, report);
      for (const [id, row] of unique) {
        const hash = contentHash(row);
        const existing = lookup.get(source, product, id);
        if (existing?.quality_valid && existing.content_hash === hash) {
          counts.skipped++;
          continue;
        }
        upsert.run(source, product, id, hash, row.date ?? null, row.title ?? null,
          row.description ?? null, row.rating ?? null, row.reviewer ?? null, runId,
          row.ratingValue, row.ratingMax, row.ratingNormalized);
        history.append(source, product, id, report.startedAt);
        if (existing) counts.updated++;
        else counts.inserted++;
      }

      const accounted = counts.inserted + counts.updated + counts.skipped + rejects.length + report.outOfRange;
      if (report.discovered - accounted !== report.reconciliationDifference) {
        throw new Error('Storage counts do not reconcile with validation');
      }
      const before = checkpoint(source, product);
      const after = complete ? nextCheckpoint(before, report) : before;
      if (after !== before) advance.run(source, product, after, runId);
      Object.assign(report, counts, { checkpointBefore: before, checkpointAfter: after });
      record(report);
      // A failed JSON export must not make a future run skip this window.
      const paths = publish([...unique.values()]);
      db.exec('COMMIT');
      return paths;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { checkpoint, ingest, rejection: quarantine.get, close: () => db.close() };
}

module.exports = { openStore };
