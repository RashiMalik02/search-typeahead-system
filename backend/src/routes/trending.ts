import { FastifyInstance } from 'fastify';
import { getTrendingQueries } from '../trending';

export async function trendingRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { limit?: string } }>('/trending', async (req, reply) => {
    const limit = Math.min(parseInt(req.query.limit ?? '10', 10) || 10, 50);
    const trending = getTrendingQueries(limit);
    return reply.send({ trending });
  });
}
