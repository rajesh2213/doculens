import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { disconnectPrisma } from './lib/prisma.js';
import { disconnectRedis } from './lib/redis.js';
import { closeIngestionQueue } from './queues/ingestion.queue.js';
import { startIngestionWorker } from './workers/ingestion.worker.js';
import { startStorageCleanupWorker } from './workers/storage-cleanup.worker.js';

/**
 * Optional dedicated worker process (ingestion + storage cleanup).
 * The API server also starts these in development/production for local convenience.
 */
async function main(): Promise<void> {
  const cleanupWorker = startStorageCleanupWorker({
    enableBullmq: true,
  });
  const ingestionWorker = startIngestionWorker();

  logger.info(
    { env: env.NODE_ENV },
    'DocuLens workers listening (ingestion + storage cleanup)',
  );

  async function shutdown(signal: string): Promise<void> {
    logger.info({ signal }, 'Shutting down workers');
    try {
      await ingestionWorker.stop();
      await cleanupWorker.stop();
      await closeIngestionQueue();
      await Promise.all([disconnectPrisma(), disconnectRedis()]);
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Worker shutdown failed');
      process.exit(1);
    }
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Failed to start workers');
  process.exit(1);
});
