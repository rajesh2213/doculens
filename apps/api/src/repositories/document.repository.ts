import type { Document, DocumentVersion, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../utils/errors.js';

export type DocumentWithActiveVersion = Document & {
  activeVersion: DocumentVersion | null;
};

export async function listDocumentsForUser(userId: string): Promise<DocumentWithActiveVersion[]> {
  return prisma.document.findMany({
    where: {
      userId,
      deletedAt: null,
    },
    include: {
      activeVersion: true,
    },
    orderBy: { updatedAt: 'desc' },
  });
}

export async function findDocumentForUser(
  documentId: string,
  userId: string,
): Promise<DocumentWithActiveVersion | null> {
  return prisma.document.findFirst({
    where: {
      id: documentId,
      userId,
      deletedAt: null,
    },
    include: {
      activeVersion: true,
    },
  });
}

/**
 * Sets activeVersionId only when the version belongs to the same owned document.
 * Relies on application checks plus DB triggers for defense in depth.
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

    const document = await findDocumentForUser(params.documentId, params.userId);
    if (!document) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    return document;
  } catch (error) {
    if (isAppError(error)) {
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
 * Hard-delete a document owned by the user.
 * Nulls activeVersionId inside the same transaction before delete to avoid
 * circular FK deadlocks with DocumentVersion.
 */
export async function deleteDocumentForUser(
  documentId: string,
  userId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const document = await tx.document.findFirst({
      where: {
        id: documentId,
        userId,
        deletedAt: null,
      },
      select: { id: true },
    });

    if (!document) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    await tx.document.update({
      where: { id: documentId },
      data: { activeVersionId: null },
    });

    await tx.document.delete({
      where: { id: documentId },
    });
  });
}

function isActiveVersionInvariantError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const message = 'message' in error ? String((error as { message: unknown }).message) : '';
  return (
    message.includes('activeVersionId must reference a DocumentVersion') ||
    message.includes('Cannot reassign documentId of an active DocumentVersion')
  );
}

function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export type { Document, DocumentVersion, Prisma };
