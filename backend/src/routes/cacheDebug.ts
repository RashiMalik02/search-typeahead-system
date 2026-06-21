import { FastifyInstance } from 'fastify';
import { getHashRing } from '../cache';

export async function cacheDebugRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { prefix?: string } }>('/cache/debug', async (req, reply) => {
    const prefix = (req.query.prefix ?? '').trim();
    if (!prefix) {
      return reply.status(400).send({ error: 'prefix query param is required' });
    }

    const ring = getHashRing();
    const { nodeId, client } = ring.getNode(prefix);

    let cachedData: unknown = null;
    let hit = false;
    try {
      const val = await client.get(`suggest:${prefix}`);
      if (val !== null) {
        cachedData = JSON.parse(val);
        hit = true;
      }
    } catch {
      // Redis unavailable
    }

    return reply.send({
      prefix,
      assignedNode: nodeId,
      cacheHit: hit,
      cachedData,
      allNodeStats: ring.getStats(),
    });
  });

  app.delete<{ Querystring: { prefix?: string } }>('/cache', async (req, reply) => {
    const prefix = (req.query.prefix ?? '').trim();
    if (!prefix) {
      return reply.status(400).send({ error: 'prefix query param is required' });
    }
    const { client } = getHashRing().getNode(prefix);
    try {
      await client.del(`suggest:${prefix}`);
      await client.del(`suggest:trending:${prefix}`);
    } catch {
      // Redis unavailable
    }
    return reply.send({ message: `Cache cleared for prefix: ${prefix}` });
  });
}
