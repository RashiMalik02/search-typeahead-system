# Search Typeahead System

A full-stack search typeahead with distributed caching, consistent hashing, batch writes, and trending searches.

## Architecture

```
Browser (React + Vite :3000)
         │
         │ GET /suggest   POST /search   GET /trending
         ▼
  Fastify API Server (:3001)
         │
    ┌────┴────────────────────┐
    │                         │
  Trie (in-memory)     Consistent Hash Ring
  loaded from SQLite          │
    │                 ┌───────┼───────┐
    │             Redis-1  Redis-2  Redis-3
    │            (:6379)  (:6380)  (:6381)
    │
  SQLite (better-sqlite3, WAL mode)
  ├── queries table      (query, count)
  └── search_events table (query, hour_bucket, count)
```

**Request flow for `/suggest?q=iph`:**
1. Hash "iph" → land on e.g. Redis-2
2. Cache hit → return immediately (⚡)
3. Cache miss → walk Trie from "iph" → collect & sort by count → store in Redis-2 (TTL 60s) → return (🌳)

**Request flow for `/search` body `{query:"iphone"}`:**
1. Write to `search_events` table (immediate, for trending freshness)
2. Enqueue in in-memory batch queue
3. On flush (every 5s or 100 items): `bulkUpsert` to `queries` table + update Trie counts

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 18+ |
| Python | 3.9+ |
| Docker + Docker Compose | any recent |

## Setup

### 1. Start Redis nodes
```bash
cd search-typeahead
docker compose up -d
```
Verify: `docker compose ps` — all three containers should be `running`.

### 2. Ingest dataset
```bash
pip install wordfreq
cd backend
python3 scripts/ingest.py
```
Loads 150,000 English words with frequency counts into `backend/data/typeahead.db`.

### 3. Install & run backend
```bash
cd backend
npm install
npm run dev
```
Server starts on **http://localhost:3001**.  
On first boot it loads the full Trie from SQLite (~0.5s for 150k entries).

### 4. Install & run frontend
```bash
cd frontend
npm install
npm run dev
```
Opens on **http://localhost:3000**.

## API Reference

### `GET /suggest?q=<prefix>&trending=<bool>`
Returns up to 10 prefix-matching suggestions.

| Query param | Default | Description |
|-------------|---------|-------------|
| `q` | (required) | Prefix to match |
| `trending` | `false` | Use recency-blended ranking |

**Response:**
```json
{
  "suggestions": [
    { "query": "iphone", "count": 892341 },
    { "query": "iphone 15", "count": 412000 }
  ],
  "latencyMs": 1,
  "source": "cache",
  "cacheNode": "redis-2"
}
```

### `POST /search`
Submit a search (dummy response + count update).

**Body:** `{ "query": "iphone 15 pro" }`

**Response:** `{ "message": "Searched" }`

### `GET /cache/debug?prefix=<prefix>`
Shows which Redis node owns the prefix and whether it was a cache hit.

**Response:**
```json
{
  "prefix": "iph",
  "assignedNode": "redis-2",
  "cacheHit": true,
  "cachedData": [...],
  "allNodeStats": {
    "redis-1": { "hits": 42, "misses": 18, "hitRate": "70.0%" },
    "redis-2": { "hits": 55, "misses": 20, "hitRate": "73.3%" },
    "redis-3": { "hits": 38, "misses": 15, "hitRate": "71.7%" }
  }
}
```

### `DELETE /cache?prefix=<prefix>`
Manually evict a prefix from cache (useful for testing).

### `GET /trending?limit=<n>`
Top trending queries by blended score (historical + recency decay).

### `GET /stats`
Latency percentiles (p50/p95/p99), cache hit rates per node, batch queue stats, DB row counts.

### `GET /health`
`{ "status": "ok" }`

## Performance Report

### Latency

| Scenario | Typical |
|----------|---------|
| Cache hit | < 2 ms |
| Trie lookup (short prefix) | 5–15 ms |
| Trie lookup (long prefix) | 1–3 ms |

p95 is visible at **http://localhost:3001/stats** after some traffic.

### Cache hit rate
With 60s TTL and realistic usage patterns (repeated prefix queries), hit rates of 70–85% per node are typical. Check `/stats` → `cache` object for live numbers.

### Write reduction from batching
Without batching: every search → 1 DB write.  
With batching (5s interval, 100-item max): N searches in one flush → 1 DB write per unique query.

Example: 200 searches for "iphone" in 5s → 1 write (delta=200) instead of 200.

Check `/stats` → `batch.totalDbWrites` vs `batch.totalFlushes`.

### Consistent-hashing key distribution
With 150 virtual nodes per physical node (450 total ring entries), key distribution is approximately even. Verified via `/stats` → `cache` (hit counts per node should be comparable).

## Batch write failure trade-off

If the process crashes before a flush:
- **Lost**: pending count increments for queries in the in-memory queue
- **Preserved**: `search_events` rows (written immediately, used for trending)
- **Recovery in production**: use a Redis list or a WAL-backed queue, or shorten the flush interval to 1s and accept slightly higher DB write load

## Dataset alternatives

**Wikipedia pageviews** (more realistic popularity signal):
```bash
wget https://dumps.wikimedia.org/other/pageviews/2026/2026-06/pageviews-20260620-120000.gz
# parse: keep en domain, filter titles with ':', sum counts per title
```

**Kaggle Amazon products** (1.4M rows, title + reviews):
```bash
pip install kaggle
kaggle datasets download -d asaniczka/amazon-products-dataset-2023-1-4m-products
# use 'reviews' column as popularity count
```
