import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pdfExtract from '../ingestion/pdf-extract.js';
import { setEmbeddingClientForTests } from '../ingestion/embeddings.js';
import { hashPassword } from '../lib/password.js';
import { prisma } from '../lib/prisma.js';
import * as chunkRepository from '../repositories/chunk.repository.js';
import { createUser } from '../repositories/user.repository.js';
import { setObjectStorageForTests, type ObjectStorageClient } from '../storage/r2-client.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import { AppError } from '../utils/errors.js';
import * as documentService from './document.service.js';
import { processDocumentVersionIngestion } from './ingestion.service.js';
import { retrieveRelevantChunksByEmbedding } from './retrieval.service.js';

function unitVector(seed: number, dims = 1536): number[] {
  const v = Array.from({ length: dims }, (_, i) => ((seed + i) % 7) / 10);
  const norm = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0)) || 1;
  return v.map((n) => n / norm);
}

function createMockStorage(bytes: Buffer): ObjectStorageClient {
  return {
    async uploadStream({ key }) {
      return { key };
    },
    async getObjectBytes() {
      return bytes;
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

describe('ingestion service', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    setObjectStorageForTests(null);
    setEmbeddingClientForTests(null);
    vi.restoreAllMocks();
  }, 30_000);

  afterAll(async () => {
    setObjectStorageForTests(null);
    setEmbeddingClientForTests(null);
    await prisma.$disconnect();
  });

  it(
    'ingests successfully, activates version, and is idempotent on duplicate runs',
    async () => {
    const owner = await createUser({
      email: 'ingest-ok@example.com',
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

    setObjectStorageForTests(createMockStorage(Buffer.from('%PDF-1.4')));
    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'DocuLens retrieval chunk text about contracts.' }],
    });
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(i + 1));
      },
    });

    const first = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(first).toEqual({ status: 'ready', activated: true });

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: started.document.id } });
    expect(doc.activeVersionId).toBe(started.version.id);
    expect(await chunkRepository.countChunksForVersion(started.version.id)).toBe(1);

    const second = await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });
    expect(second.status).toBe('skipped_ready');
    expect(await chunkRepository.countChunksForVersion(started.version.id)).toBe(1);
  },
    20_000,
  );

  it('keeps previous active version when replacement ingestion fails', async () => {
    const owner = await createUser({
      email: 'ingest-fail-replace@example.com',
      passwordHash: await hashPassword('password123'),
      name: 'Owner',
    });

    const v1 = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'v1.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: v1.version.id,
      storageKey: v1.storageKey,
      checksum: 'a',
      fileSize: 5,
    });

    setObjectStorageForTests(createMockStorage(Buffer.from('%PDF-1.4')));
    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Version one body text for embeddings.' }],
    });
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(10 + i));
      },
    });
    await processDocumentVersionIngestion({
      documentId: v1.document.id,
      versionId: v1.version.id,
    });

    const v2 = await documentService.beginReplacementUpload({
      userId: owner.id,
      documentId: v1.document.id,
      originalFilename: 'v2.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: v2.version.id,
      storageKey: v2.storageKey,
      checksum: 'b',
      fileSize: 5,
    });

    vi.spyOn(pdfExtract, 'extractPdfPages').mockRejectedValue(
      new AppError('No usable text', { statusCode: 422, code: 'NO_EXTRACTABLE_TEXT' }),
    );

    const failed = await processDocumentVersionIngestion({
      documentId: v1.document.id,
      versionId: v2.version.id,
    });
    expect(failed.status).toBe('failed');

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: v1.document.id } });
    expect(doc.activeVersionId).toBe(v1.version.id);
    const v2row = await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2.version.id } });
    expect(v2row.ingestionStatus).toBe('FAILED');
    expect(await chunkRepository.countChunksForVersion(v2.version.id)).toBe(0);
  });

  it('does not let an older version overwrite a newer active version', async () => {
    const owner = await createUser({
      email: 'ingest-order@example.com',
      passwordHash: await hashPassword('password123'),
      name: 'Owner',
    });

    const v1 = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'v1.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: v1.version.id,
      storageKey: v1.storageKey,
      checksum: 'a',
      fileSize: 5,
    });
    const v2 = await documentService.beginReplacementUpload({
      userId: owner.id,
      documentId: v1.document.id,
      originalFilename: 'v2.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: v2.version.id,
      storageKey: v2.storageKey,
      checksum: 'b',
      fileSize: 5,
    });

    setObjectStorageForTests(createMockStorage(Buffer.from('%PDF-1.4')));
    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Shared extractable page text for both versions.' }],
    });
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(20 + i));
      },
    });

    await processDocumentVersionIngestion({
      documentId: v1.document.id,
      versionId: v2.version.id,
    });
    let doc = await prisma.document.findUniqueOrThrow({ where: { id: v1.document.id } });
    expect(doc.activeVersionId).toBe(v2.version.id);

    await processDocumentVersionIngestion({
      documentId: v1.document.id,
      versionId: v1.version.id,
    });
    doc = await prisma.document.findUniqueOrThrow({ where: { id: v1.document.id } });
    expect(doc.activeVersionId).toBe(v2.version.id);
    expect(await chunkRepository.countChunksForVersion(v1.version.id)).toBe(1);
  });

  it('does not activate after document soft-delete during ingestion', async () => {
    const owner = await createUser({
      email: 'ingest-deleted@example.com',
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

    setObjectStorageForTests(createMockStorage(Buffer.from('%PDF-1.4')));
    setEmbeddingClientForTests({
      async embedTexts(texts) {
        return texts.map((_, i) => unitVector(30 + i));
      },
    });

    vi.spyOn(pdfExtract, 'extractPdfPages').mockImplementation(async () => {
      await documentService.softDeleteDocument(started.document.id, owner.id);
      return {
        pageCount: 1,
        pages: [{ pageNumber: 1, text: 'Should not activate after delete.' }],
      };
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
  });

  it('retrieval enforces ownership, active READY version, and excludes others', async () => {
    const owner = await createUser({
      email: 'retrieve-a@example.com',
      passwordHash: await hashPassword('password123'),
      name: 'A',
    });
    const other = await createUser({
      email: 'retrieve-b@example.com',
      passwordHash: await hashPassword('password123'),
      name: 'B',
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

    const query = unitVector(99);
    setObjectStorageForTests(createMockStorage(Buffer.from('%PDF-1.4')));
    vi.spyOn(pdfExtract, 'extractPdfPages').mockResolvedValue({
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Alpha retrieval content about invoices.' }],
    });
    setEmbeddingClientForTests({
      async embedTexts() {
        return [query];
      },
    });
    await processDocumentVersionIngestion({
      documentId: started.document.id,
      versionId: started.version.id,
    });

    const hits = await retrieveRelevantChunksByEmbedding({
      userId: owner.id,
      documentId: started.document.id,
      queryEmbedding: query,
      maxDistance: 2,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.versionId).toBe(started.version.id);

    const cross = await retrieveRelevantChunksByEmbedding({
      userId: other.id,
      documentId: started.document.id,
      queryEmbedding: query,
      maxDistance: 2,
    });
    expect(cross).toEqual([]);

    await documentService.softDeleteDocument(started.document.id, owner.id);
    const deletedHits = await retrieveRelevantChunksByEmbedding({
      userId: owner.id,
      documentId: started.document.id,
      queryEmbedding: query,
      maxDistance: 2,
    });
    expect(deletedHits).toEqual([]);
  });
});
