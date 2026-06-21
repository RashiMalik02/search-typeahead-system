import { FastifyInstance } from 'fastify';
import { getTrie } from '../trieInstance';
import { cacheGet, cacheSet } from '../cache';
import { getSuggestionsWithTrending } from '../trending';
import { recordLatency } from '../metrics';

export async function suggestRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { q?: string; trending?: string } }>(
    '/suggest',
    async (req, reply) => {
      const start = Date.now();
      const prefix = (req.query.q ?? '').trim();
      const useTrending = req.query.trending === 'true';

      if (!prefix) {
        return reply.send({ suggestions: [], latencyMs: 0, source: 'none' });
      }

      const cacheKey = useTrending ? `trending:${prefix}` : prefix;
      const { value, nodeId, hit } = await cacheGet(cacheKey);

      if (hit && value !== null) {
        const latencyMs = Date.now() - start;
        recordLatency(latencyMs);
        return reply.send({
          suggestions: JSON.parse(value),
          latencyMs,
          source: 'cache',
          cacheNode: nodeId,
        });
      }

      const suggestions = useTrending
        ? getSuggestionsWithTrending(prefix)
        : getTrie().getTopSuggestions(prefix);

      await cacheSet(cacheKey, suggestions);

      const latencyMs = Date.now() - start;
      recordLatency(latencyMs);

      return reply.send({
        suggestions,
        latencyMs,
        source: 'trie',
        cacheNode: nodeId,
      });
    }
  );
}
