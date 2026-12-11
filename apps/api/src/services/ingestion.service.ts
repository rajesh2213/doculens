import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { chunkExtractedPages } from '../ingestion/chunking.js';
import { requireEmbeddingClient } from '../ingestion/embeddings.js';
import { extractPdfPages } from '../ingestion/pdf-extract.js';
import * as ingestionRepository from '../repositories/ingestion.repository.js';
import { requireObjectStorage } from '../storage/r2-client.js';
import { AppError, isAppError } from '../utils/errors.js';

export type IngestionJobPayload = {
  documentId: string;
  versionId: string;
};

export type IngestionProcessResult =
  | { status: 'ready'; activated: boolean }
  | { status: 'failed' }
  | { status: 'skipped_ready' }
  | { status: 'skipped_in_progress' }
  | { status: 'skipped_stale' }
  | { status: 'skipped_not_eligible' }
  | { status: 'skipped_not_found' };

function failureCode(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  return 'INGESTION_FAILED';
}

function isRetryableIngestionError(error: unknown): boolean {
  return isAppError(error) && error.code === 'EMBEDDING_TRANSIENT';
}

/**
 * Process one document version end-to-end.
 * Heavy I/O (R2 / OpenAI) runs outside DB transactions.
 */
export async function processDocumentVersionIngestion(
  payload: IngestionJobPayload,
): Promise<IngestionProcessResult> {
  const claim = await ingestionRepository.claimVersionForIngestion({
    documentId: payload.documentId,
    versionId: payload.versionId,
  });

  if (!claim.claimed) {
    logger.info(
      {
        documentId: payload.documentId,
        versionId: payload.versionId,
        reason: claim.reason,
      },
      'ingestion claim skipped',
    );
    switch (claim.reason) {
      case 'ALREADY_READY':
        return { status: 'skipped_ready' };
      case 'IN_PROGRESS':
        return { status: 'skipped_in_progress' };
      case 'NOT_FOUND':
        return { status: 'skipped_not_found' };
      default:
        return { status: 'skipped_not_eligible' };
    }
  }

  const { version, userId, documentDeleted, attemptId } = claim;

  if (documentDeleted) {
    await ingestionRepository.markIngestionFailed({
      versionId: version.id,
      attemptId,
      failureReason: 'DOCUMENT_DELETED',
    });
    return { status: 'failed' };
  }

  if (!version.storageKey) {
    await ingestionRepository.markIngestionFailed({
      versionId: version.id,
      attemptId,
      failureReason: 'STORAGE_OBJECT_NOT_FOUND',
    });
    return { status: 'failed' };
  }

  logger.info(
    {
      documentId: version.documentId,
      versionId: version.id,
      versionNumber: version.versionNumber,
    },
    'ingestion started',
  );

  try {
    const storage = requireObjectStorage();
    const pdfBytes = await storage.getObjectBytes(version.storageKey);
    const extracted = await extractPdfPages(pdfBytes);
    const drafts = chunkExtractedPages(extracted.pages, {
      chunkSizeChars: env.INGESTION_CHUNK_SIZE_CHARS,
      overlapChars: env.INGESTION_CHUNK_OVERLAP_CHARS,
    });

    if (drafts.length === 0) {
      throw new AppError('No retrieval chunks could be produced from extracted text.', {
        statusCode: 422,
        code: 'NO_CHUNKS_PRODUCED',
      });
    }

    const embedder = requireEmbeddingClient();
    const vectors = await embedder.embedTexts(drafts.map((d) => d.content));
    if (vectors.length !== drafts.length) {
      throw new AppError('Embedding provider returned unexpected result count.', {
        statusCode: 502,
        code: 'EMBEDDING_INVALID_RESPONSE',
      });
    }

    const chunks = drafts.map((draft, index) => ({
      chunkIndex: draft.chunkIndex,
      pageNumber: draft.pageNumber,
      content: draft.content,
      tokenCount: draft.tokenCount,
      embedding: vectors[index]!,
    }));

    const published = await ingestionRepository.publishIngestionSuccess({
      userId,
      documentId: version.documentId,
      versionId: version.id,
      versionNumber: version.versionNumber,
      attemptId,
      chunks,
    });

    if (published.rejected) {
      logger.info(
        {
          documentId: version.documentId,
          versionId: version.id,
        },
        'ingestion publish rejected (stale attempt token)',
      );
      // Newer attempt owns recovery; this job must not mutate it.
      return { status: 'skipped_stale' };
    }

    if (!published.ready) {
      logger.info(
        {
          documentId: version.documentId,
          versionId: version.id,
        },
        'ingestion aborted before READY (deleted or lost claim)',
      );
      return { status: 'failed' };
    }

    logger.info(
      {
        documentId: version.documentId,
        versionId: version.id,
        chunkCount: chunks.length,
        activated: published.activated,
      },
      'ingestion completed',
    );

    return { status: 'ready', activated: published.activated };
  } catch (error) {
    const code = failureCode(error);
    const retryable = isRetryableIngestionError(error);

    logger.warn(
      {
        documentId: version.documentId,
        versionId: version.id,
        code,
        retryable,
      },
      'ingestion failed',
    );

    if (retryable) {
      // Release claim so the next BullMQ attempt can reclaim immediately
      // without waiting for the 15-minute processing lease.
      await ingestionRepository.releaseIngestionClaim({
        versionId: version.id,
        attemptId,
      });
      throw error;
    }

    // Chunk deletion is attempt-fenced inside markIngestionFailed.
    const failed = await ingestionRepository.markIngestionFailed({
      versionId: version.id,
      attemptId,
      failureReason: code,
    });
    return { status: failed.updated ? 'failed' : 'skipped_stale' };
  }
}
