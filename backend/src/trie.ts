interface TrieNode {
  children: Map<string, TrieNode>;
  query: string | null;
  count: number;
}

function makeNode(): TrieNode {
  return { children: new Map(), query: null, count: 0 };
}

export class Trie {
  private root: TrieNode = makeNode();
  private queryMap: Map<string, TrieNode> = new Map();

  insert(query: string, count: number): void {
    const normalized = query.toLowerCase();
    let node = this.root;
    for (const ch of normalized) {
      if (!node.children.has(ch)) {
        node.children.set(ch, makeNode());
      }
      node = node.children.get(ch)!;
    }
    node.query = normalized;
    node.count = count;
    this.queryMap.set(normalized, node);
  }

  updateCount(query: string, delta: number): void {
    const normalized = query.toLowerCase();
    const node = this.queryMap.get(normalized);
    if (node) {
      node.count += delta;
    } else {
      this.insert(normalized, delta);
    }
  }

  getCount(query: string): number {
    const node = this.queryMap.get(query.toLowerCase());
    return node?.count ?? 0;
  }

  getTopSuggestions(
    prefix: string,
    limit = 10
  ): Array<{ query: string; count: number }> {
    const normalized = prefix.toLowerCase();
    let node = this.root;
    for (const ch of normalized) {
      if (!node.children.has(ch)) return [];
      node = node.children.get(ch)!;
    }
    const results: Array<{ query: string; count: number }> = [];
    this.dfs(node, results, 2000);
    results.sort((a, b) => b.count - a.count);
    return results.slice(0, limit);
  }

  size(): number {
    return this.queryMap.size;
  }

  private dfs(
    node: TrieNode,
    results: Array<{ query: string; count: number }>,
    max: number
  ): void {
    if (results.length >= max) return;
    if (node.query !== null) {
      results.push({ query: node.query, count: node.count });
    }
    for (const child of node.children.values()) {
      if (results.length >= max) return;
      this.dfs(child, results, max);
    }
  }
}
