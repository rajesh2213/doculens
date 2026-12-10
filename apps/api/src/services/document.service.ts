import type { DocumentVersion } from '@prisma/client';
import * as documentRepository from '../repositories/document.repository.js';
import type { DocumentWithActiveVersion } from '../repositories/document.repository.js';
import { AppError } from '../utils/errors.js';

function toVersionDto(version: DocumentVersion) {
  return {
    id: version.id,
    documentId: version.documentId,
    versionNumber: version.versionNumber,
    originalFilename: version.originalFilename,
    mimeType: version.mimeType,
    fileSize: version.fileSize,
    storageKey: version.storageKey,
    checksum: version.checksum,
    status: version.status,
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString(),
  };
}

function toDocumentDto(document: DocumentWithActiveVersion) {
  return {
    id: document.id,
    userId: document.userId,
    name: document.name,
    activeVersionId: document.activeVersionId,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    deletedAt: document.deletedAt?.toISOString() ?? null,
    activeVersion: document.activeVersion ? toVersionDto(document.activeVersion) : null,
  };
}

export async function listDocuments(userId: string) {
  const documents = await documentRepository.listDocumentsForUser(userId);
  return { documents: documents.map(toDocumentDto) };
}

export async function getDocumentForUser(documentId: string, userId: string) {
  const document = await documentRepository.findDocumentForUser(documentId, userId);

  if (!document) {
    throw new AppError('Document not found.', {
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });
  }

  return { document: toDocumentDto(document) };
}
