import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import {
  claimDueCleanupJobs,
  markCleanupCompleted,
  markCleanupRetry,
} from '../repositories/storage-cleanup.repository.js';
import { getObjectStorage, requireObjectStorage } from '../storage/r2-client.js';
import { isAppError } from '../utils/errors.js';

const QUEUE_NAME = 'storage-cleanup';
const POLL_INTERVAL_MS = 5_000;

export type StorageCleanupWorkerHandle = {
  stop: () => Promise<void>;
  runOnce: () => Promise<number>;
};

/**
 * Durable R2 cleanup worker.
 * PostgreSQL outbox is the source of truth; Redis/BullMQ is an optional wake-up.
 */
export function startStorageCleanupWorker(options?: {
  pollIntervalMs?: number;
  enableBullmq?: boolean;
}): StorageCleanupWorkerHandle {
  const pollIntervalMs = options?.pollIntervalMs ?? POLL_INTERVAL_MS;
  const enableBullmq = options?.enableBullmq ?? env.NODE_ENV !== 'test';

  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let bullWorker: Worker | null = null;
  let bullQueue: Queue | null = null;
  let redis: Redis | null = null;

  const runOnce = async (): Promise<number> => {
    if (!getObjectStorage()) {
      logger.debug('Skipping storage cleanup tick; object storage is not configured');
      return 0;
    }

    const jobs = await claimDueCleanupJobs({ limit: 10 });
    if (jobs.length === 0) {
      return 0;
    }

    const storage = requireObjectStorage();
    let completed = 0;

    for (const job of jobs) {
      try {
        await storage.deleteObject(job.storageKey);
        await markCleanupCompleted(job.id);
        completed += 1;
      } catch (error) {
        const message = isAppError(error)
          ? error.code
          : error instanceof Error
            ? error.message
            : 'CLEANUP_FAILED';

        // Never log credentials or full storage payloads.
        logger.warn(
          {
            jobId: job.id,
            reason: job.reason,
            attempts: job.attempts,
            code: isAppError(error) ? error.code : 'CLEANUP_FAILED',
          },
          'storage cleanup job failed',
        );

        await markCleanupRetry({
          jobId: job.id,
          attempts: job.attempts,
          errorMessage: message,
        });
      }
    }

    return completed;
  };

  const schedulePoll = () => {
    timer = setTimeout(() => {
      void (async () => {
        if (stopped) return;
        try {
          await runOnce();
        } catch (error) {
          logger.error({ err: sanitizeError(error) }, 'storage cleanup poll failed');
        } finally {
          if (!stopped) {
            schedulePoll();
          }
        }
      })();
    }, pollIntervalMs);
    timer.unref?.();
  };

  if (enableBullmq) {
    try {
      redis = new Redis(env.REDIS_URL, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        lazyConnect: true,
      });

      void redis.connect().catch((error: unknown) => {
        logger.warn(
          { err: sanitizeError(error) },
          'Redis unavailable for cleanup wake-ups; continuing with Postgres polling',
        );
      });

      bullQueue = new Queue(QUEUE_NAME, { connection: redis });
      bullWorker = new Worker(
        QUEUE_NAME,
        async () => {
          await runOnce();
        },
        { connection: redis, concurrency: 1 },
      );

      bullWorker.on('failed', (job, error) => {
        logger.warn(
          { jobId: job?.id, err: sanitizeError(error) },
          'cleanup wake-up worker failed',
        );
      });

      // Periodic wake-up nudge; polling still runs independently.
      void bullQueue
        .add(
          'tick',
          {},
          {
            repeat: { every: pollIntervalMs },
            removeOnComplete: true,
            removeOnFail: true,
          },
        )
        .catch((error: unknown) => {
          logger.warn(
            { err: sanitizeError(error) },
            'Failed to schedule BullMQ cleanup wake-ups; Postgres polling remains active',
          );
        });
    } catch (error) {
      logger.warn(
        { err: sanitizeError(error) },
        'BullMQ cleanup wake-up disabled; Postgres polling remains active',
      );
      bullWorker = null;
      bullQueue = null;
    }
  }

  schedulePoll();

  return {
    runOnce,
    async stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await Promise.allSettled([
        bullWorker?.close(),
        bullQueue?.close(),
        redis?.quit(),
      ]);
    },
  };
}

function sanitizeError(error: unknown): { name?: string; message?: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message.slice(0, 200) };
  }
  return { message: 'unknown_error' };
}
