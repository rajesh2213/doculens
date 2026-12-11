import type { Document, DocumentVersion, StorageStatus, IngestionStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { assertTestDatabase } from './db.js';

export async function createTestDocument(data: {
  userId: string;
  name: string;
  activeVersionId?: string | null;
  deletedAt?: Date | null;
}): Promise<Document> {
  assertTestDatabase();

  return prisma.document.create({
    data: {
      userId: data.userId,
      name: data.name,
      activeVersionId: data.activeVersionId ?? null,
      deletedAt: data.deletedAt ?? null,
    },
  });
}

export async function createTestDocumentVersion(data: {
  documentId: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  storageKey?: string | null;
  checksum?: string | null;
  storageStatus?: StorageStatus;
  ingestionStatus?: IngestionStatus;
  failureReason?: string | null;
}): Promise<DocumentVersion> {
  assertTestDatabase();

  return prisma.documentVersion.create({
    data: {
      documentId: data.documentId,
      versionNumber: data.versionNumber,
      originalFilename: data.originalFilename,
      mimeType: data.mimeType,
      fileSize: data.fileSize,
      storageKey: data.storageKey ?? null,
      checksum: data.checksum ?? null,
      storageStatus: data.storageStatus ?? 'PENDING',
      ingestionStatus: data.ingestionStatus ?? 'NOT_STARTED',
      failureReason: data.failureReason ?? null,
    },
  });
}
