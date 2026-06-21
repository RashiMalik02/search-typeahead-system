# Design Decisions — Search Typeahead System

Every major choice explained: what I picked, what I rejected, and why.

---

## 1. Primary Data Store — SQLite with WAL mode

### What it is
SQLite is an embedded relational database — it runs inside the application process, not as a separate server. The database is a single file (`backend/data/typeahead.db`).

### Why SQLite (not PostgreSQL, MySQL, Redis alone, or plain JSON)

| Option | Why rejected |
|--------|-------------|
| PostgreSQL/MySQL | Requires a separate server process; massive operational overhead for a single-machine assignment demo. No benefit we'd actually use. |
| Redis alone | Redis is in-memory only by default — it's a cache/ephemeral store. Losing the process means losing all query counts. We need durability. |
| Plain JSON file | No atomic updates, no concurrent access safety, no indexing. Would corrupt under concurrent writes. |
| SQLite | Zero-ops, single file, ACID-compliant, supports concurrent reads, and `better-sqlite3` is the fastest Node.js SQLite driver (synchronous, avoids event-loop overhead). |

### WAL mode (`PRAGMA journal_mode = WAL`)
By default, SQLite uses a "rollback journal" that locks the database for both reads and writes during a write. **WAL (Write-Ahead Log)** separates this:
- Reads never block writes; writes never block reads.
- Writers append to a separate WAL file; readers see a consistent snapshot.
- The WAL is periodically checkpointed (merged) back into the main database file.

This matters because our `/suggest` reads and batch-write flushes happen concurrently. Without WAL, every batch flush would lock out all typeahead queries for the duration of the write.

### Schema design

```sql
queries (query TEXT PRIMARY KEY, count INTEGER)
-- One row per unique query. count is the all-time total.

search_events (query TEXT, hour_bucket INTEGER, count INTEGER, PRIMARY KEY (query, hour_bucket))
-- One row per (query, hour). Used exclusively for trending score computation.
-- hour_bucket = floor(unix_timestamp / 3600) — an integer that identifies the hour.
```

**Why two tables?** `queries` is the primary ranking signal (total popularity, e.g. "iphone" has been searched 1M times). `search_events` is the recency signal — it tracks how much a query was searched *in each specific hour over the last 24h*. Keeping them separate means:
- Trending computation reads only `search_events` (small, time-bounded).
- Count updates write only to `queries`.
- No schema coupling between the two concerns.

**Index on `queries(count DESC)`**: speeds up any query that needs the globally most popular results (though the trie bypasses this for prefix lookups).

---

## 2. Trie — The Core Data Structure for Suggestions

### What a trie is
A trie (prefix tree) is a tree where each edge represents one character, and the path from root to a node spells out a string. Each leaf (or marked interior node) represents a complete query.

```
root
├── 'i' → node
│   └── 'p' → node
│       └── 'h' → node
│           └── 'o' → node
│               └── 'n' → node
│                   └── 'e' → {query: "iphone", count: 892341}
│                       └── ' ' → ...
└── 'j' → node
    └── 'a' → node
        └── 'v' → ...
```

### Why a trie (not these alternatives)

**Alternative 1 — SQL `LIKE 'prefix%'` query:**
Every `/suggest` request would hit the database:
```sql
SELECT query, count FROM queries WHERE query LIKE 'iph%' ORDER BY count DESC LIMIT 10;
```
Even with an index, this requires a full index scan for the prefix range. At 150k rows with sub-5ms SLA, this is marginal even with caching — and without cache it's too slow for interactive typeahead.

**Alternative 2 — Sorted array + binary search:**
Sort all queries alphabetically. Binary search finds the first entry starting with the prefix in O(log N). Scan forward to collect all matches.
- **Pro**: O(log N) to find start position.
- **Con**: Collecting all matches still requires scanning an arbitrary number of entries. Sorting by count for the result requires a second pass. Complex to maintain as counts change.

**Alternative 3 — Full-text search (SQLite FTS5):**
FTS5 is designed for word-boundary token search, not prefix search. "iph" would not match "iphone" unless the query is specifically a prefix query — and the FTS inverted index isn't designed for this access pattern.

**Trie advantages:**
- Lookup is O(|prefix|) — independent of dataset size. Looking up "iph" takes exactly 3 character lookups, whether the dataset has 1k or 10M entries.
- All matching entries live in the subtree rooted at the prefix node. One DFS collects them.
- Entirely in-memory — no disk I/O on reads (once loaded at startup).

**Trie trade-offs:**
- High memory usage: ~50–150 MB for 150k entries (each `TrieNode` has a `Map<string, TrieNode>`).
- Write complexity: updating a count in the trie requires finding the node (O(|query|)), not just an array index write.
- The in-memory trie is not durable — on crash, counts since the last SQLite flush are lost (the batch-write trade-off, described in §6).

### Implementation details

Each node stores:
```typescript
{
  children: Map<string, TrieNode>,  // one entry per character
  query: string | null,             // non-null only for end nodes
  count: number                     // 0 for non-end nodes
}
```

A separate `queryMap: Map<string, TrieNode>` enables O(1) count updates by query string, instead of re-walking the trie on every batch flush.

**DFS with a candidate cap (2000):** For very short prefixes like "a", the subtree could contain tens of thousands of matches. We cap collection at 2000 candidates, sort by count, and take the top 10. This bounds memory allocation per request. A production system would use a min-heap during DFS (prune branches where subtree max count < heap min), but that requires storing `maxCountInSubtree` at each node — over-engineering for this scope.

### Startup load
```typescript
const queries = loadAllQueries(); // one SQL SELECT *
for (const { query, count } of queries) trie.insert(query, count);
```
At 150k entries with avg length ~8 chars: ~1.2M node operations, completes in ~300–600ms. The server doesn't accept requests until this finishes.

---

## 3. Why We Need a Cache

Without caching:
- Every `/suggest?q=iph` walks the trie, collects up to 2000 nodes, sorts, returns top 10.
- This is ~5–15ms per request.
- At 100 concurrent users all typing at once: 100 trie traversals per keystroke, potentially hitting the same "iph" prefix repeatedly.

With cache:
- First request for "iph": trie walk (~10ms) → store in Redis.
- All subsequent requests for "iph" within 60s: Redis GET (~0.5ms).
- 95%+ of traffic at steady state is cache hits at sub-2ms latency.

The cache stores the **computed suggestion list** (serialized JSON), not raw data. This means Redis doesn't need to understand the trie or sorting — it's purely a key-value store for pre-computed results.

**Cache key design:** `suggest:<prefix>` for standard ranking, `suggest:trending:<prefix>` for recency-weighted ranking. The two are cached separately because they produce different result orderings.

---

## 4. Cache Layer — Redis

### Why Redis (not in-process Map, Memcached, or another DB)

| Option | Why rejected / chosen |
|--------|----------------------|
| In-process `Map<string, string>` | Works on one machine, zero network cost — but it's not distributed. One process = one Map. Add a second backend process and they have separate caches; your "distributed cache" claim falls apart. The assignment explicitly grades "distributed cache using consistent hashing." |
| Memcached | Simpler protocol, slightly faster for pure get/set, but less ecosystem support in Node.js and no data structures beyond strings. Redis is the industry standard and the assignment expects it. |
| Another SQLite table | Would be fast for reads but adds write load to the primary store and blurs the separation between durable data and ephemeral cache. |
| Redis | External process: cache is truly independent of the application. Supports key expiry (`SETEX`), is fast (sub-millisecond on localhost), and running three instances as Docker containers is trivial. |

### Why three separate instances (not Redis Cluster)
Redis Cluster is the production solution for horizontal scaling — it distributes keys across shards automatically. But we want to implement the consistent hashing logic ourselves, which is the graded component. If we used Redis Cluster, Redis would handle sharding transparently and we'd have nothing to show the examiner.

Three standalone Redis instances on different ports (6379/6380/6381) are independent processes with no communication between them. Our application code decides which one to talk to for any given key — this is where consistent hashing lives.

---

## 5. Consistent Hashing — How and Why

### The problem with naive `hash(key) % N`
Suppose you have 3 nodes and you route keys as `hash(key) % 3`.

If you add a 4th node, the formula becomes `hash(key) % 4`. Suddenly, almost every key maps to a different node than before — roughly 75% of cached keys need to be invalidated and re-fetched. This is called "cascading cache misses" and in production it can trigger a thundering herd that crashes your origin servers.

### The consistent hashing ring
Instead of `% N`, imagine a circular number line from 0 to 2^32 (a "ring"). Hash each node to a position on this ring. To look up a key:
1. Hash the key to a position on the ring.
2. Walk clockwise until you hit a node.
3. That node owns the key.

```
       0 / 2^32
           │
     redis-3 (90°)
    ╱              ╲
redis-2 (200°)    redis-1 (330°)
           │
           │
```

Now if you add a 4th node at position 150°, only keys between 90° and 150° (previously owned by redis-3 that are now closer to the new node) need to be invalidated. All other keys continue to map to the same node. **Only 1/N of keys remap** on average.

### Virtual nodes (150 per physical node)
With 3 physical nodes and 3 ring positions, key distribution can be very uneven — one node might get 70% of keys just due to where they land on the ring. Virtual nodes solve this:

For each physical node, insert `VIRTUAL_NODES` (150) entries at different ring positions, hashed from `"nodeid:vnode:0"`, `"nodeid:vnode:1"`, ..., `"nodeid:vnode:149"`. This gives 450 total ring positions for 3 nodes, distributed roughly evenly. Each physical node now "owns" ~33% of the ring.

**Why 150?** Empirically, 100–150 virtual nodes gives good statistical uniformity without excessive memory for the ring array. 10 virtual nodes shows noticeable imbalance; 1000 is waste.

### Our implementation (`cache.ts`)

```typescript
// Building the ring
for (let i = 0; i < 150; i++) {
  const hash = md5(`${nodeId}:vnode:${i}`).readUInt32BE(0); // 32-bit unsigned
  ring.push({ hash, nodeId });
}
ring.sort((a, b) => a.hash - b.hash); // clockwise order

// Lookup: binary search for first entry with hash >= keyHash
let lo = 0, hi = ring.length;
while (lo < hi) {
  const mid = (lo + hi) >> 1;
  if (ring[mid].hash < keyHash) lo = mid + 1;
  else hi = mid;
}
const idx = lo % ring.length; // wrap if past end → clockwise wrap
```

**Hash function**: MD5 first 4 bytes → unsigned 32-bit integer. MD5 is used for distribution quality only (not security). It gives good uniformity with almost no collisions on short node ID strings.

### Cache-aside pattern (how reads work)
```
Request arrives for prefix "iph"
  │
  ├─ hash("iph") → Redis-2
  │
  ├─ Redis-2 GET "suggest:iph"
  │       │
  │    HIT │ MISS
  │       │   │
  │  return│   ├─ walk Trie from "iph"
  │   JSON │   ├─ sort, take top 10
  │       │   ├─ Redis-2 SETEX "suggest:iph" 60 <json>
  │       │   └─ return JSON
  │       │
  └───────┴── respond to client
```

**Why not write-through or write-behind?** Write-through updates the cache immediately on every count change. Since counts change via batch flush (not per-request), write-through would require invalidating cache entries on every flush — complex to implement correctly and not necessary when TTL handles staleness acceptably.

---

## 6. Cache Invalidation

### Strategy used: TTL (Time-To-Live)
Every cache entry is set with `SETEX key 60 value` — it expires automatically after 60 seconds.

**Why TTL is sufficient here:**
- Suggestions are inherently eventually consistent. A user typing "iph" doesn't need to see a count that updated 3 seconds ago; they need to see the right top-10, which changes only as batch flushes accumulate.
- 60s matches our batch flush interval (5s), so at worst a user sees a count that's ~65s stale. For a typeahead system this is imperceptible.
- The alternative — explicit invalidation on every batch flush — would require knowing which prefixes to invalidate for each updated query. "iphone" would require invalidating "i", "ip", "iph", "ipho", "iphon", "iphone" — 6 cache deletes per flush per query. At 100 unique queries per flush, that's 600 Redis DEL calls. TTL is simpler and cheaper.

### Trending invalidation (explicit)
After every `/search` POST, we call `invalidateTrendingCache()` to clear the in-memory trending score cache (10s TTL). This ensures the trending panel updates promptly after a search.

We also call `cacheDelete` on the trending cache keys for the submitted query's prefixes — so `/suggest?trending=true` shows fresh results immediately after a popular search.

---

## 7. Batch Writes

### The problem with synchronous writes
Without batching:
```
POST /search {query: "iphone"}
  → UPDATE queries SET count = count + 1 WHERE query = 'iphone'
```
Every search triggers one SQLite write. At 1000 searches/minute, that's 1000 individual writes per minute. SQLite handles this, but each write acquires an exclusive lock, serializes against other writes, and syncs to disk (even with `synchronous = NORMAL`).

### The batch writer
```typescript
// In-memory queue: query → pending increment
const queue: Map<string, number> = {};

// Enqueue (called per search, no DB touch)
queue.set(query, (queue.get(query) ?? 0) + 1);

// Flush (called every 5s or when queue hits 100 items)
for (const [query, delta] of queue) {
  db.run("INSERT ... ON CONFLICT DO UPDATE SET count = count + ?", delta);
}
```

**Key optimization — aggregation before write:** If "iphone" is searched 50 times in 5 seconds, the queue holds `{ "iphone": 50 }`. The flush does one write (`UPDATE count += 50`), not 50 writes. This is the core of the write reduction.

**Two flush triggers:**
1. **Time-based**: every 5 seconds (`setInterval`). Ensures writes are bounded in staleness even during low traffic.
2. **Size-based**: when queue reaches 100 unique queries. Prevents memory growth during traffic spikes.

**The `unref()` call:** `timer.unref()` tells Node.js not to keep the event loop alive just for this interval. The server can still shut down cleanly without the timer blocking exit.

### Failure trade-off (crash before flush)
If the process crashes with 50 pending searches in the queue:
- Those 50 increments are **lost** — they never reached SQLite.
- The `search_events` rows *are* saved (written immediately in `recordSearchEvent`), so trending computation remains accurate.
- The Trie count for "iphone" would be 50 less than reality until the next restart (when it reloads from SQLite).

**What a production system does:**
- Use a durable queue (Redis list with `RPUSH`/`BLPOP`, or a Kafka topic) instead of an in-memory Map.
- Shorten the flush interval to 1–2s and accept slightly higher write load.
- Use SQLite WAL with `synchronous = FULL` to guarantee flush-to-disk durability.

For this assignment, we explicitly accept eventual consistency on crashes in exchange for simplicity.

---

## 8. Trending Searches

### Basic ranking (60% version)
Sort matching suggestions by `count` descending. Simple, correct for all-time popularity. Problem: a query that spiked once (e.g., "superbowl" in February) stays permanently near the top even in June.

### Recency-aware ranking (20% bonus)

**Step 1 — Track hourly buckets:**
```sql
search_events (query, hour_bucket, count)
```
`hour_bucket = floor(unix_ms / 3_600_000)` — an integer identifying the hour. So "iphone" searched 30 times in hour 478,210 and 12 times in hour 478,211 gives two rows.

**Step 2 — Exponential decay weighting:**
```typescript
for each event (query, hour_bucket, count):
  hoursAgo = currentHour - hour_bucket
  weight = 0.85 ^ hoursAgo  // 15% decay per hour
  recencyScore[query] += count * weight
```

`0.85^0 = 1.0` (current hour, full weight)  
`0.85^1 = 0.85` (1 hour ago)  
`0.85^6 = 0.38` (6 hours ago)  
`0.85^24 = 0.02` (24 hours ago — nearly zero)

Events from 24 hours ago contribute ~2% of their original weight. A query that spiked once and wasn't searched since will have its recency score decay to near zero after 24 hours.

**Step 3 — Blended score:**
```typescript
score = 0.4 * log(totalCount + 1)   // historical popularity (α = 0.4)
      + 0.6 * recencyScore           // recent activity (β = 0.6)
```

- `log(totalCount + 1)` prevents a query with 1M total searches from permanently dominating even with zero recent activity. The log compresses the range.
- `β > α` (0.6 vs 0.4) biases toward recency. You can tune these for different "freshness vs. stability" trade-offs.

**How it avoids permanent over-ranking:** The decay ensures that a query's recency score approaches zero unless it keeps getting searched. After 24h of silence, a previously trending query falls back to being ranked purely by `log(count)`.

**Cache invalidation for trending:** After every `POST /search`, we invalidate the in-memory trending score cache (10s TTL). The Redis cache for `suggest:trending:<prefix>` is also deleted for the submitted query's prefixes, so the next request recomputes fresh rankings.

**Trade-offs:**
- **Freshness vs. latency**: hourly buckets give 1-hour granularity. Finer granularity (per-minute) would be fresher but creates more rows.
- **Window size**: 24h captures daily cycles. A 7-day window is better for detecting weekly patterns but the DB query is slower.
- **Complexity**: the scoring logic adds a `getRecentEvents` DB query per trending computation. Mitigated by the 10s in-memory cache of trending scores (`cachedScores`).

---

## 9. Frontend — Debouncing

### What debouncing does
Without debouncing, typing "iphone" fires 6 API requests: one per character (`i`, `ip`, `iph`, `ipho`, `iphon`, `iphone`). If the user types at 200ms per character, that's 6 requests in 1.2 seconds — many of which are useless because the previous one is still in-flight or the result is immediately superseded.

With a 300ms debounce:
```typescript
// only fires after 300ms of silence
const debouncedInput = useDebounce(input, 300);
```
If the user types faster than 300ms between characters, intermediate requests are cancelled and only the final state fires.

**Why 300ms?** Google's research suggests users perceive latency below ~200ms as "instant." At 300ms debounce with sub-5ms cache hit latency, the total time from stopping typing to seeing suggestions is ~305ms — imperceptibly close to instant, while saving 60-80% of API calls.

**Cancellation pattern:** Each `useEffect` run returns a cleanup function that sets `cancelled = true`. If the debounced value changes before the fetch completes, the in-flight fetch's `.then()` is a no-op (it checks `cancelled` before calling `setSuggestions`). This prevents stale responses from overwriting newer results.

---

## 10. API Design Rationale

### `GET /suggest` (not POST)
Suggestions are reads. HTTP GET is correct for idempotent reads — it's cacheable by proxies, shows up in browser history cleanly, and is the convention for search APIs.

### `POST /search` (not GET)
Search submission has a side effect (count update). HTTP POST is correct for non-idempotent operations with state mutations.

### `/cache/debug` as a separate endpoint
Debugging instrumentation shouldn't be mixed into the primary API. A dedicated endpoint also lets us expose ring topology and hit/miss stats without cluttering the suggestion response for every user.

### Separation of `trending` vs `suggest`
`GET /trending` is a global list — no prefix, top N across all queries. `GET /suggest?trending=true` is prefix-filtered with trending-aware ranking. Separating them means the trending panel (always visible) doesn't re-query the suggestion API.

---

## 11. Technology Choices Summary

| Concern | Choice | Key reason |
|---------|--------|-----------|
| Runtime | Node.js + TypeScript | Async I/O matches Redis/network calls; strict types catch bugs at compile time |
| HTTP framework | Fastify | Faster than Express; TypeScript-first generics for request types |
| Database | SQLite + better-sqlite3 | Zero-ops, ACID, synchronous API fits Node.js well (no callback pyramid) |
| Suggestion structure | Trie (in-memory) | O(prefix-length) lookup independent of dataset size |
| Cache | Redis × 3 | External, durable enough (append-only log optional), fast, industry standard |
| Cache distribution | Consistent hashing (hand-rolled) | Required by rubric; teaches the ring concept directly |
| Cache invalidation | TTL (60s) | Simple, sufficient for eventual consistency; explicit invalidation for trending |
| Write reduction | In-memory batch queue | Aggregates per-query before single DB write; halts cleanly with `unref()` |
| Trending | Hourly buckets + exponential decay | Tracks recency without unbounded storage; decays naturally |
| Frontend | React + Vite | Fast HMR, TypeScript support, minimal configuration |
| Debounce | 300ms | Reduces API calls by ~70% for typical typing speed |
