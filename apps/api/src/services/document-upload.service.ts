import type { IncomingMessage } from 'node:http';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import * as documentRepository from '../repositories/document.repository.js';
import { sanitizeFilename } from '../storage/pdf.js';
import { enqueueDocumentIngestion } from '../queues/ingestion.queue.js';
import {
  requireObjectStorage,
  type ObjectStorageClient,
} from '../storage/r2-client.js';
import { streamMultipartPdfToStorage } from '../storage/stream-upload.js';
import { AppError, isAppError } from '../utils/errors.js';
import * as documentService from './document.service.js';

async function enqueueIngestionBestEffort(params: {
  documentId: string;
  versionId: string;
}): Promise<void> {
  try {
    await enqueueDocumentIngestion({
      documentId: params.documentId,
      versionId: params.versionId,
    });
  } catch (error) {
    // Storage succeeded; do not roll back the PDF. Leave ingestion NOT_STARTED.
    logger.warn(
      {
        documentId: params.documentId,
        versionId: params.versionId,
        code: isAppError(error) ? error.code : 'INGESTION_QUEUE_UNAVAILABLE',
      },
      'stored PDF but failed to enqueue ingestion',
    );
  }
}

type UploadPhase = 'pre_upload' | 'object_uploaded' | 'stored';

function failureMessage(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  if (error instanceof Error) {
    return error.message.slice(0, 200);
  }
  return 'UPLOAD_FAILED';
}

async function tryDirectDeleteObject(params: {
  storage: ObjectStorageClient;
  storageKey: string;
  versionId: string;
}): Promise<void> {
  try {
    await params.storage.deleteObject(params.storageKey);
  } catch {
    logger.warn(
      {
        versionId: params.versionId,
        code: 'DIRECT_DELETE_FAILED',
        residualRisk: 'ORPHAN_OBJECT_POSSIBLE',
      },
      'Best-effort direct R2 delete failed after storage finalize failure',
    );
  }
}

/**
 * Best-effort recovery after R2 upload succeeded but DB finalization failed.
 *
 * Residual limitation: if PostgreSQL is unreachable when checking version state,
 * we cannot tell whether markVersionStored committed. Deleting the object would
 * risk destroying a successfully stored version, so we skip direct delete and
 * accept a possible orphan until PostgreSQL recovers (outbox cannot be written
 * either during a dual outage).
 */
export async function recoverAfterStorageFinalizeFailure(params: {
  userId: string;
  versionId: string;
  storageKey: string;
  storage: ObjectStorageClient;
  cause: unknown;
}): Promise<void> {
  let storageStatus: 'STORED' | 'PENDING' | 'FAILED' | 'STATE_UNKNOWN' = 'STATE_UNKNOWN';

  try {
    const status = await documentRepository.findVersionStorageStatusForUser(
      params.versionId,
      params.userId,
    );

    if (status === 'STORED' || status === 'PENDING' || status === 'FAILED') {
      storageStatus = status;
    } else {
      storageStatus = 'STATE_UNKNOWN';
    }
  } catch {
    storageStatus = 'STATE_UNKNOWN';
  }

  if (storageStatus === 'STORED') {
    logger.warn(
      {
        versionId: params.versionId,
        code: 'FINALIZE_ERROR_AFTER_STORED',
      },
      'Finalize observed an error but version is STORED; preserving object',
    );
    return;
  }

  if (storageStatus === 'STATE_UNKNOWN') {
    logger.warn(
      {
        versionId: params.versionId,
        code: 'STATE_UNKNOWN',
        residualRisk: 'ORPHAN_OBJECT_POSSIBLE',
      },
      'Cannot determine version state after finalize failure; skipping direct R2 delete to avoid destroying a possibly committed STORED version',
    );
    return;
  }

  // Already FAILED cannot return to STORED via the upload lifecycle — direct delete is safe.
  if (storageStatus === 'FAILED') {
    await tryDirectDeleteObject({
      storage: params.storage,
      storageKey: params.storageKey,
      versionId: params.versionId,
    });
    return;
  }

  // PENDING: only delete after a confirmed atomic PENDING → FAILED transition (or a
  // re-read that shows FAILED). A concurrent STORED win must not trigger deletion.
  let transitioned = false;
  try {
    const failResult = await documentService.failUpload({
      userId: params.userId,
      versionId: params.versionId,
      failureReason: failureMessage(params.cause),
      storageKey: params.storageKey,
      objectMayExist: true,
    });
    transitioned = failResult.transitioned;
  } catch {
    logger.warn(
      {
        versionId: params.versionId,
        code: 'MARK_FAILED_AFTER_FINALIZE',
        residualRisk: 'ORPHAN_OBJECT_POSSIBLE',
      },
      'Could not mark version failed after storage finalize failure; skipping direct R2 delete',
    );
    return;
  }

  if (transitioned) {
    await tryDirectDeleteObject({
      storage: params.storage,
      storageKey: params.storageKey,
      versionId: params.versionId,
    });
    return;
  }

  let afterStatus: 'STORED' | 'PENDING' | 'FAILED' | 'STATE_UNKNOWN' = 'STATE_UNKNOWN';
  try {
    const status = await documentRepository.findVersionStorageStatusForUser(
      params.versionId,
      params.userId,
    );
    if (status === 'STORED' || status === 'PENDING' || status === 'FAILED') {
      afterStatus = status;
    }
  } catch {
    afterStatus = 'STATE_UNKNOWN';
  }

  if (afterStatus === 'FAILED') {
    await tryDirectDeleteObject({
      storage: params.storage,
      storageKey: params.storageKey,
      versionId: params.versionId,
    });
    return;
  }

  if (afterStatus === 'STORED') {
    logger.warn(
      {
        versionId: params.versionId,
        code: 'FINALIZE_ERROR_AFTER_STORED',
      },
      'Conditional fail lost the race to STORED; preserving object',
    );
    return;
  }

  logger.warn(
    {
      versionId: params.versionId,
      code: 'STATE_UNKNOWN',
      residualRisk: 'ORPHAN_OBJECT_POSSIBLE',
    },
    'Conditional fail affected zero rows and post-state is not FAILED; skipping direct R2 delete',
  );
}

async function handleUploadFailure(params: {
  phase: UploadPhase;
  userId: string;
  versionId: string;
  storageKey: string;
  storage: ObjectStorageClient;
  error: unknown;
  context: 'document upload failed' | 'document replacement upload failed';
}): Promise<void> {
  logger.warn(
    {
      versionId: params.versionId,
      code: isAppError(params.error) ? params.error.code : 'UPLOAD_FAILED',
      phase: params.phase,
    },
    params.context,
  );

  if (params.phase === 'stored') {
    // Post-storage failures must not demote STORED or enqueue destructive cleanup.
    return;
  }

  if (params.phase === 'object_uploaded') {
    await recoverAfterStorageFinalizeFailure({
      userId: params.userId,
      versionId: params.versionId,
      storageKey: params.storageKey,
      storage: params.storage,
      cause: params.error,
    });
    return;
  }

  await documentService.failUpload({
    userId: params.userId,
    versionId: params.versionId,
    failureReason: failureMessage(params.error),
    storageKey: params.storageKey,
    objectMayExist: true,
  });
}

export async function uploadNewDocument(params: {
  userId: string;
  req: IncomingMessage;
  signal?: AbortSignal;
  name?: string;
}) {
  const storage = requireObjectStorage();

  const started = await documentService.beginInitialUpload({
    userId: params.userId,
    name: params.name?.trim() || 'Untitled document',
    originalFilename: 'document.pdf',
  });

  let phase: UploadPhase = 'pre_upload';

  try {
    const uploaded = await streamMultipartPdfToStorage({
      req: params.req,
      storage,
      storageKey: started.storageKey,
      signal: params.signal,
    });
    phase = 'object_uploaded';

    await documentService.completeUpload({
      userId: params.userId,
      versionId: started.version.id,
      storageKey: uploaded.storageKey,
      checksum: uploaded.checksum,
      fileSize: uploaded.fileSize,
      originalFilename: uploaded.originalFilename,
    });
    phase = 'stored';

    await enqueueIngestionBestEffort({
      documentId: started.document.id,
      versionId: started.version.id,
    });

    if (!params.name?.trim()) {
      const displayName = sanitizeFilename(uploaded.originalFilename).replace(/\.pdf$/i, '');
      await prisma.document.updateMany({
        where: {
          id: started.document.id,
          userId: params.userId,
          deletedAt: null,
          name: 'Untitled document',
        },
        data: { name: displayName.slice(0, 200) || 'Untitled document' },
      });
    }

    return documentService.getDocumentForUser(started.document.id, params.userId);
  } catch (error) {
    await handleUploadFailure({
      phase,
      userId: params.userId,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      error,
      context: 'document upload failed',
    });
    throw error;
  }
}

export async function uploadReplacementVersion(params: {
  userId: string;
  documentId: string;
  req: IncomingMessage;
  signal?: AbortSignal;
}) {
  const storage = requireObjectStorage();

  const started = await documentService.beginReplacementUpload({
    userId: params.userId,
    documentId: params.documentId,
    originalFilename: 'document.pdf',
  });

  const previousActiveVersionId = started.document.activeVersionId;
  let phase: UploadPhase = 'pre_upload';

  try {
    const uploaded = await streamMultipartPdfToStorage({
      req: params.req,
      storage,
      storageKey: started.storageKey,
      signal: params.signal,
    });
    phase = 'object_uploaded';

    const completed = await documentService.completeUpload({
      userId: params.userId,
      versionId: started.version.id,
      storageKey: uploaded.storageKey,
      checksum: uploaded.checksum,
      fileSize: uploaded.fileSize,
      originalFilename: uploaded.originalFilename,
    });
    phase = 'stored';

    await enqueueIngestionBestEffort({
      documentId: started.document.id,
      versionId: started.version.id,
    });

    if (completed.document.activeVersionId !== previousActiveVersionId) {
      throw new AppError('Upload unexpectedly changed the RAG-active version pointer.', {
        statusCode: 500,
        code: 'ACTIVE_VERSION_MUTATED',
      });
    }

    return {
      document: completed.document,
      version: completed.version,
    };
  } catch (error) {
    await handleUploadFailure({
      phase,
      userId: params.userId,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      error,
      context: 'document replacement upload failed',
    });
    throw error;
  }
}
