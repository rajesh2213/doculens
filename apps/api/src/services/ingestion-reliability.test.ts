import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pdfExtract from '../ingestion/pdf-extract.js';
import { setEmbeddingClientForTests } from '../ingestion/embeddings.js';
import { hashPassword } from '../lib/password.js';
import { prisma } from '../lib/prisma.js';
import * as chunkRepository from '../repositories/chunk.repository.js';
import * as ingestionRepository from '../repositories/ingestion.repository.js';
import { createUser } from '../repositories/user.repository.js';
import * as ingestionQueue from '../queues/ingestion.queue.js';
import { setObjectStorageForTests, type ObjectStorageClient } from '../storage/r2-client.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import { AppError } from '../utils/errors.js';
import * as documentService from './document.service.js';
import { reconcilePendingIngestionEnqueues } from './ingestion-reconcile.service.js';
import { processDocumentVersionIngestion } from './ingestion.service.js';

function unitVector(seed: number, dims = 1536): number[] {
  const v = Array.from({ length: dims }, (_, i) => ((seed + i) % 7) / 10);
  const norm = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0)) || 1;
  return v.map((n) => n / norm);
}

function createMockStorage(): ObjectStorageClient {
  return {
    async uploadStream({ key }) {
      return { key };
    },
    async getObjectBytes() {
      return Buffer.from('%PDF-1.4');
    },
    async deleteObject() {
      return;
    },
    async headObject() {
      return null;
    },
    async getSignedDownloadUrl({ key }) {
      return { url: `https://example.test/${key}`, expiresAt: new Date() };
    },
  };
}

async function createStoredVersion(email: string) {
  const owner = await createUser({
    email,
    passwordHash: await hashPassword('password123'),
    name: 'Owner',
  });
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
  return { owner, started };
}

describe('ingestion reliability (retry, fencing, reconcile)', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    setObjectStorageForTests(createMockStorage());
    setEmbeddingClientForTests(null);
    vi.restoreAllMocks();
  }, 30_000);

  afterAll(async () => {
    setObjectStorageForTests(null);
    setEmbeddingClientForTests(null);
    await prisma.$disconnect();
  });

  it('releases claim on transient embedding failure so the next attempt can complete', async () => {
    const { started } = await createStoredVersion('retry-transient@example.com');
    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Retryable embedding content for DocuLens.' }],
    });

    let calls = 0;
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        calls += 1;
        if (calls === 1) {
          throw new AppError('rate limited', {
            statusCode: 503,
            code: 'EMBEDDING_TRANSIENT',
          });
        }
        return texts.map((_, i) => unitVector(40 + i));
      },
    });

    await expect(
      processDocumentVersionIngestion({
        documentId: started.document.id,
        versionId: started.version.id,
      }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_TRANSIENT' });

    const afterRelease = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(afterRelease.ingestionStatus).toBe('NOT_STARTED');
    expect(afterRelease.ingestionAttemptId).toBeNull();

    const second = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(second).toEqual({ status: 'ready', activated: true });
    expect(calls).toBe(2);
  }, 30_000);

  it('stale worker cannot mark FAILED after a newer claim owns the version', async () => {
    const { started } = await createStoredVersion('stale-fail@example.com');

    const claimA = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimA.claimed).toBe(true);
    if (!claimA.claimed) return;

    // Simulate lease expiry then worker B reclaim.
    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionStartedAt: new Date(Date.now() - 20 * 60 * 1000) },
    });

    const claimB = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimB.claimed).toBe(true);
    if (!claimB.claimed) return;
    expect(claimB.attemptId).not.toBe(claimA.attemptId);

    const staleFail = await ingestionRepository.markIngestionFailed({
      versionId: started.version.id,
      attemptId: claimA.attemptId,
      failureReason: 'EMBEDDING_FAILED',
    });
    expect(staleFail.updated).toBe(false);

    const current = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(current.ingestionStatus).toBe('PROCESSING');
    expect(current.ingestionAttemptId).toBe(claimB.attemptId);
  });

  it('stale terminal failure cannot delete chunks after a newer attempt is READY', async () => {
    const { owner, started } = await createStoredVersion('stale-terminal-chunks@example.com');

    vi.spyOn(pdfExtract, 'extractPdfPages').mockImplementation(async () => {
      // Mid-flight: A's lease expires, B reclaims and publishes successfully.
      await prisma.documentVersion.update({
        where: { id: started.version.id },
        data: { ingestionStartedAt: new Date(Date.now() - 20 * 60 * 1000) },
      });

      const claimB = await ingestionRepository.claimVersionForIngestion({
        documentId: started.document.id,
        versionId: started.version.id,
      });
      expect(claimB.claimed).toBe(true);
      if (!claimB.claimed) {
        throw new Error('expected B to claim');
      }

      const published = await ingestionRepository.publishIngestionSuccess({
        userId: owner.id,
        documentId: started.document.id,
        versionId: started.version.id,
        versionNumber: started.version.versionNumber,
        attemptId: claimB.attemptId,
        chunks: [
          {
            chunkIndex: 0,
            pageNumber: 1,
            content: 'owner-B-chunk-content',
            tokenCount: 3,
            embedding: unitVector(99),
          },
        ],
      });
      expect(published).toEqual({ activated: true, ready: true, rejected: false });

      throw new AppError('PDF parse failed', {
        statusCode: 422,
        code: 'PDF_PARSE_FAILED',
      });
    });

    const result = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(result.status).toBe('skipped_stale');

    const current = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(current.ingestionStatus).toBe('READY');
    expect(current.ingestionAttemptId).toBeNull();
    expect(await chunkRepository.countChunksForVersion(started.version.id)).toBe(1);

    const chunks = await prisma.documentChunk.findMany({
      where: { versionId: started.version.id },
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.content).toBe('owner-B-chunk-content');
  }, 30_000);

  it('stale worker cannot publish chunks after a newer claim', async () => {
    const { owner, started } = await createStoredVersion('stale-publish@example.com');

    const claimA = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimA.claimed).toBe(true);
    if (!claimA.claimed) return;

    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionStartedAt: new Date(Date.now() - 20 * 60 * 1000) },
    });

    const claimB = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimB.claimed).toBe(true);
    if (!claimB.claimed) return;

    const published = await ingestionRepository.publishIngestionSuccess({
      userId: owner.id,
      documentId: started.document.id,
      versionId: started.version.id,
      versionNumber: started.version.versionNumber,
      attemptId: claimA.attemptId,
      chunks: [
        {
          chunkIndex: 0,
          pageNumber: 1,
          content: 'stale chunk',
          tokenCount: 2,
          embedding: unitVector(1),
        },
      ],
    });
    expect(published).toEqual({ activated: false, ready: false, rejected: true });
    expect(await chunkRepository.countChunksForVersion(started.version.id)).toBe(0);

    const current = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(current.ingestionStatus).toBe('PROCESSING');
    expect(current.ingestionAttemptId).toBe(claimB.attemptId);
  });

  it('reconciliation enqueues STORED+NOT_STARTED versions and duplicate ticks are harmless', async () => {
    const { started } = await createStoredVersion('reconcile-ok@example.com');
    // Ensure eligible immediately.
    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionAvailableAt: new Date(0) },
    });

    const enqueued: string[] = [];
    vi.spyOn(ingestionQueue, 'enqueueDocumentIngestion').mockImplementation(async (payload) => {
      enqueued.push(payload.versionId);
      return { jobId: `ingest-${payload.versionId}`, created: true };
    });

    const first = await reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 });
    expect(first.claimed).toBe(1);
    expect(first.enqueued).toBe(1);
    expect(enqueued).toEqual([started.version.id]);

    const second = await reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 });
    expect(second.claimed).toBe(0);
    expect(second.enqueued).toBe(0);
    expect(enqueued).toHaveLength(1);
  });

  it('concurrent reconciliation claims do not double-enqueue the same version', async () => {
    const { started } = await createStoredVersion('reconcile-race@example.com');
    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionAvailableAt: new Date(0) },
    });

    const enqueued: string[] = [];
    vi.spyOn(ingestionQueue, 'enqueueDocumentIngestion').mockImplementation(async (payload) => {
      enqueued.push(payload.versionId);
      return { jobId: `ingest-${payload.versionId}`, created: true };
    });

    const [a, b] = await Promise.all([
      reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 }),
      reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 }),
    ]);

    expect(a.claimed + b.claimed).toBe(1);
    expect(a.enqueued + b.enqueued).toBe(1);
    expect(enqueued).toEqual([started.version.id]);
  });

  it('deleted documents cannot be published or activated by a running attempt', async () => {
    const { owner, started } = await createStoredVersion('delete-during@example.com');
    vi.spyOn(pdfExtract, 'extractPdfPages').mockImplementation(async () => {
      await documentService.softDeleteDocument(started.document.id, owner.id);
      return {
        pageCount: 1,
        pages: [{ pageNumber: 1, text: 'Should not activate after delete.' }],
      };
    });
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(50 + i));
      },
    });

    const result = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(result.status).toBe('failed');

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: started.document.id } });
    expect(doc.activeVersionId).toBeNull();
    expect(doc.deletedAt).not.toBeNull();
    expect(await chunkRepository.countChunksForVersion(started.version.id)).toBe(0);
  }, 30_000);

  it('reconciliation recovers expired PROCESSING leases without clearing a live token early', async () => {
    const { started } = await createStoredVersion('processing-lease-recover@example.com');

    const claimA = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimA.claimed).toBe(true);
    if (!claimA.claimed) return;
    const tokenA = claimA.attemptId;

    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: {
        ingestionStartedAt: new Date(Date.now() - 20 * 60 * 1000),
        ingestionAvailableAt: new Date(0),
      },
    });

    const enqueued: string[] = [];
    vi.spyOn(ingestionQueue, 'enqueueDocumentIngestion').mockImplementation(async (payload) => {
      enqueued.push(payload.versionId);
      return { jobId: `ingest-${payload.versionId}`, created: true };
    });

    const tick = await reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 });
    expect(tick.claimed).toBe(1);
    expect(tick.enqueued).toBe(1);
    expect(enqueued).toEqual([started.version.id]);

    // Reservation must not clear the prior attempt token — reclaim does that.
    const reserved = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(reserved.ingestionStatus).toBe('PROCESSING');
    expect(reserved.ingestionAttemptId).toBe(tokenA);

    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Recovered after expired processing lease.' }],
    });
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(70 + i));
      },
    });

    const result = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(result).toEqual({ status: 'ready', activated: true });

    const ready = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(ready.ingestionStatus).toBe('READY');
    expect(ready.ingestionAttemptId).toBeNull();
    expect(ready.ingestionAttemptId).not.toBe(tokenA);
  }, 30_000);

  it('reconciliation does not schedule an unexpired PROCESSING attempt', async () => {
    const { started } = await createStoredVersion('processing-live@example.com');

    const claimA = await ingestionRepository.claimVersionForIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(claimA.claimed).toBe(true);

    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionAvailableAt: new Date(0) },
    });

    const enqueued: string[] = [];
    vi.spyOn(ingestionQueue, 'enqueueDocumentIngestion').mockImplementation(async (payload) => {
      enqueued.push(payload.versionId);
      return { jobId: `ingest-${payload.versionId}`, created: true };
    });

    const tick = await reconcilePendingIngestionEnqueues({ limit: 10, claimMs: 60_000 });
    expect(tick.claimed).toBe(0);
    expect(tick.enqueued).toBe(0);
    expect(enqueued).toEqual([]);
  });

  it('reconcile reservation crash before enqueue does not permanently strand a version', async () => {
    const { started } = await createStoredVersion('reconcile-crash@example.com');
    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionAvailableAt: new Date(0) },
    });

    const first = await ingestionRepository.claimVersionsForIngestionReconcile({
      limit: 10,
      claimMs: 60_000,
    });
    expect(first).toHaveLength(1);
    expect(first[0]?.versionId).toBe(started.version.id);

    // Simulate process crash: reservation committed, enqueue never ran.
    const reserved = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: started.version.id },
    });
    expect(reserved.ingestionAvailableAt!.getTime()).toBeGreaterThan(Date.now());

    // After the reservation window elapses (forced), the version is eligible again.
    await prisma.documentVersion.update({
      where: { id: started.version.id },
      data: { ingestionAvailableAt: new Date(0) },
    });

    const second = await ingestionRepository.claimVersionsForIngestionReconcile({
      limit: 10,
      claimMs: 60_000,
    });
    expect(second).toHaveLength(1);
    expect(second[0]?.versionId).toBe(started.version.id);
  });
});
