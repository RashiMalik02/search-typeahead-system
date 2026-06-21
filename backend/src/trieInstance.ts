import { Trie } from './trie';
import { loadAllQueries } from './db';

let trie: Trie | undefined;

export function getTrie(): Trie {
  if (!trie) throw new Error('Trie not initialized — call initTrie() at startup');
  return trie;
}

export function initTrie(): void {
  trie = new Trie();
  const queries = loadAllQueries();
  for (const { query, count } of queries) {
    trie.insert(query, count);
  }
  console.log(`[Trie] Loaded ${trie.size()} queries`);
}
