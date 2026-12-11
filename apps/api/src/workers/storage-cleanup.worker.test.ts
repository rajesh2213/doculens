import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/prisma.js';
import {
  claimDueCleanupJobs,
  markCleanupCompleted,
  markCleanupRetry,
} from '../repositories/storage-cleanup.repository.js';
import { softDeleteDocumentForUser } from '../repositories/document.repository.js';
import { setObjectStorageForTests, type ObjectStorageClient } from '../storage/r2-client.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import { createTestDocument, createTestDocumentVersion } from '../test/fixtures.js';
import { createUser } from '../repositories/user.repository.js';
import { hashPassword } from '../lib/password.js';
import { startStorageCleanupWorker } from './storage-cleanup.worker.js';

function createMockStorage(options?: {
  deleteImpl?: (key: string) => Promise<void>;
}): ObjectStorageClient & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    async uploadStream({ key }) {
      return { key };
    },
    async getObjectBytes() {
      return Buffer.from('%PDF-1.4 mock');
    },
    async deleteObject(key) {
      if (options?.deleteImpl) {
        await options.deleteImpl(key);
      }
      deleted.push(key);
    },
    async headObject() {
      return null;
    },
    async getSignedDownloadUrl({ key }) {
      return { url: `https://example.test/${key}`, expiresAt: new Date() };
    },
  };
}

describe('Storage cleanup worker', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    setObjectStorageForTests(null);
  });

  afterAll(async () => {
    setObjectStorageForTests(null);
    await prisma.$disconnect();
  });

  it('claims due jobs with SKIP LOCKED semantics and completes after R2 delete', async () => {
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    const owner = await createUser({
      email: 'cleanup-ok@example.com',
      passwordHash: await hashPassword('password123'),
    });
    const document = await createTestDocument({ userId: owner.id, name: 'Doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
    });

    await softDeleteDocumentForUser(document.id, owner.id);

    const worker = startStorageCleanupWorker({
      enableBullmq: false,
      pollIntervalMs: 60_000,
    });

    const completed = await worker.runOnce();
    expect(completed).toBe(1);
    expect(storage.deleted).toEqual(['users/u/documents/d/versions/v.pdf']);

    const job = await prisma.storageCleanupJob.findFirst({
      where: { versionId: version.id },
    });
    expect(job?.status).toBe('COMPLETED');

    await worker.stop();
  });

  it('retries with backoff and recovers abandoned IN_PROGRESS leases', async () => {
    const storage = createMockStorage({
      deleteImpl: async () => {
        throw new Error('transient R2 error');
      },
    });
    setObjectStorageForTests(storage);

    const job = await prisma.storageCleanupJob.create({
      data: {
        storageKey: 'users/u/documents/d/versions/retry.pdf',
        reason: 'UPLOAD_FAILED',
        status: 'PENDING',
        availableAt: new Date(Date.now() - 1000),
      },
    });

    const worker = startStorageCleanupWorker({
      enableBullmq: false,
      pollIntervalMs: 60_000,
    });

    await worker.runOnce();
    const afterFail = await prisma.storageCleanupJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(afterFail.status).toBe('PENDING');
    expect(afterFail.attempts).toBe(1);
    expect(afterFail.availableAt.getTime()).toBeGreaterThan(Date.now());

    // Simulate abandoned lease.
    await prisma.storageCleanupJob.update({
      where: { id: job.id },
      data: {
        status: 'IN_PROGRESS',
        availableAt: new Date(Date.now() - 1000),
        lockedAt: new Date(Date.now() - 120_000),
        lockExpiresAt: new Date(Date.now() - 60_000),
      },
    });

    const claimed = await claimDueCleanupJobs({ limit: 5 });
    expect(claimed.map((row) => row.id)).toContain(job.id);

    await worker.stop();
  });

  it('treats duplicate deletes as success (idempotent R2 delete)', async () => {
    let calls = 0;
    const storage = createMockStorage({
      deleteImpl: async () => {
        calls += 1;
        // Second call still succeeds (idempotent).
      },
    });
    setObjectStorageForTests(storage);

    await prisma.storageCleanupJob.create({
      data: {
        storageKey: 'users/u/documents/d/versions/dup.pdf',
        reason: 'DOCUMENT_DELETED',
        status: 'PENDING',
        availableAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.storageCleanupJob.create({
      data: {
        storageKey: 'users/u/documents/d/versions/dup.pdf',
        reason: 'DOCUMENT_DELETED',
        status: 'PENDING',
        availableAt: new Date(Date.now() - 1000),
      },
    });

    const worker = startStorageCleanupWorker({
      enableBullmq: false,
      pollIntervalMs: 60_000,
    });

    const completed = await worker.runOnce();
    expect(completed).toBe(2);
    expect(calls).toBe(2);
    expect(
      await prisma.storageCleanupJob.count({ where: { status: 'COMPLETED' } }),
    ).toBe(2);

    await worker.stop();
  });

  it('continues with Postgres polling when Redis/BullMQ is disabled', async () => {
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    await prisma.storageCleanupJob.create({
      data: {
        storageKey: 'users/u/documents/d/versions/noredis.pdf',
        reason: 'ORPHAN_RECLAIM',
        status: 'PENDING',
        availableAt: new Date(Date.now() - 1000),
      },
    });

    const worker = startStorageCleanupWorker({
      enableBullmq: false,
      pollIntervalMs: 60_000,
    });

    expect(await worker.runOnce()).toBe(1);
    await worker.stop();
  });

  it('marks jobs FAILED after max attempts', async () => {
    await markCleanupRetry({
      jobId: (
        await prisma.storageCleanupJob.create({
          data: {
            storageKey: 'users/u/documents/d/versions/max.pdf',
            reason: 'UPLOAD_ABORTED',
            status: 'IN_PROGRESS',
            attempts: 8,
          },
        })
      ).id,
      attempts: 8,
      errorMessage: 'still failing',
    });

    const failed = await prisma.storageCleanupJob.findFirst({
      where: { storageKey: 'users/u/documents/d/versions/max.pdf' },
    });
    expect(failed?.status).toBe('FAILED');
  });

  it('can complete a claimed job via repository helpers', async () => {
    const created = await prisma.storageCleanupJob.create({
      data: {
        storageKey: 'users/u/documents/d/versions/manual.pdf',
        reason: 'UPLOAD_FAILED',
        status: 'PENDING',
        availableAt: new Date(Date.now() - 1000),
      },
    });

    const claimed = await claimDueCleanupJobs({ limit: 1 });
    expect(claimed[0]?.id).toBe(created.id);
    await markCleanupCompleted(created.id);

    const done = await prisma.storageCleanupJob.findUniqueOrThrow({ where: { id: created.id } });
    expect(done.status).toBe('COMPLETED');
  });
});
