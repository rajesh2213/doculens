import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { enqueueDocumentIngestion } from '../queues/ingestion.queue.js';
import * as ingestionRepository from '../repositories/ingestion.repository.js';
import { isAppError } from '../utils/errors.js';

export type ReconcileResult = {
  claimed: number;
  enqueued: number;
  failed: number;
};

/**
 * Durable recovery for STORED + NOT_STARTED versions that never made it onto BullMQ
 * (e.g. Redis was down at upload time). PostgreSQL is the source of truth.
 */
export async function reconcilePendingIngestionEnqueues(options?: {
  limit?: number;
  claimMs?: number;
}): Promise<ReconcileResult> {
  const candidates = await ingestionRepository.claimVersionsForIngestionReconcile({
    limit: options?.limit ?? env.INGESTION_RECONCILE_BATCH_SIZE,
    claimMs: options?.claimMs ?? env.INGESTION_RECONCILE_CLAIM_MS,
  });

  let enqueued = 0;
  let failed = 0;

  for (const candidate of candidates) {
    try {
      await enqueueDocumentIngestion({
        documentId: candidate.documentId,
        versionId: candidate.versionId,
      });
      enqueued += 1;
    } catch (error) {
      failed += 1;
      await ingestionRepository.deferIngestionReconcile({
        versionId: candidate.versionId,
        deferMs: env.INGESTION_RECONCILE_CLAIM_MS,
      });
      logger.warn(
        {
          documentId: candidate.documentId,
          versionId: candidate.versionId,
          code: isAppError(error) ? error.code : 'INGESTION_QUEUE_UNAVAILABLE',
        },
        'ingestion reconcile enqueue failed',
      );
    }
  }

  if (candidates.length > 0) {
    logger.info(
      {
        claimed: candidates.length,
        enqueued,
        failed,
      },
      'ingestion reconcile tick',
    );
  }

  return {
    claimed: candidates.length,
    enqueued,
    failed,
  };
}
