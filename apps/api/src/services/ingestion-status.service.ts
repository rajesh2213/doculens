import * as ingestionRepository from '../repositories/ingestion.repository.js';
import { AppError } from '../utils/errors.js';

export async function getIngestionStatusForUser(params: {
  userId: string;
  documentId: string;
  versionId?: string;
}) {
  const status = await ingestionRepository.getVersionIngestionStatusForUser(params);
  if (!status) {
    throw new AppError('Document not found.', {
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });
  }
  return status;
}
