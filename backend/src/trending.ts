import { getRecentEvents } from './db';
import { getTrie } from './trieInstance';

const ALPHA = 0.4;   // weight for historical (log) count
const BETA = 0.6;    // weight for recency score
const HOURS_BACK = 24;
const DECAY_BASE = 0.85; // per-hour exponential decay

// In-memory cache of trending scores to avoid per-request DB reads
let cachedScores: Map<string, number> | null = null;
let scoresExpiry = 0;
const SCORES_TTL_MS = 10_000;

function getTrendingScores(): Map<string, number> {
  if (cachedScores && Date.now() < scoresExpiry) return cachedScores;

  const events = getRecentEvents(HOURS_BACK);
  const currentHour = Math.floor(Date.now() / (1000 * 3600));
  const recencyMap = new Map<string, number>();

  for (const { query, hour_bucket, count } of events) {
    const hoursAgo = currentHour - hour_bucket;
    const weight = Math.pow(DECAY_BASE, hoursAgo);
    recencyMap.set(query, (recencyMap.get(query) ?? 0) + count * weight);
  }

  cachedScores = recencyMap;
  scoresExpiry = Date.now() + SCORES_TTL_MS;
  return recencyMap;
}

export function invalidateTrendingCache(): void {
  cachedScores = null;
  scoresExpiry = 0;
}

export function getTrendingQueries(limit = 10): Array<{ query: string; score: number }> {
  const recencyMap = getTrendingScores();
  const trie = getTrie();
  const results: Array<{ query: string; score: number }> = [];

  for (const [query, recencyScore] of recencyMap) {
    const totalCount = trie.getCount(query);
    const score = ALPHA * Math.log(totalCount + 1) + BETA * recencyScore;
    results.push({ query, score: Math.round(score * 1000) / 1000 });
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

export function getSuggestionsWithTrending(
  prefix: string,
  limit = 10
): Array<{ query: string; count: number; score: number }> {
  const trie = getTrie();
  // Over-fetch so re-ranking has enough candidates
  const candidates = trie.getTopSuggestions(prefix, 500);
  if (candidates.length === 0) return [];

  const recencyMap = getTrendingScores();
  const scored = candidates.map((s) => ({
    query: s.query,
    count: s.count,
    score: ALPHA * Math.log(s.count + 1) + BETA * (recencyMap.get(s.query) ?? 0),
  }));

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => ({
    ...s,
    score: Math.round(s.score * 1000) / 1000,
  }));
}
