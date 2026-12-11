import { env } from '../config/env.js';
import { requireEmbeddingClient } from '../ingestion/embeddings.js';
import * as chunkRepository from '../repositories/chunk.repository.js';
import type { RetrievedChunkWithName } from '../repositories/chunk.repository.js';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../utils/errors.js';

export type RetrievalHit = RetrievedChunkWithName;

export type SourceSnapshotEntry = {
  documentId: string;
  versionId: string;
};

/**
 * Validate that every documentId belongs to the user, is not deleted, and has an active READY version.
 * Returns owned ids and a source snapshot (including when retrieval later finds zero chunks).
 */
export async function assertOwnedActiveDocumentIds(params: {
  userId: string;
  documentIds: string[];
}): Promise<{ documentIds: string[]; snapshot: SourceSnapshotEntry[] }> {
  const unique = [...new Set(params.documentIds)];
  if (unique.length === 0) {
    return { documentIds: [], snapshot: [] };
  }

  const docs = await prisma.document.findMany({
    where: {
      id: { in: unique },
      userId: params.userId,
      deletedAt: null,
    },
    select: {
      id: true,
      activeVersionId: true,
      activeVersion: {
        select: { ingestionStatus: true, storageStatus: true },
      },
    },
  });

  if (docs.length !== unique.length) {
    throw new AppError('One or more documents were not found.', {
      statusCode: 404,
      code: 'DOCUMENT_NOT_FOUND',
    });
  }

  const snapshot: SourceSnapshotEntry[] = [];
  for (const doc of docs) {
    if (
      !doc.activeVersionId ||
      !doc.activeVersion ||
      doc.activeVersion.ingestionStatus !== 'READY' ||
      doc.activeVersion.storageStatus !== 'STORED'
    ) {
      throw new AppError('Document is not ready for chat retrieval.', {
        statusCode: 409,
        code: 'DOCUMENT_NOT_READY',
        details: { documentId: doc.id },
      });
    }
    snapshot.push({
      documentId: doc.id,
      versionId: doc.activeVersionId,
    });
  }

  return { documentIds: unique, snapshot };
}

/**
 * Embed the question and retrieve active READY chunks for the caller.
 * Ownership and active-version filtering are enforced in SQL.
 */
export async function retrieveRelevantChunks(params: {
  userId: string;
  query: string;
  documentIds?: string[];
  limit?: number;
  maxDistance?: number;
}): Promise<{ hits: RetrievalHit[]; snapshot: SourceSnapshotEntry[] }> {
  const query = params.query.trim();
  if (!query) {
    throw new AppError('Query text is required.', {
      statusCode: 400,
      code: 'INVALID_QUERY',
    });
  }

  let scopedIds: string[] | undefined;
  let scopedSnapshot: SourceSnapshotEntry[] = [];
  if (params.documentIds && params.documentIds.length > 0) {
    const owned = await assertOwnedActiveDocumentIds({
      userId: params.userId,
      documentIds: params.documentIds,
    });
    scopedIds = owned.documentIds;
    scopedSnapshot = owned.snapshot;
  }

  const embedder = requireEmbeddingClient();
  const [vector] = await embedder.embedTexts([query]);
  if (!vector) {
    throw new AppError('Failed to embed retrieval query.', {
      statusCode: 502,
      code: 'EMBEDDING_FAILED',
    });
  }

  // Over-fetch slightly so diversification still fills the limit.
  const fetchLimit = Math.min(
    50,
    (params.limit ?? env.RETRIEVAL_DEFAULT_LIMIT) * 3,
  );

  const raw = await chunkRepository.searchActiveVersionChunks({
    userId: params.userId,
    documentIds: scopedIds,
    queryEmbedding: vector,
    limit: fetchLimit,
    maxDistance: params.maxDistance ?? env.RETRIEVAL_MAX_DISTANCE,
  });

  const diversified = chunkRepository.diversifyChunksByDocument(
    raw,
    env.RETRIEVAL_MAX_CHUNKS_PER_DOCUMENT,
  );
  const hits = diversified.slice(0, params.limit ?? env.RETRIEVAL_DEFAULT_LIMIT);

  // Start from scoped docs so empty retrieval still validates those documents at persist.
  const snapshotMap = new Map<string, SourceSnapshotEntry>(
    scopedSnapshot.map((entry) => [entry.documentId, entry]),
  );
  for (const hit of hits) {
    snapshotMap.set(hit.documentId, {
      documentId: hit.documentId,
      versionId: hit.versionId,
    });
  }

  return { hits, snapshot: [...snapshotMap.values()] };
}

/**
 * Confirm every snapshot entry is still the document's active READY version and not deleted.
 */
export async function assertSourceSnapshotFresh(params: {
  userId: string;
  snapshot: SourceSnapshotEntry[];
}): Promise<{ fresh: boolean; reason?: 'DELETED' | 'SUPERSEDED' | 'NOT_READY' }> {
  if (params.snapshot.length === 0) {
    return { fresh: true };
  }

  for (const entry of params.snapshot) {
    const doc = await prisma.document.findFirst({
      where: {
        id: entry.documentId,
        userId: params.userId,
      },
      select: {
        deletedAt: true,
        activeVersionId: true,
        activeVersion: {
          select: { ingestionStatus: true, storageStatus: true },
        },
      },
    });

    if (!doc || doc.deletedAt) {
      return { fresh: false, reason: 'DELETED' };
    }
    if (doc.activeVersionId !== entry.versionId) {
      return { fresh: false, reason: 'SUPERSEDED' };
    }
    if (
      !doc.activeVersion ||
      doc.activeVersion.ingestionStatus !== 'READY' ||
      doc.activeVersion.storageStatus !== 'STORED'
    ) {
      return { fresh: false, reason: 'NOT_READY' };
    }
  }

  return { fresh: true };
}

/** @deprecated Prefer retrieveRelevantChunks with documentIds. */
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
