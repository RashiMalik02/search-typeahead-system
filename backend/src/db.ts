import Database from 'better-sqlite3';
import path from 'path';

const DB_PATH = path.join(__dirname, '../data/typeahead.db');

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('cache_size = -64000'); // 64 MB page cache
    initSchema();
  }
  return db;
}

function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS queries (
      query TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS search_events (
      query       TEXT    NOT NULL,
      hour_bucket INTEGER NOT NULL,
      count       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (query, hour_bucket)
    );

    CREATE INDEX IF NOT EXISTS idx_queries_count ON queries(count DESC);
    CREATE INDEX IF NOT EXISTS idx_events_bucket ON search_events(hour_bucket);
  `);
}

export function loadAllQueries(): Array<{ query: string; count: number }> {
  return getDb()
    .prepare('SELECT query, count FROM queries')
    .all() as Array<{ query: string; count: number }>;
}

export function bulkUpsert(updates: Map<string, number>): void {
  const stmt = getDb().prepare(`
    INSERT INTO queries (query, count) VALUES (?, ?)
    ON CONFLICT(query) DO UPDATE SET count = count + excluded.count
  `);
  const tx = getDb().transaction((entries: [string, number][]) => {
    for (const [query, delta] of entries) {
      stmt.run(query, delta);
    }
  });
  tx([...updates.entries()]);
}

export function recordSearchEvent(query: string): void {
  const hourBucket = Math.floor(Date.now() / (1000 * 3600));
  getDb()
    .prepare(`
      INSERT INTO search_events (query, hour_bucket, count) VALUES (?, ?, 1)
      ON CONFLICT(query, hour_bucket) DO UPDATE SET count = count + 1
    `)
    .run(query, hourBucket);
}

export function getRecentEvents(
  hoursBack: number
): Array<{ query: string; hour_bucket: number; count: number }> {
  const minBucket = Math.floor(Date.now() / (1000 * 3600)) - hoursBack;
  return getDb()
    .prepare('SELECT query, hour_bucket, count FROM search_events WHERE hour_bucket >= ?')
    .all(minBucket) as Array<{ query: string; hour_bucket: number; count: number }>;
}

export function getDbStats(): { queryCount: number; eventCount: number; topQueries: unknown[] } {
  const d = getDb();
  const queryCount = (d.prepare('SELECT COUNT(*) as c FROM queries').get() as { c: number }).c;
  const eventCount = (d.prepare('SELECT COUNT(*) as c FROM search_events').get() as { c: number }).c;
  const topQueries = d
    .prepare('SELECT query, count FROM queries ORDER BY count DESC LIMIT 5')
    .all();
  return { queryCount, eventCount, topQueries };
}
