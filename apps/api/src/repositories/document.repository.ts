import type {
  CleanupReason,
  Document,
  DocumentVersion,
  IngestionStatus,
  Prisma,
  StorageStatus,
} from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../utils/errors.js';

export type DocumentWithActiveVersion = Document & {
  activeVersion: DocumentVersion | null;
  currentStoredVersion?: DocumentVersion | null;
  versions?: DocumentVersion[];
};

export type PendingUploadVersion = {
  document: Document;
  version: DocumentVersion;
};

export async function listDocumentsForUser(userId: string): Promise<DocumentWithActiveVersion[]> {
  const documents = await prisma.document.findMany({
    where: {
      userId,
      deletedAt: null,
    },
    include: {
      activeVersion: true,
      versions: {
        where: { storageStatus: 'STORED' },
        orderBy: { versionNumber: 'desc' },
        take: 1,
      },
    },
    orderBy: { updatedAt: 'desc' },
  });

  return documents.map((document) => ({
    ...document,
    currentStoredVersion: document.versions[0] ?? null,
    versions: undefined,
  }));
}

export async function findDocumentForUser(
  documentId: string,
  userId: string,
): Promise<DocumentWithActiveVersion | null> {
  const document = await prisma.document.findFirst({
    where: {
      id: documentId,
      userId,
      deletedAt: null,
    },
    include: {
      activeVersion: true,
      versions: {
        where: { storageStatus: 'STORED' },
        orderBy: { versionNumber: 'desc' },
        take: 1,
      },
    },
  });

  if (!document) {
    return null;
  }

  return {
    ...document,
    currentStoredVersion: document.versions[0] ?? null,
    versions: undefined,
  };
}

export async function findDocumentDetailForUser(
  documentId: string,
  userId: string,
): Promise<DocumentWithActiveVersion | null> {
  const document = await prisma.document.findFirst({
    where: {
      id: documentId,
      userId,
      deletedAt: null,
    },
    include: {
      activeVersion: true,
      versions: {
        orderBy: { versionNumber: 'desc' },
      },
    },
  });

  if (!document) {
    return null;
  }

  const currentStoredVersion =
    document.versions.find((version) => version.storageStatus === 'STORED') ?? null;

  return {
    ...document,
    currentStoredVersion,
  };
}

export async function findLatestStoredVersionForUser(
  documentId: string,
  userId: string,
): Promise<DocumentVersion | null> {
  return prisma.documentVersion.findFirst({
    where: {
      documentId,
      storageStatus: 'STORED',
      document: {
        userId,
        deletedAt: null,
      },
    },
    orderBy: { versionNumber: 'desc' },
  });
}

/** Lightweight status probe used after R2 upload when DB finalization may have failed. */
export async function findVersionStorageStatusForUser(
  versionId: string,
  userId: string,
): Promise<StorageStatus | null> {
  const version = await prisma.documentVersion.findFirst({
    where: {
      id: versionId,
      document: { userId },
    },
    select: { storageStatus: true },
  });
  return version?.storageStatus ?? null;
}

export async function findStoredVersionForUser(params: {
  documentId: string;
  versionId: string;
  userId: string;
}): Promise<DocumentVersion | null> {
  return prisma.documentVersion.findFirst({
    where: {
      id: params.versionId,
      documentId: params.documentId,
      storageStatus: 'STORED',
      document: {
        userId: params.userId,
        deletedAt: null,
      },
    },
  });
}

/**
 * Create a document and its first PENDING version in one transaction.
 * Does not upload bytes; caller streams to R2 then marks STORED/FAILED.
 */
export async function createDocumentWithPendingVersion(params: {
  userId: string;
  name: string;
  originalFilename: string;
  mimeType?: string;
}): Promise<PendingUploadVersion> {
  return prisma.$transaction(async (tx) => {
    const document = await tx.document.create({
      data: {
        userId: params.userId,
        name: params.name,
      },
    });

    const version = await tx.documentVersion.create({
      data: {
        documentId: document.id,
        versionNumber: 1,
        originalFilename: params.originalFilename,
        mimeType: params.mimeType ?? 'application/pdf',
        fileSize: 0,
        storageStatus: 'PENDING',
        ingestionStatus: 'NOT_STARTED',
      },
    });

    return { document, version };
  });
}

/**
 * Allocate the next version number under a document row lock.
 * Does not hold the lock during upload — only during allocation.
 */
export async function createReplacementPendingVersion(params: {
  documentId: string;
  userId: string;
  originalFilename: string;
  mimeType?: string;
}): Promise<PendingUploadVersion> {
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "Document"
        WHERE id = ${params.documentId}
          AND "userId" = ${params.userId}
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new AppError('Document not found.', {
          statusCode: 404,
          code: 'DOCUMENT_NOT_FOUND',
        });
      }

      const aggregate = await tx.documentVersion.aggregate({
        where: { documentId: params.documentId },
        _max: { versionNumber: true },
      });

      const nextVersionNumber = (aggregate._max.versionNumber ?? 0) + 1;

      const version = await tx.documentVersion.create({
        data: {
          documentId: params.documentId,
          versionNumber: nextVersionNumber,
          originalFilename: params.originalFilename,
          mimeType: params.mimeType ?? 'application/pdf',
          fileSize: 0,
          storageStatus: 'PENDING',
          ingestionStatus: 'NOT_STARTED',
        },
      });

      const document = await tx.document.findUniqueOrThrow({
        where: { id: params.documentId },
      });

      return { document, version };
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (isUniqueVersionConflict(error)) {
      throw new AppError('A concurrent version update is in progress. Please retry.', {
        statusCode: 409,
        code: 'VERSION_CONFLICT',
        cause: error,
      });
    }
    throw error;
  }
}

export async function markVersionStored(params: {
  versionId: string;
  userId: string;
  storageKey: string;
  checksum: string;
  fileSize: number;
  originalFilename?: string;
}): Promise<DocumentVersion> {
  const updated = await prisma.documentVersion.updateMany({
    where: {
      id: params.versionId,
      storageStatus: 'PENDING',
      document: {
        userId: params.userId,
        deletedAt: null,
      },
    },
    data: {
      storageKey: params.storageKey,
      checksum: params.checksum,
      fileSize: params.fileSize,
      storageStatus: 'STORED',
      ingestionStatus: 'NOT_STARTED',
      failureReason: null,
      ingestionAttemptId: null,
      ingestionStartedAt: null,
      // Eligible for enqueue reconciliation immediately after storage success.
      ingestionAvailableAt: new Date(),
      ...(params.originalFilename ? { originalFilename: params.originalFilename } : {}),
    },
  });

  if (updated.count !== 1) {
    throw new AppError('Pending document version not found.', {
      statusCode: 404,
      code: 'DOCUMENT_VERSION_NOT_FOUND',
    });
  }

  // Intentionally does not touch Document.activeVersionId (RAG-only pointer).
  return prisma.documentVersion.findUniqueOrThrow({ where: { id: params.versionId } });
}

export type MarkVersionFailedResult =
  | { transitioned: true; version: DocumentVersion }
  | { transitioned: false };

/**
 * Atomically marks a version FAILED only while it is still PENDING.
 * Uses updateMany with storageStatus=PENDING so a concurrent STORED transition
 * cannot be demoted, and UPLOAD_FAILED cleanup is created only when the
 * conditional update affects exactly one row.
 */
export async function markVersionFailed(params: {
  versionId: string;
  userId: string;
  failureReason: string;
  storageKey?: string | null;
  enqueueCleanup?: boolean;
}): Promise<MarkVersionFailedResult> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.documentVersion.updateMany({
      where: {
        id: params.versionId,
        storageStatus: 'PENDING',
        document: {
          userId: params.userId,
        },
      },
      data: {
        storageStatus: 'FAILED',
        failureReason: params.failureReason.slice(0, 500),
        ...(params.storageKey ? { storageKey: params.storageKey } : {}),
      },
    });

    if (updated.count !== 1) {
      return { transitioned: false };
    }

    const version = await tx.documentVersion.findUniqueOrThrow({
      where: { id: params.versionId },
    });

    const storageKey = params.storageKey ?? version.storageKey;

    if (params.enqueueCleanup && storageKey) {
      await tx.storageCleanupJob.create({
        data: {
          storageKey,
          documentId: version.documentId,
          versionId: version.id,
          reason: 'UPLOAD_FAILED',
          status: 'PENDING',
        },
      });
    }

    return { transitioned: true, version };
  });
}

export async function enqueueStorageCleanup(params: {
  storageKey: string;
  documentId?: string | null;
  versionId?: string | null;
  reason: CleanupReason;
}): Promise<void> {
  await prisma.storageCleanupJob.create({
    data: {
      storageKey: params.storageKey,
      documentId: params.documentId ?? null,
      versionId: params.versionId ?? null,
      reason: params.reason,
      status: 'PENDING',
    },
  });
}

/**
 * Sets activeVersionId only when the version belongs to the same owned document
 * and is STORED + ingestion READY. Phase 2 upload success must not call this.
 */
export async function setActiveVersion(params: {
  documentId: string;
  userId: string;
  versionId: string;
}): Promise<DocumentWithActiveVersion> {
  const version = await prisma.documentVersion.findFirst({
    where: {
      id: params.versionId,
      documentId: params.documentId,
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
      document: {
        userId: params.userId,
        deletedAt: null,
      },
    },
  });

  if (!version) {
    throw new AppError('Document version not found for this document.', {
      statusCode: 404,
      code: 'DOCUMENT_VERSION_NOT_FOUND',
    });
  }

  try {
    const updated = await prisma.document.updateMany({
      where: {
        id: params.documentId,
        userId: params.userId,
        deletedAt: null,
      },
      data: { activeVersionId: params.versionId },
    });

    if (updated.count !== 1) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    const document = await findDocumentDetailForUser(params.documentId, params.userId);
    if (!document) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    return document;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (isActiveVersionInvariantError(error)) {
      throw new AppError('activeVersionId must belong to the same document.', {
        statusCode: 400,
        code: 'INVALID_ACTIVE_VERSION',
      });
    }
    throw error;
  }
}

/**
 * Soft-delete a document and enqueue durable R2 cleanup jobs in one transaction.
 */
export async function softDeleteDocumentForUser(
  documentId: string,
  userId: string,
): Promise<{ alreadyDeleted: boolean }> {
  return prisma.$transaction(async (tx) => {
    const document = await tx.document.findFirst({
      where: {
        id: documentId,
        userId,
      },
      include: {
        versions: {
          where: {
            storageKey: { not: null },
          },
          select: {
            id: true,
            storageKey: true,
          },
        },
      },
    });

    if (!document || document.userId !== userId) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    if (document.deletedAt) {
      return { alreadyDeleted: true };
    }

    await tx.document.update({
      where: { id: documentId },
      data: {
        deletedAt: new Date(),
        activeVersionId: null,
      },
    });

    // Soft-deleted documents must not remain retrievable via chunks.
    await tx.documentChunk.deleteMany({ where: { documentId } });

    const jobs = document.versions
      .filter((version) => typeof version.storageKey === 'string' && version.storageKey.length > 0)
      .map((version) => ({
        storageKey: version.storageKey as string,
        documentId: document.id,
        versionId: version.id,
        reason: 'DOCUMENT_DELETED' as const,
        status: 'PENDING' as const,
      }));

    if (jobs.length > 0) {
      await tx.storageCleanupJob.createMany({ data: jobs });
    }

    return { alreadyDeleted: false };
  });
}

/** @deprecated Prefer softDeleteDocumentForUser for product deletes. */
export async function deleteDocumentForUser(documentId: string, userId: string): Promise<void> {
  await softDeleteDocumentForUser(documentId, userId);
}

function isActiveVersionInvariantError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const message = 'message' in error ? String((error as { message: unknown }).message) : '';
  return (
    message.includes('activeVersionId must reference a DocumentVersion') ||
    message.includes('Cannot reassign documentId of an active DocumentVersion')
  );
}

function isUniqueVersionConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as Prisma.PrismaClientKnownRequestError).code === 'P2002'
  );
}

export type { Document, DocumentVersion, Prisma, StorageStatus, IngestionStatus, CleanupReason };
