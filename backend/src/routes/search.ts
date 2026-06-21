import { FastifyInstance } from 'fastify';
import { enqueueSearch } from '../batchWriter';
import { invalidateTrendingCache } from '../trending';

export async function searchRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: { query?: string } }>('/search', async (req, reply) => {
    const raw = req.body?.query ?? '';
    const query = raw.trim().toLowerCase();

    if (!query) {
      return reply.status(400).send({ error: 'query is required' });
    }

    enqueueSearch(query);
    invalidateTrendingCache();

    return reply.send({ message: 'Searched' });
  });
}
