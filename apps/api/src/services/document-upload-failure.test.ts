import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../lib/password.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import * as documentRepository from '../repositories/document.repository.js';
import { createUser } from '../repositories/user.repository.js';
import { setObjectStorageForTests, type ObjectStorageClient } from '../storage/r2-client.js';
import * as streamUpload from '../storage/stream-upload.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import { AppError } from '../utils/errors.js';
import * as documentService from './document.service.js';
import {
  recoverAfterStorageFinalizeFailure,
  uploadNewDocument,
  uploadReplacementVersion,
} from './document-upload.service.js';

async function createOwner(email: string) {
  return createUser({
    email,
    passwordHash: await hashPassword('password123'),
    name: 'Owner',
  });
}

function mockReq(): IncomingMessage {
  return Readable.from([]) as IncomingMessage;
}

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

describe('F1/F2 upload failure reliability', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    setObjectStorageForTests(null);
    vi.restoreAllMocks();
  }, 30_000);

  afterAll(async () => {
    setObjectStorageForTests(null);
    await prisma.$disconnect();
  });

  it('markVersionFailed cannot update a STORED version and does not enqueue cleanup', async () => {
    const owner = await createOwner('f1-stored-guard@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      checksum: 'abc',
      fileSize: 10,
    });

    const result = await documentRepository.markVersionFailed({
      versionId: started.version.id,
      userId: owner.id,
      failureReason: 'should-not-apply',
      storageKey: started.storageKey,
      enqueueCleanup: true,
    });

    expect(result).toEqual({ transitioned: false });
    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('STORED');
    expect(await prisma.storageCleanupJob.count({ where: { versionId: started.version.id } })).toBe(
      0,
    );
  });

  it('zero-row conditional markVersionFailed does not enqueue UPLOAD_FAILED cleanup', async () => {
    const owner = await createOwner('f1-zero-row@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentRepository.markVersionStored({
      versionId: started.version.id,
      userId: owner.id,
      storageKey: started.storageKey,
      checksum: 'abc',
      fileSize: 4,
    });

    const result = await documentRepository.markVersionFailed({
      versionId: started.version.id,
      userId: owner.id,
      failureReason: 'late-fail',
      storageKey: started.storageKey,
      enqueueCleanup: true,
    });

    expect(result.transitioned).toBe(false);
    expect(
      await prisma.storageCleanupJob.count({
        where: { versionId: started.version.id, reason: 'UPLOAD_FAILED' },
      }),
    ).toBe(0);
  });

  it('PENDING→FAILED race: concurrent STORED wins; no cleanup job and no direct delete', async () => {
    const owner = await createOwner('f1-pending-stored-race@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });

    const statusBefore = await documentRepository.findVersionStorageStatusForUser(
      started.version.id,
      owner.id,
    );
    expect(statusBefore).toBe('PENDING');

    const realMarkFailed = documentRepository.markVersionFailed.bind(documentRepository);
    vi.spyOn(documentRepository, 'markVersionFailed').mockImplementation(async (params) => {
      // Concurrent finalization wins after recovery observed PENDING but before the
      // conditional fail update runs — exercised against the real DB updateMany.
      await documentRepository.markVersionStored({
        versionId: started.version.id,
        userId: owner.id,
        storageKey: started.storageKey,
        checksum: 'race-winner',
        fileSize: 11,
      });
      return realMarkFailed(params);
    });

    await recoverAfterStorageFinalizeFailure({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      cause: new Error('client saw finalize failure'),
    });

    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('STORED');
    expect(
      await prisma.storageCleanupJob.count({
        where: { versionId: started.version.id, reason: 'UPLOAD_FAILED' },
      }),
    ).toBe(0);
    expect(storage.deleted).toEqual([]);
  });

  it('failUpload after successful store leaves version STORED with no cleanup job', async () => {
    const owner = await createOwner('f1-fail-after-store@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      checksum: 'abc',
      fileSize: 10,
    });

    await documentService.failUpload({
      userId: owner.id,
      versionId: started.version.id,
      failureReason: 'POST_STORAGE_ERROR',
      storageKey: started.storageKey,
      objectMayExist: true,
    });

    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('STORED');
    expect(await prisma.storageCleanupJob.count({ where: { versionId: started.version.id } })).toBe(
      0,
    );
  });

  it('post-storage failure after successful upload does not demote STORED or enqueue UPLOAD_FAILED cleanup', async () => {
    const owner = await createOwner('f1-post-storage@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    vi.spyOn(streamUpload, 'streamMultipartPdfToStorage').mockImplementation(async (params) => ({
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 12,
      checksum: 'deadbeef',
      storageKey: params.storageKey,
    }));

    const realGet = documentService.getDocumentForUser.bind(documentService);
    let reads = 0;
    vi.spyOn(documentService, 'getDocumentForUser').mockImplementation(async (documentId, userId) => {
      reads += 1;
      if (reads === 1) {
        await documentRepository.softDeleteDocumentForUser(documentId, userId);
      }
      return realGet(documentId, userId);
    });

    await expect(
      uploadNewDocument({
        userId: owner.id,
        req: mockReq(),
        name: 'Named',
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });

    const versions = await prisma.documentVersion.findMany({
      where: { document: { userId: owner.id } },
    });
    expect(versions).toHaveLength(1);
    expect(versions[0]?.storageStatus).toBe('STORED');
    expect(
      await prisma.storageCleanupJob.count({
        where: { versionId: versions[0]!.id, reason: 'UPLOAD_FAILED' },
      }),
    ).toBe(0);
    expect(storage.deleted).toEqual([]);
  });

  it('failed replacement does not affect the previous stored version', async () => {
    const owner = await createOwner('f1-replace-fail@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    vi.spyOn(streamUpload, 'streamMultipartPdfToStorage').mockImplementation(async (params) => ({
      originalFilename: 'v1.pdf',
      mimeType: 'application/pdf',
      fileSize: 5,
      checksum: 'aaa',
      storageKey: params.storageKey,
    }));

    const created = await uploadNewDocument({
      userId: owner.id,
      req: mockReq(),
      name: 'Doc',
    });
    const firstVersionId = created.document.currentStoredVersionId;
    expect(firstVersionId).toBeTruthy();

    vi.spyOn(streamUpload, 'streamMultipartPdfToStorage').mockRejectedValue(
      new AppError('bad pdf', { statusCode: 415, code: 'INVALID_PDF' }),
    );

    await expect(
      uploadReplacementVersion({
        userId: owner.id,
        documentId: created.document.id,
        req: mockReq(),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PDF' });

    const first = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: firstVersionId! },
    });
    expect(first.storageStatus).toBe('STORED');
    const latestStored = await documentRepository.findLatestStoredVersionForUser(
      created.document.id,
      owner.id,
    );
    expect(latestStored?.id).toBe(firstVersionId);
  });

  it('soft-delete during finalize does not demote an already stored version via fail path', async () => {
    const owner = await createOwner('f1-soft-delete-race@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    vi.spyOn(streamUpload, 'streamMultipartPdfToStorage').mockImplementation(async (params) => ({
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 8,
      checksum: 'abc',
      storageKey: params.storageKey,
    }));

    // completeUpload marks STORED then fails detail read if deleted — simulate by
    // soft-deleting inside markVersionStored after success via spy on findDocumentDetailForUser.
    const realComplete = documentService.completeUpload.bind(documentService);
    vi.spyOn(documentService, 'completeUpload').mockImplementation(async (params) => {
      const result = await realComplete(params);
      await documentRepository.softDeleteDocumentForUser(result.document.id, params.userId);
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    });

    await expect(
      uploadNewDocument({
        userId: owner.id,
        req: mockReq(),
        name: 'Doc',
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });

    const versions = await prisma.documentVersion.findMany({
      where: { document: { userId: owner.id } },
    });
    expect(versions[0]?.storageStatus).toBe('STORED');
    expect(
      await prisma.storageCleanupJob.count({
        where: { versionId: versions[0]!.id, reason: 'UPLOAD_FAILED' },
      }),
    ).toBe(0);
    expect(storage.deleted).toEqual([]);
  });

  it('F2: R2 success + finalize failure when version is not STORED attempts direct cleanup', async () => {
    const owner = await createOwner('f2-not-stored@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });

    await recoverAfterStorageFinalizeFailure({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      cause: new Error('db finalize failed'),
    });

    expect(storage.deleted).toContain(started.storageKey);
    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('FAILED');
  });

  it('F2: R2 success + finalize failure when version is already STORED does not delete object', async () => {
    const owner = await createOwner('f2-already-stored@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      checksum: 'abc',
      fileSize: 9,
    });

    await recoverAfterStorageFinalizeFailure({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      cause: new Error('client observed finalize error'),
    });

    expect(storage.deleted).toEqual([]);
    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('STORED');
  });

  it('F2: when version state cannot be determined, does not delete and logs residual risk', async () => {
    const owner = await createOwner('f2-unknown@example.com');
    const storage = createMockStorage();
    setObjectStorageForTests(storage);

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });

    vi.spyOn(documentRepository, 'findVersionStorageStatusForUser').mockRejectedValue(
      new Error('postgres unavailable'),
    );
    const warnSpy = vi.spyOn(logger, 'warn');

    await recoverAfterStorageFinalizeFailure({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      cause: new Error('original finalize error'),
    });

    expect(storage.deleted).toEqual([]);
    expect(
      warnSpy.mock.calls.some((call) => {
        const payload = `${JSON.stringify(call[0])} ${String(call[1] ?? '')}`;
        return payload.includes('STATE_UNKNOWN') || payload.includes('residual');
      }),
    ).toBe(true);

    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('PENDING');
  });

  it('F2: direct cleanup failure is logged without dropping the recovery path', async () => {
    const owner = await createOwner('f2-cleanup-fail@example.com');
    const storage = createMockStorage({
      deleteImpl: async () => {
        throw new Error('R2 delete failed');
      },
    });
    setObjectStorageForTests(storage);

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });

    const warnSpy = vi.spyOn(logger, 'warn');

    await recoverAfterStorageFinalizeFailure({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      storage,
      cause: new Error('db finalize failed'),
    });

    expect(
      warnSpy.mock.calls.some((call) => JSON.stringify(call[0]).includes('DIRECT_DELETE')),
    ).toBe(true);

    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(version.storageStatus).toBe('FAILED');
  });
});
