import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/prisma.js';
import * as documentRepository from '../repositories/document.repository.js';
import { assertTestDatabase, resetTestDatabase } from '../test/db.js';
import { createTestDocument, createTestDocumentVersion } from '../test/fixtures.js';
import * as documentService from './document.service.js';
import { createUser } from '../repositories/user.repository.js';
import { hashPassword } from '../lib/password.js';

async function createOwner(email: string) {
  return createUser({
    email,
    passwordHash: await hashPassword('password123'),
    name: 'Owner',
  });
}

describe('Document lifecycle services', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('creates a document with a PENDING first version and never sets activeVersionId', async () => {
    const owner = await createOwner('lifecycle-create@example.com');

    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Specs',
      originalFilename: 'specs.pdf',
    });

    expect(started.document.activeVersionId).toBeNull();
    expect(started.version).toMatchObject({
      versionNumber: 1,
      storageStatus: 'PENDING',
      ingestionStatus: 'NOT_STARTED',
      fileSize: 0,
    });
    expect(started.storageKey).toBe(
      `users/${owner.id}/documents/${started.document.id}/versions/${started.version.id}.pdf`,
    );
  });

  it('marks upload stored without activating RAG pointer', async () => {
    const owner = await createOwner('lifecycle-stored@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Specs',
      originalFilename: 'specs.pdf',
    });

    const completed = await documentService.completeUpload({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      checksum: 'abc123',
      fileSize: 42,
    });

    expect(completed.version.storageStatus).toBe('STORED');
    expect(completed.version.ingestionStatus).toBe('NOT_STARTED');
    expect(completed.document.activeVersionId).toBeNull();
    expect(completed.document.currentStoredVersionId).toBe(started.version.id);
  });

  it('allocates monotonic version numbers for replacements under lock', async () => {
    const owner = await createOwner('lifecycle-replace@example.com');
    const first = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: first.version.id,
      storageKey: first.storageKey,
      checksum: 'aaa',
      fileSize: 10,
    });

    const second = await documentService.beginReplacementUpload({
      userId: owner.id,
      documentId: first.document.id,
      originalFilename: 'b.pdf',
    });

    expect(second.version.versionNumber).toBe(2);
    expect(second.document.activeVersionId).toBeNull();
  });

  it('keeps previous stored versions when a replacement fails', async () => {
    const owner = await createOwner('lifecycle-fail-replace@example.com');
    const first = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: first.version.id,
      storageKey: first.storageKey,
      checksum: 'aaa',
      fileSize: 10,
    });

    const second = await documentService.beginReplacementUpload({
      userId: owner.id,
      documentId: first.document.id,
      originalFilename: 'b.pdf',
    });

    await documentService.failUpload({
      userId: owner.id,
      versionId: second.version.id,
      failureReason: 'R2 unavailable',
      storageKey: second.storageKey,
      objectMayExist: true,
    });

    const detail = await documentService.getDocumentForUser(first.document.id, owner.id);
    expect(detail.document.currentStoredVersionId).toBe(first.version.id);
    expect(detail.document.versions?.map((v) => v.storageStatus).sort()).toEqual([
      'FAILED',
      'STORED',
    ]);

    const jobs = await prisma.storageCleanupJob.findMany({
      where: { versionId: second.version.id },
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.reason).toBe('UPLOAD_FAILED');
    expect(jobs[0]?.storageKey).toBe(second.storageKey);
  });

  it('finds the latest stored version even when a newer pending/failed version exists', async () => {
    const owner = await createOwner('lifecycle-latest@example.com');
    const doc = await createTestDocument({ userId: owner.id, name: 'Doc' });
    const v1 = await createTestDocumentVersion({
      documentId: doc.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/1.pdf',
      checksum: 'a',
      storageStatus: 'STORED',
    });
    await createTestDocumentVersion({
      documentId: doc.id,
      versionNumber: 2,
      originalFilename: 'b.pdf',
      mimeType: 'application/pdf',
      fileSize: 0,
      storageStatus: 'PENDING',
    });
    await createTestDocumentVersion({
      documentId: doc.id,
      versionNumber: 3,
      originalFilename: 'c.pdf',
      mimeType: 'application/pdf',
      fileSize: 0,
      storageStatus: 'FAILED',
      failureReason: 'boom',
    });

    const latest = await documentRepository.findLatestStoredVersionForUser(doc.id, owner.id);
    expect(latest?.id).toBe(v1.id);

    const resolved = await documentService.resolveDownloadVersion({
      userId: owner.id,
      documentId: doc.id,
    });
    expect(resolved.id).toBe(v1.id);
  });

  it('rejects cross-user lifecycle access', async () => {
    const owner = await createOwner('lifecycle-owner@example.com');
    const other = await createOwner('lifecycle-other@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Private',
      originalFilename: 'a.pdf',
    });

    await expect(
      documentService.beginReplacementUpload({
        userId: other.id,
        documentId: started.document.id,
        originalFilename: 'b.pdf',
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 });

    await expect(
      documentService.getDocumentForUser(started.document.id, other.id),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('soft-deletes transactionally with cleanup outbox records', async () => {
    const owner = await createOwner('lifecycle-delete@example.com');
    const started = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Gone',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: started.version.id,
      storageKey: started.storageKey,
      checksum: 'abc',
      fileSize: 9,
    });

    const result = await documentService.softDeleteDocument(started.document.id, owner.id);
    expect(result.alreadyDeleted).toBe(false);

    await expect(
      documentService.getDocumentForUser(started.document.id, owner.id),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });

    const row = await prisma.document.findUniqueOrThrow({ where: { id: started.document.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.activeVersionId).toBeNull();

    const jobs = await prisma.storageCleanupJob.findMany({
      where: { documentId: started.document.id },
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.storageKey).toBe(started.storageKey);
  });

  it('handles concurrent replacement allocation without duplicate version numbers', async () => {
    const owner = await createOwner('lifecycle-concurrent@example.com');
    const first = await documentService.beginInitialUpload({
      userId: owner.id,
      name: 'Doc',
      originalFilename: 'a.pdf',
    });
    await documentService.completeUpload({
      userId: owner.id,
      versionId: first.version.id,
      storageKey: first.storageKey,
      checksum: 'aaa',
      fileSize: 10,
    });

    const results = await Promise.allSettled([
      documentService.beginReplacementUpload({
        userId: owner.id,
        documentId: first.document.id,
        originalFilename: 'b.pdf',
      }),
      documentService.beginReplacementUpload({
        userId: owner.id,
        documentId: first.document.id,
        originalFilename: 'c.pdf',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    const versions = await prisma.documentVersion.findMany({
      where: { documentId: first.document.id },
      orderBy: { versionNumber: 'asc' },
    });
    const numbers = versions.map((v) => v.versionNumber);
    expect(new Set(numbers).size).toBe(numbers.length);
  });
});
