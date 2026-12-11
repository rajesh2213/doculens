import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { initDummyPasswordHash } from './lib/password.js';
import { disconnectPrisma } from './lib/prisma.js';
import { disconnectRedis } from './lib/redis.js';
import { closeIngestionQueue } from './queues/ingestion.queue.js';
import { startIngestionWorker } from './workers/ingestion.worker.js';
import { startStorageCleanupWorker } from './workers/storage-cleanup.worker.js';

async function main(): Promise<void> {
  await initDummyPasswordHash();

  const app = createApp();
  const enableWorkers = env.NODE_ENV === 'production' || env.NODE_ENV === 'development';
  const cleanupWorker = startStorageCleanupWorker({
    enableBullmq: enableWorkers,
  });
  const ingestionWorker = enableWorkers ? startIngestionWorker() : null;

  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        webUrl: env.WEB_URL,
        ingestionWorker: Boolean(ingestionWorker),
      },
      'DocuLens API listening',
    );
  });

  async function shutdown(signal: string): Promise<void> {
    logger.info({ signal }, 'Shutting down API');

    server.close(async () => {
      try {
        if (ingestionWorker) {
          await ingestionWorker.stop();
        }
        await cleanupWorker.stop();
        await closeIngestionQueue();
        await Promise.all([disconnectPrisma(), disconnectRedis()]);
        logger.info('Graceful shutdown complete');
        process.exit(0);
      } catch (error) {
        logger.error({ err: error }, 'Error during shutdown');
        process.exit(1);
      }
    });
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Failed to start API');
  process.exit(1);
});
