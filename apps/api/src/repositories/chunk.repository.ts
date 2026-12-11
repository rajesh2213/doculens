import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';

export type ChunkInsert = {
  chunkIndex: number;
  pageNumber: number;
  content: string;
  tokenCount: number;
  embedding: number[];
};

export type RetrievedChunk = {
  id: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  pageNumber: number;
  content: string;
  distance: number;
};

/** Build a pgvector literal from finite numbers only (never from user text). */
export function toVectorLiteral(embedding: number[]): string {
  if (embedding.length === 0 || !embedding.every((n) => Number.isFinite(n))) {
    throw new Error('Invalid embedding vector.');
  }
  return `[${embedding.join(',')}]`;
}

/**
 * Unfenced version chunk delete. Do not call from stale-worker-accessible paths.
 * Prefer attempt-fenced markIngestionFailed, publishIngestionSuccess, or soft-delete TX.
 */
export async function deleteChunksForVersion(versionId: string): Promise<number> {
  const result = await prisma.documentChunk.deleteMany({ where: { versionId } });
  return result.count;
}

export async function deleteChunksForDocument(documentId: string): Promise<number> {
  const result = await prisma.documentChunk.deleteMany({ where: { documentId } });
  return result.count;
}

export async function countChunksForVersion(versionId: string): Promise<number> {
  return prisma.documentChunk.count({ where: { versionId } });
}

/**
 * Replace all chunks for a version inside the caller's transaction client.
 * Vector values are validated numeric literals bound as text then cast to vector.
 */
export async function replaceVersionChunks(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    documentId: string;
    versionId: string;
    chunks: ChunkInsert[];
  },
): Promise<void> {
  await tx.documentChunk.deleteMany({ where: { versionId: params.versionId } });

  for (const chunk of params.chunks) {
    const id = randomUUID();
    const vector = toVectorLiteral(chunk.embedding);
    await tx.$executeRaw`
      INSERT INTO "DocumentChunk"
        ("id", "userId", "documentId", "versionId", "chunkIndex", "pageNumber", "content", "tokenCount", "embedding", "createdAt")
      VALUES
        (
          ${id},
          ${params.userId},
          ${params.documentId},
          ${params.versionId},
          ${chunk.chunkIndex},
          ${chunk.pageNumber},
          ${chunk.content},
          ${chunk.tokenCount},
          CAST(${vector} AS vector),
          NOW()
        )
    `;
  }
}

export type RetrievedChunkWithName = RetrievedChunk & {
  documentName: string;
};

/**
 * Similarity search scoped in SQL to the caller's active READY version only.
 * Optional documentIds must already be ownership-validated by the caller.
 */
export async function searchActiveVersionChunks(params: {
  userId: string;
  documentId?: string;
  documentIds?: string[];
  queryEmbedding: number[];
  limit?: number;
  maxDistance?: number;
}): Promise<RetrievedChunkWithName[]> {
  const limit = params.limit ?? env.RETRIEVAL_DEFAULT_LIMIT;
  const maxDistance = params.maxDistance ?? env.RETRIEVAL_MAX_DISTANCE;
  const vector = toVectorLiteral(params.queryEmbedding);

  const scopedIds =
    params.documentIds && params.documentIds.length > 0
      ? params.documentIds
      : params.documentId
        ? [params.documentId]
        : null;

  const documentFilter =
    scopedIds && scopedIds.length > 0
      ? Prisma.sql`AND c."documentId" IN (${Prisma.join(scopedIds)})`
      : Prisma.empty;

  const rows = await prisma.$queryRaw<RetrievedChunkWithName[]>`
    SELECT
      c."id",
      c."documentId",
      c."versionId",
      c."chunkIndex",
      c."pageNumber",
      c."content",
      d."name" AS "documentName",
      (c."embedding" <=> CAST(${vector} AS vector)) AS "distance"
    FROM "DocumentChunk" c
    INNER JOIN "Document" d
      ON d."id" = c."documentId"
    INNER JOIN "DocumentVersion" v
      ON v."id" = c."versionId"
    WHERE c."userId" = ${params.userId}
      AND d."userId" = ${params.userId}
      AND d."deletedAt" IS NULL
      AND d."activeVersionId" = c."versionId"
      AND v."ingestionStatus" = 'READY'
      AND v."storageStatus" = 'STORED'
      ${documentFilter}
      AND (c."embedding" <=> CAST(${vector} AS vector)) <= ${maxDistance}
    ORDER BY c."embedding" <=> CAST(${vector} AS vector) ASC
    LIMIT ${limit}
  `;

  return rows.map((row) => ({
    ...row,
    distance: Number(row.distance),
  }));
}

/**
 * Keep at most `maxPerDocument` chunks per document while preserving distance order.
 */
export function diversifyChunksByDocument<T extends { documentId: string }>(
  chunks: T[],
  maxPerDocument: number,
): T[] {
  const counts = new Map<string, number>();
  const selected: T[] = [];
  for (const chunk of chunks) {
    const used = counts.get(chunk.documentId) ?? 0;
    if (used >= maxPerDocument) continue;
    counts.set(chunk.documentId, used + 1);
    selected.push(chunk);
  }
  return selected;
}
