import { bulkUpsert, recordSearchEvent } from './db';
import { getTrie } from './trieInstance';

const FLUSH_INTERVAL_MS = 5000;
const MAX_BATCH_SIZE = 100;

const queue: Map<string, number> = new Map();
let timer: NodeJS.Timeout | null = null;
let totalFlushed = 0;
let totalWrites = 0;

export function enqueueSearch(query: string): void {
  // Write to search_events immediately so trending data stays current
  recordSearchEvent(query);

  const current = queue.get(query) ?? 0;
  queue.set(query, current + 1);

  if (queue.size >= MAX_BATCH_SIZE) {
    flush();
  }
}

export function flush(): void {
  if (queue.size === 0) return;

  const snapshot = new Map(queue);
  queue.clear();

  bulkUpsert(snapshot);
  totalWrites += snapshot.size;
  totalFlushed++;

  const trie = getTrie();
  for (const [query, delta] of snapshot) {
    trie.updateCount(query, delta);
  }

  console.log(
    `[BatchWriter] Flush #${totalFlushed}: ${snapshot.size} unique queries, ${[...snapshot.values()].reduce((a, b) => a + b, 0)} total searches`
  );
}

export function startBatchWriter(): void {
  if (timer) return;
  timer = setInterval(flush, FLUSH_INTERVAL_MS);
  timer.unref(); // don't keep process alive if everything else exits
  console.log(
    `[BatchWriter] Started — interval: ${FLUSH_INTERVAL_MS}ms, max batch: ${MAX_BATCH_SIZE}`
  );
}

export function stopBatchWriter(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  flush();
}

export function getBatchStats(): {
  queueSize: number;
  flushIntervalMs: number;
  maxBatchSize: number;
  totalFlushes: number;
  totalDbWrites: number;
} {
  return {
    queueSize: queue.size,
    flushIntervalMs: FLUSH_INTERVAL_MS,
    maxBatchSize: MAX_BATCH_SIZE,
    totalFlushes: totalFlushed,
    totalDbWrites: totalWrites,
  };
}
