import type { CleanupJobStatus, StorageCleanupJob } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

const DEFAULT_LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;

export type ClaimedCleanupJob = StorageCleanupJob;

/**
 * Claim due cleanup jobs with FOR UPDATE SKIP LOCKED.
 * Also recovers abandoned IN_PROGRESS leases that have expired.
 */
export async function claimDueCleanupJobs(params: {
  limit?: number;
  leaseMs?: number;
  workerId?: string;
}): Promise<ClaimedCleanupJob[]> {
  const limit = params.limit ?? 10;
  const leaseMs = params.leaseMs ?? DEFAULT_LEASE_MS;
  const now = new Date();
  const lockExpiresAt = new Date(now.getTime() + leaseMs);

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM "StorageCleanupJob"
      WHERE
        (
          status = 'PENDING'
          AND "availableAt" <= ${now}
        )
        OR (
          status = 'IN_PROGRESS'
          AND "lockExpiresAt" IS NOT NULL
          AND "lockExpiresAt" < ${now}
        )
      ORDER BY "availableAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT ${limit}
    `;

    if (rows.length === 0) {
      return [];
    }

    const ids = rows.map((row) => row.id);

    await tx.storageCleanupJob.updateMany({
      where: { id: { in: ids } },
      data: {
        status: 'IN_PROGRESS',
        lockedAt: now,
        lockExpiresAt,
        attempts: { increment: 1 },
      },
    });

    return tx.storageCleanupJob.findMany({
      where: { id: { in: ids } },
    });
  });
}

export async function markCleanupCompleted(jobId: string): Promise<void> {
  await prisma.storageCleanupJob.update({
    where: { id: jobId },
    data: {
      status: 'COMPLETED',
      lockedAt: null,
      lockExpiresAt: null,
      lastError: null,
    },
  });
}

export async function markCleanupRetry(params: {
  jobId: string;
  attempts: number;
  errorMessage: string;
}): Promise<CleanupJobStatus> {
  const safeMessage = params.errorMessage.slice(0, 500);

  if (params.attempts >= MAX_ATTEMPTS) {
    await prisma.storageCleanupJob.update({
      where: { id: params.jobId },
      data: {
        status: 'FAILED',
        lockedAt: null,
        lockExpiresAt: null,
        lastError: safeMessage,
      },
    });
    return 'FAILED';
  }

  const delayMs = Math.min(60 * 60 * 1000, 1000 * 2 ** Math.max(0, params.attempts - 1));
  const availableAt = new Date(Date.now() + delayMs);

  await prisma.storageCleanupJob.update({
    where: { id: params.jobId },
    data: {
      status: 'PENDING',
      availableAt,
      lockedAt: null,
      lockExpiresAt: null,
      lastError: safeMessage,
    },
  });

  return 'PENDING';
}

export function getCleanupMaxAttempts(): number {
  return MAX_ATTEMPTS;
}
