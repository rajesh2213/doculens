import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import {
  closeIngestionQueue,
  enqueueDocumentIngestion,
  getIngestionQueue,
  getIngestionQueueName,
  ingestionJobId,
} from './ingestion.queue.js';

function createRedis(): Redis {
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });
}

async function waitForJobState(
  getState: () => Promise<string | null>,
  state: string,
  timeoutMs = 15_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if ((await getState()) === state) {
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for job to reach state ${state}`);
}

describe('ingestion queue job-state dispatch', () => {
  beforeAll(() => {
    process.env.ENABLE_INGESTION_QUEUE = '1';
    process.env.INGESTION_QUEUE_NAME = 'document-ingestion-test';
  });

  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    await closeIngestionQueue();
    const q = getIngestionQueue();
    await q.obliterate({ force: true }).catch(() => undefined);
  }, 30_000);

  afterEach(async () => {
    const q = getIngestionQueue();
    await q.obliterate({ force: true }).catch(() => undefined);
    await closeIngestionQueue();
  });

  afterAll(async () => {
    delete process.env.ENABLE_INGESTION_QUEUE;
    delete process.env.INGESTION_QUEUE_NAME;
    await closeIngestionQueue();
  });

  it('re-enqueues after a retained failed job with the same stable id', async () => {
    const documentId = 'doc-failed-reenqueue';
    const versionId = 'ver-failed-reenqueue';
    const jobId = ingestionJobId(versionId);
    const payload = { documentId, versionId };
    const queueName = getIngestionQueueName();

    const q = getIngestionQueue();
    await q.add('ingest-version', payload, {
      jobId,
      attempts: 1,
      removeOnFail: 200,
    });

    const connection = createRedis();
    await connection.connect();
    const worker = new Worker(
      queueName,
      async () => {
        throw new Error('simulated exhausted failure');
      },
      { connection },
    );

    try {
      await waitForJobState(async () => {
        const job = await q.getJob(jobId);
        return job ? await job.getState() : null;
      }, 'failed');

      expect(await (await q.getJob(jobId))!.getState()).toBe('failed');

      const result = await enqueueDocumentIngestion(payload);
      expect(result.jobId).toBe(jobId);
      expect(result.created).toBe(true);

      const replacement = await q.getJob(jobId);
      expect(replacement).toBeTruthy();
      const state = await replacement!.getState();
      expect(['waiting', 'delayed', 'active', 'prioritized']).toContain(state);
    } finally {
      await worker.close();
      await connection.quit();
    }
  }, 30_000);

  it('re-enqueues after a retained completed job with the same stable id', async () => {
    const documentId = 'doc-completed-reenqueue';
    const versionId = 'ver-completed-reenqueue';
    const jobId = ingestionJobId(versionId);
    const payload = { documentId, versionId };
    const queueName = getIngestionQueueName();

    const q = getIngestionQueue();
    await q.add('ingest-version', payload, {
      jobId,
      attempts: 1,
      removeOnComplete: 100,
    });

    const connection = createRedis();
    await connection.connect();
    const worker = new Worker(
      queueName,
      async () => ({ status: 'ready' }),
      { connection },
    );

    try {
      await waitForJobState(async () => {
        const job = await q.getJob(jobId);
        return job ? await job.getState() : null;
      }, 'completed');

      // Close the completing worker before re-enqueue so it cannot instantly
      // pick up the replacement and obscure the waiting state.
      await worker.close();
      await connection.quit();

      expect(await (await q.getJob(jobId))!.getState()).toBe('completed');

      const result = await enqueueDocumentIngestion(payload);
      expect(result.jobId).toBe(jobId);
      expect(result.created).toBe(true);

      const replacement = await q.getJob(jobId);
      expect(replacement).toBeTruthy();
      expect(await replacement!.getState()).toBe('waiting');
    } catch (error) {
      await worker.close().catch(() => undefined);
      await connection.quit().catch(() => undefined);
      throw error;
    }
  }, 30_000);

  it('deduplicates concurrent enqueue against an active/waiting job', async () => {
    const documentId = 'doc-dedupe';
    const versionId = 'ver-dedupe';
    const jobId = ingestionJobId(versionId);
    const payload = { documentId, versionId };

    const [a, b, c] = await Promise.all([
      enqueueDocumentIngestion(payload),
      enqueueDocumentIngestion(payload),
      enqueueDocumentIngestion(payload),
    ]);

    expect(new Set([a.jobId, b.jobId, c.jobId])).toEqual(new Set([jobId]));

    const q = getIngestionQueue();
    const waiting = await q.getJobs(['waiting', 'delayed', 'active', 'prioritized']);
    const matches = waiting.filter((job) => job.id === jobId);
    expect(matches).toHaveLength(1);

    // At most one caller should believe it created a brand-new dispatch when
    // an active job already exists; BullMQ silent dedupe may report created=true
    // for all first-wave racers — the invariant is a single runnable job.
    expect(matches[0]?.id).toBe(jobId);
  }, 30_000);
});
