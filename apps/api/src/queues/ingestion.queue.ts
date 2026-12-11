import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../utils/errors.js';
import type { IngestionJobPayload } from '../services/ingestion.service.js';

const DEFAULT_INGESTION_QUEUE_NAME = 'document-ingestion';

/** Job states that already represent a scheduled or running dispatch. */
const ACTIVE_DISPATCH_STATES = new Set([
  'waiting',
  'delayed',
  'active',
  'paused',
  'waiting-children',
  'prioritized',
]);

let queue: Queue<IngestionJobPayload> | null = null;
let queueRedis: Redis | null = null;
let queueNameForSingleton: string | null = null;

function createQueueRedis(): Redis {
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });
}

/**
 * Queue name. Tests may set INGESTION_QUEUE_NAME to isolate from a live worker.
 */
export function getIngestionQueueName(): string {
  if (process.env.INGESTION_QUEUE_NAME && process.env.INGESTION_QUEUE_NAME.length > 0) {
    return process.env.INGESTION_QUEUE_NAME;
  }
  return DEFAULT_INGESTION_QUEUE_NAME;
}

/** @deprecated Prefer getIngestionQueueName() — kept for worker imports. */
export const INGESTION_QUEUE_NAME = DEFAULT_INGESTION_QUEUE_NAME;

export function getIngestionQueue(): Queue<IngestionJobPayload> {
  const name = getIngestionQueueName();
  if (!queue || queueNameForSingleton !== name) {
    if (queue) {
      // Name changed (tests) — drop the old singleton; caller should have closed it.
      queue = null;
      queueRedis = null;
    }
    queueRedis = createQueueRedis();
    queue = new Queue<IngestionJobPayload>(name, {
      connection: queueRedis,
      defaultJobOptions: {
        attempts: env.INGESTION_MAX_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: 5_000,
        },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });
    queueNameForSingleton = name;
  }
  return queue;
}

export function ingestionJobId(versionId: string): string {
  // BullMQ custom job ids cannot contain ':'.
  return `ingest-${versionId}`;
}

function isDuplicateJobIdError(error: unknown): boolean {
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message: unknown }).message)
      : '';
  return (
    message.includes('Job is already waiting') ||
    message.includes('Job with this id already exists') ||
    message.toLowerCase().includes('already exists')
  );
}

/**
 * Ensure a runnable BullMQ job exists for the version.
 * Retained completed/failed jobs with the stable id are removed so reconciliation
 * can dispatch again; waiting/delayed/active jobs are reused (deduped).
 *
 * Note: BullMQ 5 often returns the existing job from `add` without throwing on
 * duplicate ids — always inspect job state rather than trusting "already exists".
 */
export async function enqueueDocumentIngestion(
  payload: IngestionJobPayload,
): Promise<{ jobId: string; created: boolean }> {
  // Tests exercise ingestion via direct service calls unless explicitly enabled.
  if (env.NODE_ENV === 'test' && process.env.ENABLE_INGESTION_QUEUE !== '1') {
    return { jobId: ingestionJobId(payload.versionId), created: true };
  }

  try {
    const q = getIngestionQueue();
    if (queueRedis && queueRedis.status !== 'ready') {
      await queueRedis.connect();
    }

    const jobId = ingestionJobId(payload.versionId);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await q.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (ACTIVE_DISPATCH_STATES.has(state)) {
          return { jobId, created: false };
        }

        if (state === 'completed' || state === 'failed') {
          try {
            await existing.remove();
          } catch {
            // Concurrent remover/worker may have already cleared the record.
          }
          continue;
        }

        // Unknown/transient state: prefer not to duplicate.
        return { jobId, created: false };
      }

      try {
        await q.add('ingest-version', payload, { jobId });
      } catch (error) {
        if (!isDuplicateJobIdError(error)) {
          throw error;
        }
        // Older BullMQ versions threw on duplicate ids — re-inspect.
        continue;
      }

      const after = await q.getJob(jobId);
      if (!after) {
        continue;
      }
      const state = await after.getState();
      if (ACTIVE_DISPATCH_STATES.has(state) || state === 'completed' || state === 'failed') {
        // `created: true` means a dispatch record exists after this call cleared any
        // terminal retained job; concurrent callers may also observe created=true
        // when BullMQ silently returns the same job from add().
        return { jobId, created: true };
      }
    }

    const finalJob = await q.getJob(jobId);
    if (finalJob) {
      const state = await finalJob.getState();
      if (ACTIVE_DISPATCH_STATES.has(state)) {
        return { jobId, created: false };
      }
      if (state === 'completed' || state === 'failed') {
        await finalJob.remove();
        await q.add('ingest-version', payload, { jobId });
        return { jobId, created: true };
      }
      return { jobId, created: false };
    }

    await q.add('ingest-version', payload, { jobId });
    return { jobId, created: true };
  } catch (error) {
    logger.warn(
      {
        documentId: payload.documentId,
        versionId: payload.versionId,
        code: 'INGESTION_QUEUE_UNAVAILABLE',
      },
      'failed to enqueue document ingestion',
    );

    throw new AppError('Ingestion queue is unavailable.', {
      statusCode: 503,
      code: 'INGESTION_QUEUE_UNAVAILABLE',
      cause: error,
    });
  }
}

export async function closeIngestionQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
  if (queueRedis) {
    if (queueRedis.status !== 'end') {
      await queueRedis.quit();
    }
    queueRedis = null;
  }
  queueNameForSingleton = null;
}
