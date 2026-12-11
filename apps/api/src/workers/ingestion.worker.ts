import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { getIngestionQueueName } from '../queues/ingestion.queue.js';
import { reconcilePendingIngestionEnqueues } from '../services/ingestion-reconcile.service.js';
import {
  processDocumentVersionIngestion,
  type IngestionJobPayload,
} from '../services/ingestion.service.js';
import { isAppError } from '../utils/errors.js';

export type IngestionWorkerHandle = {
  stop: () => Promise<void>;
  /** Test/ops helper: run one reconciliation tick. */
  reconcileOnce: () => Promise<{ claimed: number; enqueued: number; failed: number }>;
};

/**
 * BullMQ worker for PDF extraction → chunking → embeddings → activation.
 * Also runs a periodic Postgres reconciler for STORED+NOT_STARTED and
 * STORED+PROCESSING (expired lease) versions.
 * Started explicitly from server bootstrap (not on module import).
 */
export function startIngestionWorker(options?: {
  concurrency?: number;
  enableReconcile?: boolean;
  reconcileIntervalMs?: number;
}): IngestionWorkerHandle {
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  const enableReconcile = options?.enableReconcile ?? env.NODE_ENV !== 'test';
  const reconcileIntervalMs =
    options?.reconcileIntervalMs ?? env.INGESTION_RECONCILE_INTERVAL_MS;

  let stopped = false;
  let reconcileTimer: NodeJS.Timeout | null = null;

  const worker = new Worker<IngestionJobPayload>(
    getIngestionQueueName(),
    async (job) => {
      const { documentId, versionId } = job.data;
      logger.info(
        { jobId: job.id, documentId, versionId, attempt: job.attemptsMade + 1 },
        'ingestion job started',
      );

      const result = await processDocumentVersionIngestion({ documentId, versionId });

      logger.info(
        {
          jobId: job.id,
          documentId,
          versionId,
          status: result.status,
          activated: result.status === 'ready' ? result.activated : false,
        },
        'ingestion job finished',
      );

      return result;
    },
    {
      connection,
      concurrency: options?.concurrency ?? 2,
      lockDuration: Math.max(60_000, Math.floor(env.INGESTION_PROCESSING_LEASE_MS / 2)),
    },
  );

  worker.on('failed', (job, error) => {
    logger.warn(
      {
        jobId: job?.id,
        documentId: job?.data.documentId,
        versionId: job?.data.versionId,
        code: isAppError(error) ? error.code : 'INGESTION_FAILED',
        attempt: job?.attemptsMade,
      },
      'ingestion job failed',
    );
  });

  worker.on('error', (error) => {
    logger.warn({ err: { name: error.name, message: error.message } }, 'ingestion worker error');
  });

  const reconcileOnce = async () => reconcilePendingIngestionEnqueues();

  const scheduleReconcile = () => {
    reconcileTimer = setTimeout(() => {
      void (async () => {
        if (stopped) return;
        try {
          await reconcileOnce();
        } catch (error) {
          logger.warn(
            {
              code: isAppError(error) ? error.code : 'INGESTION_RECONCILE_FAILED',
            },
            'ingestion reconcile poll failed',
          );
        } finally {
          if (!stopped) {
            scheduleReconcile();
          }
        }
      })();
    }, reconcileIntervalMs);
  };

  if (enableReconcile) {
    scheduleReconcile();
  }

  return {
    reconcileOnce,
    async stop() {
      stopped = true;
      if (reconcileTimer) {
        clearTimeout(reconcileTimer);
        reconcileTimer = null;
      }
      await worker.close();
      if (connection.status !== 'end') {
        await connection.quit();
      }
    },
  };
}
