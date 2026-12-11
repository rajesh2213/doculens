import { randomUUID } from 'node:crypto';
import type { DocumentVersion, IngestionStatus } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../utils/errors.js';
import * as chunkRepository from './chunk.repository.js';
import type { ChunkInsert } from './chunk.repository.js';

export type IngestionClaimResult =
  | {
      claimed: true;
      version: DocumentVersion;
      userId: string;
      documentDeleted: boolean;
      attemptId: string;
    }
  | { claimed: false; reason: 'NOT_FOUND' | 'NOT_ELIGIBLE' | 'ALREADY_READY' | 'IN_PROGRESS' };

export type ReconcileCandidate = {
  versionId: string;
  documentId: string;
};

/**
 * Conditionally move a version into PROCESSING and assign a new attempt fencing token.
 * Allows reclaim of stale PROCESSING leases after worker crashes.
 */
export async function claimVersionForIngestion(params: {
  versionId: string;
  documentId: string;
}): Promise<IngestionClaimResult> {
  const version = await prisma.documentVersion.findFirst({
    where: {
      id: params.versionId,
      documentId: params.documentId,
    },
    include: {
      document: {
        select: { userId: true, deletedAt: true },
      },
    },
  });

  if (!version) {
    return { claimed: false, reason: 'NOT_FOUND' };
  }

  if (version.ingestionStatus === 'READY' && version.storageStatus === 'STORED') {
    return { claimed: false, reason: 'ALREADY_READY' };
  }

  if (version.storageStatus !== 'STORED' || !version.storageKey) {
    return { claimed: false, reason: 'NOT_ELIGIBLE' };
  }

  const leaseExpiredAt = new Date(Date.now() - env.INGESTION_PROCESSING_LEASE_MS);
  const now = new Date();
  const attemptId = randomUUID();

  const updated = await prisma.documentVersion.updateMany({
    where: {
      id: params.versionId,
      documentId: params.documentId,
      storageStatus: 'STORED',
      OR: [
        { ingestionStatus: 'NOT_STARTED' },
        { ingestionStatus: 'FAILED' },
        {
          ingestionStatus: 'PROCESSING',
          OR: [{ ingestionStartedAt: null }, { ingestionStartedAt: { lt: leaseExpiredAt } }],
        },
      ],
    },
    data: {
      ingestionStatus: 'PROCESSING',
      ingestionStartedAt: now,
      ingestionAttemptId: attemptId,
      failureReason: null,
    },
  });

  if (updated.count !== 1) {
    const current = await prisma.documentVersion.findUnique({ where: { id: params.versionId } });
    if (current?.ingestionStatus === 'PROCESSING') {
      return { claimed: false, reason: 'IN_PROGRESS' };
    }
    if (current?.ingestionStatus === 'READY') {
      return { claimed: false, reason: 'ALREADY_READY' };
    }
    return { claimed: false, reason: 'NOT_ELIGIBLE' };
  }

  const claimed = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: params.versionId },
  });

  return {
    claimed: true,
    version: claimed,
    userId: version.document.userId,
    documentDeleted: version.document.deletedAt !== null,
    attemptId,
  };
}

/**
 * Release a PROCESSING claim back to NOT_STARTED so BullMQ can retry immediately.
 * Only the holder of attemptId can release.
 */
export async function releaseIngestionClaim(params: {
  versionId: string;
  attemptId: string;
}): Promise<{ released: boolean }> {
  const updated = await prisma.documentVersion.updateMany({
    where: {
      id: params.versionId,
      ingestionStatus: 'PROCESSING',
      ingestionAttemptId: params.attemptId,
    },
    data: {
      ingestionStatus: 'NOT_STARTED',
      ingestionStartedAt: null,
      ingestionAttemptId: null,
      // Eligible for immediate re-claim by the next BullMQ attempt / reconciler.
      ingestionAvailableAt: new Date(),
    },
  });

  return { released: updated.count === 1 };
}

/**
 * Terminal failure: atomically fence by attemptId, then delete version chunks and mark FAILED.
 * Stale callers (wrong/missing token) touch neither chunks nor status.
 */
export async function markIngestionFailed(params: {
  versionId: string;
  attemptId: string;
  failureReason: string;
}): Promise<{ updated: boolean }> {
  return prisma.$transaction(async (tx) => {
    // Fence first: only the owning PROCESSING attempt may proceed.
    const updated = await tx.documentVersion.updateMany({
      where: {
        id: params.versionId,
        ingestionStatus: 'PROCESSING',
        ingestionAttemptId: params.attemptId,
      },
      data: {
        ingestionStatus: 'FAILED',
        failureReason: params.failureReason.slice(0, 500),
        ingestionStartedAt: null,
        ingestionAttemptId: null,
        ingestionAvailableAt: null,
      },
    });

    if (updated.count !== 1) {
      return { updated: false };
    }

    await tx.documentChunk.deleteMany({ where: { versionId: params.versionId } });
    return { updated: true };
  });
}

/**
 * Persist chunks, mark READY, and activate when eligible.
 * All mutations require the caller's attempt fencing token.
 */
export async function publishIngestionSuccess(params: {
  userId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  attemptId: string;
  chunks: ChunkInsert[];
}): Promise<{ activated: boolean; ready: boolean; rejected: boolean }> {
  return prisma.$transaction(async (tx) => {
    const documentRows = await tx.$queryRaw<
      Array<{ id: string; activeVersionId: string | null; deletedAt: Date | null; userId: string }>
    >`
      SELECT id, "activeVersionId", "deletedAt", "userId"
      FROM "Document"
      WHERE id = ${params.documentId}
        AND "userId" = ${params.userId}
      FOR UPDATE
    `;

    const document = documentRows[0];
    if (!document) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }

    if (document.deletedAt) {
      const failed = await tx.documentVersion.updateMany({
        where: {
          id: params.versionId,
          ingestionStatus: 'PROCESSING',
          ingestionAttemptId: params.attemptId,
        },
        data: {
          ingestionStatus: 'FAILED',
          failureReason: 'DOCUMENT_DELETED',
          ingestionStartedAt: null,
          ingestionAttemptId: null,
          ingestionAvailableAt: null,
        },
      });
      if (failed.count === 1) {
        await tx.documentChunk.deleteMany({ where: { versionId: params.versionId } });
        return { activated: false, ready: false, rejected: false };
      }
      return { activated: false, ready: false, rejected: true };
    }

    const stillOwned = await tx.documentVersion.findFirst({
      where: {
        id: params.versionId,
        documentId: params.documentId,
        ingestionStatus: 'PROCESSING',
        storageStatus: 'STORED',
        ingestionAttemptId: params.attemptId,
      },
    });
    if (!stillOwned) {
      return { activated: false, ready: false, rejected: true };
    }

    await chunkRepository.replaceVersionChunks(tx, {
      userId: params.userId,
      documentId: params.documentId,
      versionId: params.versionId,
      chunks: params.chunks,
    });

    const chunkCount = await tx.documentChunk.count({ where: { versionId: params.versionId } });
    if (chunkCount !== params.chunks.length) {
      throw new AppError('Chunk persistence verification failed.', {
        statusCode: 500,
        code: 'INGESTION_PERSISTENCE_INCOMPLETE',
      });
    }

    const markedReady = await tx.documentVersion.updateMany({
      where: {
        id: params.versionId,
        documentId: params.documentId,
        ingestionStatus: 'PROCESSING',
        storageStatus: 'STORED',
        ingestionAttemptId: params.attemptId,
      },
      data: {
        ingestionStatus: 'READY',
        failureReason: null,
        ingestionStartedAt: null,
        ingestionAttemptId: null,
        ingestionAvailableAt: null,
      },
    });

    if (markedReady.count !== 1) {
      await tx.documentChunk.deleteMany({ where: { versionId: params.versionId } });
      return { activated: false, ready: false, rejected: true };
    }

    let canActivate = document.activeVersionId === null;
    if (document.activeVersionId) {
      const active = await tx.documentVersion.findUnique({
        where: { id: document.activeVersionId },
        select: { versionNumber: true },
      });
      canActivate = !active || active.versionNumber < params.versionNumber;
    }

    if (!canActivate) {
      return { activated: false, ready: true, rejected: false };
    }

    const activated = await tx.document.updateMany({
      where: {
        id: params.documentId,
        userId: params.userId,
        deletedAt: null,
      },
      data: { activeVersionId: params.versionId },
    });

    return { activated: activated.count === 1, ready: true, rejected: false };
  });
}

/**
 * Atomically reserve a bounded batch of versions that need an ingestion job.
 * Includes STORED+NOT_STARTED and STORED+PROCESSING with an expired lease.
 * Only bumps ingestionAvailableAt (does not clear attempt tokens).
 * Uses FOR UPDATE SKIP LOCKED so concurrent reconcilers do not collide.
 */
export async function claimVersionsForIngestionReconcile(params?: {
  limit?: number;
  claimMs?: number;
  leaseMs?: number;
}): Promise<ReconcileCandidate[]> {
  const limit = params?.limit ?? env.INGESTION_RECONCILE_BATCH_SIZE;
  const claimMs = params?.claimMs ?? env.INGESTION_RECONCILE_CLAIM_MS;
  const leaseMs = params?.leaseMs ?? env.INGESTION_PROCESSING_LEASE_MS;
  const leaseExpiredAt = new Date(Date.now() - leaseMs);

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ReconcileCandidate[]>`
      SELECT v.id AS "versionId", v."documentId"
      FROM "DocumentVersion" v
      INNER JOIN "Document" d ON d.id = v."documentId"
      WHERE v."storageStatus" = 'STORED'
        AND d."deletedAt" IS NULL
        AND (v."ingestionAvailableAt" IS NULL OR v."ingestionAvailableAt" <= NOW())
        AND (
          v."ingestionStatus" = 'NOT_STARTED'
          OR (
            v."ingestionStatus" = 'PROCESSING'
            AND v."ingestionStartedAt" IS NOT NULL
            AND v."ingestionStartedAt" < ${leaseExpiredAt}
          )
        )
      ORDER BY v."createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE OF v SKIP LOCKED
    `;

    if (rows.length === 0) {
      return [];
    }

    const nextAvailable = new Date(Date.now() + claimMs);
    const ids = rows.map((row) => row.versionId);

    // Reservation only — never clear ingestionAttemptId or reset status here.
    await tx.documentVersion.updateMany({
      where: {
        id: { in: ids },
        storageStatus: 'STORED',
        OR: [{ ingestionStatus: 'NOT_STARTED' }, { ingestionStatus: 'PROCESSING' }],
      },
      data: {
        ingestionAvailableAt: nextAvailable,
      },
    });

    return rows;
  });
}

/**
 * Push a version's reconcile eligibility further out after an enqueue failure.
 */
export async function deferIngestionReconcile(params: {
  versionId: string;
  deferMs: number;
}): Promise<void> {
  await prisma.documentVersion.updateMany({
    where: {
      id: params.versionId,
      ingestionStatus: 'NOT_STARTED',
      storageStatus: 'STORED',
    },
    data: {
      ingestionAvailableAt: new Date(Date.now() + params.deferMs),
    },
  });
}

export async function getVersionIngestionStatusForUser(params: {
  userId: string;
  documentId: string;
  versionId?: string;
}): Promise<{
  documentId: string;
  versionId: string;
  versionNumber: number;
  storageStatus: string;
  ingestionStatus: IngestionStatus;
  failureReason: string | null;
  isActive: boolean;
} | null> {
  const document = await prisma.document.findFirst({
    where: {
      id: params.documentId,
      userId: params.userId,
      deletedAt: null,
    },
    select: { id: true, activeVersionId: true },
  });
  if (!document) {
    return null;
  }

  const version = params.versionId
    ? await prisma.documentVersion.findFirst({
        where: { id: params.versionId, documentId: document.id },
      })
    : await prisma.documentVersion.findFirst({
        where: { documentId: document.id },
        orderBy: { versionNumber: 'desc' },
      });

  if (!version) {
    return null;
  }

  return {
    documentId: document.id,
    versionId: version.id,
    versionNumber: version.versionNumber,
    storageStatus: version.storageStatus,
    ingestionStatus: version.ingestionStatus,
    failureReason: sanitizeFailureReason(version.failureReason),
    isActive: document.activeVersionId === version.id,
  };
}

export function sanitizeFailureReason(reason: string | null): string | null {
  if (!reason) return null;
  const allowed = new Set([
    'NO_EXTRACTABLE_TEXT',
    'PDF_PARSE_FAILED',
    'EMBEDDING_UNAVAILABLE',
    'EMBEDDING_TRANSIENT',
    'EMBEDDING_FAILED',
    'EMBEDDING_INVALID_RESPONSE',
    'EMBEDDING_DIMENSION_MISMATCH',
    'STORAGE_OBJECT_NOT_FOUND',
    'STORAGE_DOWNLOAD_FAILED',
    'STORAGE_UNAVAILABLE',
    'DOCUMENT_DELETED',
    'INGESTION_QUEUE_UNAVAILABLE',
    'INGESTION_PERSISTENCE_INCOMPLETE',
    'NO_CHUNKS_PRODUCED',
    'INGESTION_FAILED',
  ]);
  if (allowed.has(reason)) {
    return reason;
  }
  return 'INGESTION_FAILED';
}
