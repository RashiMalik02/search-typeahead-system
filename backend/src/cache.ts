import Redis from 'ioredis';
import crypto from 'crypto';

const VIRTUAL_NODES = 150;
const CACHE_TTL_SECONDS = 60;

interface RingEntry {
  hash: number;
  nodeId: string;
}

interface NodeStats {
  hits: number;
  misses: number;
}

export class ConsistentHashRing {
  private ring: RingEntry[] = [];
  private clients: Map<string, Redis> = new Map();
  private stats: Map<string, NodeStats> = new Map();

  addNode(nodeId: string, client: Redis): void {
    this.clients.set(nodeId, client);
    this.stats.set(nodeId, { hits: 0, misses: 0 });
    for (let i = 0; i < VIRTUAL_NODES; i++) {
      const hash = this.hash(`${nodeId}:vnode:${i}`);
      this.ring.push({ hash, nodeId });
    }
    this.ring.sort((a, b) => a.hash - b.hash);
  }

  getNode(key: string): { nodeId: string; client: Redis } {
    if (this.ring.length === 0) throw new Error('Hash ring is empty');
    const keyHash = this.hash(key);

    // Binary search: find first ring entry with hash >= keyHash (clockwise walk)
    let lo = 0;
    let hi = this.ring.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ring[mid].hash < keyHash) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    // Wrap around the ring if past the last entry
    const idx = lo % this.ring.length;
    const nodeId = this.ring[idx].nodeId;
    return { nodeId, client: this.clients.get(nodeId)! };
  }

  recordHit(nodeId: string): void {
    const s = this.stats.get(nodeId);
    if (s) s.hits++;
  }

  recordMiss(nodeId: string): void {
    const s = this.stats.get(nodeId);
    if (s) s.misses++;
  }

  getStats(): Record<string, { hits: number; misses: number; hitRate: string }> {
    const out: Record<string, { hits: number; misses: number; hitRate: string }> = {};
    for (const [nodeId, s] of this.stats) {
      const total = s.hits + s.misses;
      out[nodeId] = {
        hits: s.hits,
        misses: s.misses,
        hitRate: total > 0 ? `${((s.hits / total) * 100).toFixed(1)}%` : 'N/A',
      };
    }
    return out;
  }

  private hash(key: string): number {
    const buf = crypto.createHash('md5').update(key).digest();
    return buf.readUInt32BE(0); // first 4 bytes → unsigned 32-bit int
  }
}

let ring: ConsistentHashRing;

export function getHashRing(): ConsistentHashRing {
  if (!ring) {
    ring = new ConsistentHashRing();
    const opts = {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      lazyConnect: true,
    };
    ring.addNode('redis-1', new Redis({ host: 'localhost', port: 6382, ...opts }));
    ring.addNode('redis-2', new Redis({ host: 'localhost', port: 6380, ...opts }));
    ring.addNode('redis-3', new Redis({ host: 'localhost', port: 6381, ...opts }));
  }
  return ring;
}

export async function cacheGet(
  key: string
): Promise<{ value: string | null; nodeId: string; hit: boolean }> {
  const { nodeId, client } = getHashRing().getNode(key);
  try {
    const val = await client.get(`suggest:${key}`);
    if (val !== null) {
      getHashRing().recordHit(nodeId);
      return { value: val, nodeId, hit: true };
    }
    getHashRing().recordMiss(nodeId);
    return { value: null, nodeId, hit: false };
  } catch {
    getHashRing().recordMiss(nodeId);
    return { value: null, nodeId, hit: false };
  }
}

export async function cacheSet(key: string, data: unknown): Promise<void> {
  try {
    const { client } = getHashRing().getNode(key);
    await client.setex(`suggest:${key}`, CACHE_TTL_SECONDS, JSON.stringify(data));
  } catch {
    // Redis unavailable — degrade gracefully
  }
}

export async function cacheDelete(key: string): Promise<void> {
  try {
    const { client } = getHashRing().getNode(key);
    await client.del(`suggest:${key}`);
  } catch {
    // Redis unavailable
  }
}
