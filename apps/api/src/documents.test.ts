import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { prisma } from './lib/prisma.js';
import {
  deleteDocumentForUser,
  setActiveVersion,
  softDeleteDocumentForUser,
} from './repositories/document.repository.js';
import { deleteUserById } from './repositories/user.repository.js';
import { assertTestDatabase, resetTestDatabase } from './test/db.js';
import { createTestDocument, createTestDocumentVersion } from './test/fixtures.js';
import {
  extractSessionCookie,
  withBrowserOrigin,
} from './test/http.js';

const app = createApp();

async function registerAndCookie(email: string) {
  const response = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
    email,
    password: 'password123',
    name: email.split('@')[0],
  });
  expect(response.status).toBe(201);
  const cookie = extractSessionCookie(response.headers['set-cookie']);
  expect(cookie).toBeTruthy();
  return { cookie: cookie!, userId: response.body.user.id as string };
}

describe('Documents', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('rejects unauthenticated document access', async () => {
    const list = await request(app).get('/api/documents');
    expect(list.status).toBe(401);
    expect(list.body.error.code).toBe('UNAUTHENTICATED');

    const detail = await request(app).get('/api/documents/some-id');
    expect(detail.status).toBe(401);
  });

  it('returns an empty document list for a new user', async () => {
    const { cookie } = await registerAndCookie('docs-empty@example.com');
    const response = await request(app).get('/api/documents').set('Cookie', cookie);

    expect(response.status).toBe(200);
    expect(response.body.documents).toEqual([]);
  });

  it('keeps GET document routes accessible without Origin checks', async () => {
    const { cookie } = await registerAndCookie('docs-get@example.com');
    const response = await request(app).get('/api/documents').set('Cookie', cookie);
    expect(response.status).toBe(200);
  });

  it('rejects cross-user document access', async () => {
    const owner = await registerAndCookie('owner@example.com');
    const intruder = await registerAndCookie('intruder@example.com');

    const document = await createTestDocument({
      userId: owner.userId,
      name: 'Owner doc',
    });

    const response = await request(app)
      .get(`/api/documents/${document.id}`)
      .set('Cookie', intruder.cookie);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('enforces document ownership on successful reads', async () => {
    const owner = await registerAndCookie('owner-read@example.com');
    const document = await createTestDocument({
      userId: owner.userId,
      name: 'Readable doc',
    });

    const mine = await request(app)
      .get(`/api/documents/${document.id}`)
      .set('Cookie', owner.cookie);

    expect(mine.status).toBe(200);
    expect(mine.body.document).toMatchObject({
      id: document.id,
      userId: owner.userId,
      name: 'Readable doc',
    });

    const list = await request(app).get('/api/documents').set('Cookie', owner.cookie);
    expect(list.status).toBe(200);
    expect(list.body.documents).toHaveLength(1);
  });

  it('hides soft-deleted documents from list and detail', async () => {
    const owner = await registerAndCookie('soft-delete@example.com');
    const document = await createTestDocument({
      userId: owner.userId,
      name: 'Gone',
      deletedAt: new Date(),
    });

    const list = await request(app).get('/api/documents').set('Cookie', owner.cookie);
    expect(list.status).toBe(200);
    expect(list.body.documents).toEqual([]);

    const detail = await request(app)
      .get(`/api/documents/${document.id}`)
      .set('Cookie', owner.cookie);
    expect(detail.status).toBe(404);
  });

  it('rejects mutating document routes without Origin (future-route inheritance)', async () => {
    const owner = await registerAndCookie('mutate-origin@example.com');

    const blocked = await request(app)
      .post('/api/documents')
      .set('Cookie', owner.cookie)
      .send({ name: 'x' });

    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('INVALID_ORIGIN');
  });

  it('allows Origin-checked mutating document routes to reach the upload handler', async () => {
    const owner = await registerAndCookie('mutate-origin-ok@example.com');

    const response = await withBrowserOrigin(request(app).post('/api/documents'))
      .set('Cookie', owner.cookie)
      .send({ name: 'x' });

    // Origin passed; without multipart + storage the handler fails closed.
    expect([400, 503]).toContain(response.status);
  });

  it('rejects cross-user setActiveVersion attempts', async () => {
    const owner = await registerAndCookie('active-owner@example.com');
    const intruder = await registerAndCookie('active-intruder@example.com');

    const document = await createTestDocument({
      userId: owner.userId,
      name: 'Owned',
    });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
    });

    await expect(
      setActiveVersion({
        documentId: document.id,
        userId: intruder.userId,
        versionId: version.id,
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_VERSION_NOT_FOUND', statusCode: 404 });

    const unchanged = await prisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(unchanged.activeVersionId).toBeNull();
  });
});

describe('Document integrity and deletion', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('allows a valid active-version assignment for the owning user', async () => {
    const owner = await registerAndCookie('valid-active@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 12,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
    });

    const updated = await setActiveVersion({
      documentId: document.id,
      userId: owner.userId,
      versionId: version.id,
    });

    expect(updated.activeVersionId).toBe(version.id);
  });

  it('rejects activating a version that is not STORED+READY', async () => {
    const owner = await registerAndCookie('pending-active@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 12,
      storageStatus: 'STORED',
      ingestionStatus: 'NOT_STARTED',
    });

    await expect(
      setActiveVersion({
        documentId: document.id,
        userId: owner.userId,
        versionId: version.id,
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_VERSION_NOT_FOUND', statusCode: 404 });
  });

  it('rejects assigning another document version as activeVersionId', async () => {
    const owner = await registerAndCookie('cross-version@example.com');
    const docA = await createTestDocument({ userId: owner.userId, name: 'A' });
    const docB = await createTestDocument({ userId: owner.userId, name: 'B' });
    const versionB = await createTestDocumentVersion({
      documentId: docB.id,
      versionNumber: 1,
      originalFilename: 'b.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
    });

    await expect(
      prisma.document.update({
        where: { id: docA.id },
        data: { activeVersionId: versionB.id },
      }),
    ).rejects.toThrow(/activeVersionId must reference a DocumentVersion/);
  });

  it('rejects reassigning an active version to another document', async () => {
    const owner = await registerAndCookie('reassign-active@example.com');
    const docA = await createTestDocument({ userId: owner.userId, name: 'A' });
    const docB = await createTestDocument({ userId: owner.userId, name: 'B' });
    const version = await createTestDocumentVersion({
      documentId: docA.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/a/versions/v.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
    });

    await setActiveVersion({
      documentId: docA.id,
      userId: owner.userId,
      versionId: version.id,
    });

    await expect(
      prisma.documentVersion.update({
        where: { id: version.id },
        data: { documentId: docB.id },
      }),
    ).rejects.toThrow(/Cannot reassign documentId of an active DocumentVersion/);
  });

  it('allows reassigning a non-active version to another document', async () => {
    const owner = await registerAndCookie('reassign-inactive@example.com');
    const docA = await createTestDocument({ userId: owner.userId, name: 'A' });
    const docB = await createTestDocument({ userId: owner.userId, name: 'B' });
    const version = await createTestDocumentVersion({
      documentId: docA.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
    });

    const moved = await prisma.documentVersion.update({
      where: { id: version.id },
      data: { documentId: docB.id },
    });

    expect(moved.documentId).toBe(docB.id);
  });

  it('nulls activeVersionId when the active version row is deleted', async () => {
    const owner = await registerAndCookie('delete-version@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
    });

    await setActiveVersion({
      documentId: document.id,
      userId: owner.userId,
      versionId: version.id,
    });

    await prisma.documentVersion.delete({ where: { id: version.id } });

    const refreshed = await prisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(refreshed.activeVersionId).toBeNull();
  });

  it('soft-deletes a document without versions', async () => {
    const owner = await registerAndCookie('delete-empty@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Empty' });

    await deleteDocumentForUser(document.id, owner.userId);

    const remaining = await prisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(remaining.deletedAt).not.toBeNull();
    expect(remaining.activeVersionId).toBeNull();
    expect(
      await prisma.storageCleanupJob.count({ where: { documentId: document.id } }),
    ).toBe(0);
  });

  it('soft-deletes a document, clears activeVersionId, and enqueues cleanup jobs', async () => {
    const owner = await registerAndCookie('delete-active@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Active doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
    });

    await setActiveVersion({
      documentId: document.id,
      userId: owner.userId,
      versionId: version.id,
    });

    await deleteDocumentForUser(document.id, owner.userId);

    const softDeleted = await prisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(softDeleted.deletedAt).not.toBeNull();
    expect(softDeleted.activeVersionId).toBeNull();
    expect(await prisma.documentVersion.findUnique({ where: { id: version.id } })).not.toBeNull();

    const jobs = await prisma.storageCleanupJob.findMany({
      where: { documentId: document.id },
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      storageKey: 'users/u/documents/d/versions/v.pdf',
      versionId: version.id,
      reason: 'DOCUMENT_DELETED',
      status: 'PENDING',
    });
  });

  it('makes repeated soft-deletes idempotent', async () => {
    const owner = await registerAndCookie('delete-idempotent@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'Once' });
    await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/once.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
    });

    const first = await deleteDocumentForUser(document.id, owner.userId);
    expect(first).toBeUndefined();

    const second = await softDeleteDocumentForUser(document.id, owner.userId);
    expect(second.alreadyDeleted).toBe(true);
    expect(await prisma.storageCleanupJob.count({ where: { documentId: document.id } })).toBe(1);
  });

  it('deletes a user with documents that have active versions and preserves cleanup keys', async () => {
    const owner = await registerAndCookie('delete-user@example.com');
    const document = await createTestDocument({ userId: owner.userId, name: 'User doc' });
    const version = await createTestDocumentVersion({
      documentId: document.id,
      versionNumber: 1,
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storageKey: 'users/u/documents/d/versions/user.pdf',
      checksum: 'abc',
      storageStatus: 'STORED',
      ingestionStatus: 'READY',
    });

    await setActiveVersion({
      documentId: document.id,
      userId: owner.userId,
      versionId: version.id,
    });

    const sessionCountBefore = await prisma.session.count({ where: { userId: owner.userId } });
    expect(sessionCountBefore).toBeGreaterThan(0);

    await deleteUserById(owner.userId);

    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).toBeNull();
    expect(await prisma.document.findUnique({ where: { id: document.id } })).toBeNull();
    expect(await prisma.documentVersion.findUnique({ where: { id: version.id } })).toBeNull();
    expect(await prisma.session.count({ where: { userId: owner.userId } })).toBe(0);

    const jobs = await prisma.storageCleanupJob.findMany({
      where: {
        reason: 'USER_DELETED',
        storageKey: 'users/u/documents/d/versions/user.pdf',
      },
    });
    expect(jobs).toHaveLength(1);
  });
});
