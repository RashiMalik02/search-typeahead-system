#!/usr/bin/env python3
"""
Dataset ingestion for Search Typeahead.

Default source: wordfreq (English, 150k entries).
Run:  pip install wordfreq
      python3 scripts/ingest.py

Alternative sources are documented in README.md.
"""
import sys
import os
import sqlite3

DB_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'typeahead.db')


def load_wordfreq() -> list[tuple[str, int]]:
    try:
        from wordfreq import top_n_list, word_frequency  # type: ignore
    except ImportError:
        print("ERROR: wordfreq not installed. Run: pip install wordfreq")
        sys.exit(1)

    print("Loading wordfreq — 150,000 English entries…")
    words = top_n_list('en', 150_000)
    rows: list[tuple[str, int]] = []
    for w in words:
        freq = word_frequency(w, 'en')
        count = max(1, round(freq * 1_000_000_000))
        rows.append((w.lower(), count))

    rows.sort(key=lambda x: -x[1])
    print(f"Prepared {len(rows)} rows (max count: {rows[0][1]}, min: {rows[-1][1]})")
    return rows


def write_to_db(rows: list[tuple[str, int]]) -> None:
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    print(f"Writing to {DB_PATH}…")

    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()

    c.executescript("""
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
    """)

    c.execute("DELETE FROM queries")
    c.executemany("INSERT OR REPLACE INTO queries (query, count) VALUES (?, ?)", rows)

    # Create indices after bulk insert (much faster)
    c.executescript("""
        CREATE INDEX IF NOT EXISTS idx_queries_count ON queries(count DESC);
        CREATE INDEX IF NOT EXISTS idx_events_bucket ON search_events(hour_bucket);
    """)

    conn.commit()
    total = c.execute("SELECT COUNT(*) FROM queries").fetchone()[0]
    conn.close()
    print(f"Done. {total:,} queries in database.")


if __name__ == '__main__':
    rows = load_wordfreq()
    write_to_db(rows)
    print("\nIngestion complete! Start the backend with: npm run dev")
