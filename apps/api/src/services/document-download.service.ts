import * as documentService from './document.service.js';
import { requireObjectStorage } from '../storage/r2-client.js';
import { AppError } from '../utils/errors.js';

const DOWNLOAD_URL_TTL_SECONDS = 120;

export async function createDownloadUrl(params: {
  userId: string;
  documentId: string;
  versionId?: string;
}) {
  const version = await documentService.resolveDownloadVersion(params);

  if (!version.storageKey) {
    throw new AppError('Stored document version is missing object storage metadata.', {
      statusCode: 404,
      code: 'DOCUMENT_VERSION_NOT_FOUND',
    });
  }

  const storage = requireObjectStorage();
  const signed = await storage.getSignedDownloadUrl({
    key: version.storageKey,
    filename: version.originalFilename,
    expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
  });

  return {
    url: signed.url,
    expiresAt: signed.expiresAt.toISOString(),
    versionId: version.id,
    filename: version.originalFilename,
  };
}
