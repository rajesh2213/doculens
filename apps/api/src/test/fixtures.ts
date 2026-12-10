import type { Document, DocumentVersion } from '@prisma/client';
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
}): Promise<DocumentVersion> {
  assertTestDatabase();

  return prisma.documentVersion.create({
    data: {
      documentId: data.documentId,
      versionNumber: data.versionNumber,
      originalFilename: data.originalFilename,
      mimeType: data.mimeType,
      fileSize: data.fileSize,
      status: 'PENDING',
    },
  });
}
