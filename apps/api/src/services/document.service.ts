import type { DocumentVersion } from '@prisma/client';
import * as documentRepository from '../repositories/document.repository.js';
import type { DocumentWithActiveVersion } from '../repositories/document.repository.js';
import { buildObjectKey, sanitizeFilename } from '../storage/pdf.js';
import { AppError } from '../utils/errors.js';

export function toVersionDto(version: DocumentVersion) {
  return {
    id: version.id,
    documentId: version.documentId,
    versionNumber: version.versionNumber,
    originalFilename: version.originalFilename,
    mimeType: version.mimeType,
    fileSize: version.fileSize,
    checksum: version.checksum,
    storageStatus: version.storageStatus,
    ingestionStatus: version.ingestionStatus,
    failureReason: version.failureReason,
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString(),
  };
}

function pickLatestStored(versions: DocumentVersion[]): DocumentVersion | null {
  const stored = versions
    .filter((version) => version.storageStatus === 'STORED')
    .sort((a, b) => b.versionNumber - a.versionNumber);
  return stored[0] ?? null;
}

export function toDocumentDto(
  document: DocumentWithActiveVersion,
  options: { includeVersions?: boolean } = {},
) {
  const versions = document.versions ?? [];
  const currentStored =
    document.currentStoredVersion ??
    (versions.length > 0 ? pickLatestStored(versions) : null) ??
    (document.activeVersion?.storageStatus === 'STORED' ? document.activeVersion : null);

  return {
    id: document.id,
    userId: document.userId,
    name: document.name,
    activeVersionId: document.activeVersionId,
    currentStoredVersionId: currentStored?.id ?? null,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    deletedAt: document.deletedAt?.toISOString() ?? null,
    activeVersion: document.activeVersion ? toVersionDto(document.activeVersion) : null,
    currentStoredVersion: currentStored ? toVersionDto(currentStored) : null,
    ...(options.includeVersions ? { versions: versions.map(toVersionDto) } : {}),
  };
}

export async function listDocuments(userId: string) {
  const documents = await documentRepository.listDocumentsForUser(userId);
  return { documents: documents.map((document) => toDocumentDto(document)) };
}

export async function getDocumentForUser(documentId: string, userId: string) {
  const document = await documentRepository.findDocumentDetailForUser(documentId, userId);

  if (!document) {
    throw new AppError('Document not found.', {
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });
  }

  return { document: toDocumentDto(document, { includeVersions: true }) };
}

export async function beginInitialUpload(params: {
  userId: string;
  name: string;
  originalFilename: string;
}) {
  const safeName = params.name.trim().slice(0, 200) || 'Untitled document';
  const safeFilename = sanitizeFilename(params.originalFilename);

  const { document, version } = await documentRepository.createDocumentWithPendingVersion({
    userId: params.userId,
    name: safeName,
    originalFilename: safeFilename,
  });

  const storageKey = buildObjectKey({
    userId: params.userId,
    documentId: document.id,
    versionId: version.id,
  });

  return { document, version, storageKey };
}

export async function beginReplacementUpload(params: {
  userId: string;
  documentId: string;
  originalFilename: string;
}) {
  const safeFilename = sanitizeFilename(params.originalFilename);

  const { document, version } = await documentRepository.createReplacementPendingVersion({
    documentId: params.documentId,
    userId: params.userId,
    originalFilename: safeFilename,
  });

  const storageKey = buildObjectKey({
    userId: params.userId,
    documentId: document.id,
    versionId: version.id,
  });

  return { document, version, storageKey };
}

export async function completeUpload(params: {
  userId: string;
  versionId: string;
  storageKey: string;
  checksum: string;
  fileSize: number;
  originalFilename?: string;
}) {
  const version = await documentRepository.markVersionStored(params);
  const document = await documentRepository.findDocumentDetailForUser(
    version.documentId,
    params.userId,
  );

  if (!document) {
    throw new AppError('Document not found.', {
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });
  }

  // Invariant: activeVersionId is unchanged by storage success.
  return {
    document: toDocumentDto(document, { includeVersions: true }),
    version: toVersionDto(version),
  };
}

export async function failUpload(params: {
  userId: string;
  versionId: string;
  failureReason: string;
  storageKey?: string | null;
  objectMayExist?: boolean;
}): Promise<documentRepository.MarkVersionFailedResult> {
  return documentRepository.markVersionFailed({
    versionId: params.versionId,
    userId: params.userId,
    failureReason: params.failureReason,
    storageKey: params.storageKey,
    enqueueCleanup: Boolean(params.objectMayExist && params.storageKey),
  });
}

export async function resolveDownloadVersion(params: {
  userId: string;
  documentId: string;
  versionId?: string;
}): Promise<DocumentVersion> {
  if (params.versionId) {
    const version = await documentRepository.findStoredVersionForUser({
      documentId: params.documentId,
      versionId: params.versionId,
      userId: params.userId,
    });
    if (!version) {
      throw new AppError('Stored document version not found.', {
        statusCode: 404,
        code: 'DOCUMENT_VERSION_NOT_FOUND',
      });
    }
    return version;
  }

  const latest = await documentRepository.findLatestStoredVersionForUser(
    params.documentId,
    params.userId,
  );
  if (!latest) {
    throw new AppError('No stored version is available for download.', {
      statusCode: 404,
      code: 'NO_STORED_VERSION',
    });
  }
  return latest;
}

export async function softDeleteDocument(documentId: string, userId: string) {
  return documentRepository.softDeleteDocumentForUser(documentId, userId);
}
