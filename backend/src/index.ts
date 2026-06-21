import Fastify from 'fastify';
import cors from '@fastify/cors';
import { initTrie } from './trieInstance';
import { startBatchWriter, stopBatchWriter, getBatchStats } from './batchWriter';
import { getHashRing } from './cache';
import { getDbStats } from './db';
import { getLatencyStats } from './metrics';
import { suggestRoutes } from './routes/suggest';
import { searchRoutes } from './routes/search';
import { cacheDebugRoutes } from './routes/cacheDebug';
import { trendingRoutes } from './routes/trending';

const app = Fastify({ logger: true });

async function start(): Promise<void> {
  await app.register(cors, { origin: true });

  await app.register(suggestRoutes);
  await app.register(searchRoutes);
  await app.register(cacheDebugRoutes);
  await app.register(trendingRoutes);

  app.get('/health', async () => ({ status: 'ok', ts: new Date().toISOString() }));

  app.get('/stats', async () => ({
    latency: getLatencyStats(),
    cache: getHashRing().getStats(),
    batch: getBatchStats(),
    db: getDbStats(),
  }));

  initTrie();
  startBatchWriter();

  const shutdown = async () => {
    app.log.info('Shutting down — flushing batch queue…');
    stopBatchWriter();
    await app.close();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await app.listen({ port: 3001, host: '0.0.0.0' });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
