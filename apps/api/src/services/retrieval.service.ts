import { env } from '../config/env.js';
import { requireEmbeddingClient } from '../ingestion/embeddings.js';
import * as chunkRepository from '../repositories/chunk.repository.js';
import { AppError } from '../utils/errors.js';

export type RetrievalHit = {
  documentId: string;
  versionId: string;
  chunkIndex: number;
  pageNumber: number;
  content: string;
  distance: number;
};

/**
 * Phase 3 retrieval foundation for Phase 4 chat.
 * Ownership and active READY version filtering are enforced in SQL.
 */
export async function retrieveRelevantChunks(params: {
  userId: string;
  documentId: string;
  query: string;
  limit?: number;
  maxDistance?: number;
}): Promise<RetrievalHit[]> {
  const query = params.query.trim();
  if (!query) {
    throw new AppError('Query text is required.', {
      statusCode: 400,
      code: 'INVALID_QUERY',
    });
  }

  const embedder = requireEmbeddingClient();
  const [vector] = await embedder.embedTexts([query]);
  if (!vector) {
    throw new AppError('Failed to embed retrieval query.', {
      statusCode: 502,
      code: 'EMBEDDING_FAILED',
    });
  }

  return chunkRepository.searchActiveVersionChunks({
    userId: params.userId,
    documentId: params.documentId,
    queryEmbedding: vector,
    limit: params.limit ?? env.RETRIEVAL_DEFAULT_LIMIT,
    maxDistance: params.maxDistance ?? env.RETRIEVAL_MAX_DISTANCE,
  });
}

export async function retrieveRelevantChunksByEmbedding(params: {
  userId: string;
  documentId: string;
  queryEmbedding: number[];
  limit?: number;
  maxDistance?: number;
}): Promise<RetrievalHit[]> {
  return chunkRepository.searchActiveVersionChunks({
    userId: params.userId,
    documentId: params.documentId,
    queryEmbedding: params.queryEmbedding,
    limit: params.limit ?? env.RETRIEVAL_DEFAULT_LIMIT,
    maxDistance: params.maxDistance ?? env.RETRIEVAL_MAX_DISTANCE,
  });
}
