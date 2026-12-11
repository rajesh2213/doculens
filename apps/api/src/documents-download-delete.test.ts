import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { prisma } from './lib/prisma.js';
import { setObjectStorageForTests, type ObjectStorageClient } from './storage/r2-client.js';
import { assertTestDatabase, resetTestDatabase } from './test/db.js';
import { extractSessionCookie, withBrowserOrigin } from './test/http.js';

const app = createApp();

function createMockStorage(): ObjectStorageClient {
  return {
    async uploadStream({ key, body }) {
      await new Promise<void>((resolve, reject) => {
        body.on('data', () => undefined);
        body.on('error', reject);
        body.on('end', () => resolve());
      });
      return { key };
    },
    async getObjectBytes() {
      return Buffer.from('%PDF-1.4 mock');
    },
    async deleteObject() {
      return;
    },
    async headObject() {
      return null;
    },
    async getSignedDownloadUrl({ key, filename }) {
      return {
        url: `https://example.test/download?key=${encodeURIComponent(key)}&name=${encodeURIComponent(filename)}`,
        expiresAt: new Date(Date.now() + 120_000),
      };
    },
  };
}

async function registerAndCookie(email: string) {
  const response = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
    email,
    password: 'password123',
    name: 'User',
  });
  expect(response.status).toBe(201);
  const cookie = extractSessionCookie(response.headers['set-cookie']);
  expect(cookie).toBeTruthy();
  return { cookie: cookie!, userId: response.body.user.id as string };
}

describe('Document download and delete APIs', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
    setObjectStorageForTests(createMockStorage());
  });

  afterEach(() => {
    setObjectStorageForTests(null);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('returns a short-lived download URL for the latest stored version', async () => {
    const { cookie } = await registerAndCookie('dl@example.com');
    const created = await withBrowserOrigin(request(app).post('/api/documents'))
      .set('Cookie', cookie)
      .attach('file', Buffer.from('%PDF-1.4\nv1'), 'v1.pdf');
    expect(created.status).toBe(201);

    const response = await request(app)
      .get(`/api/documents/${created.body.document.id}/download`)
      .set('Cookie', cookie);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      versionId: created.body.document.currentStoredVersion.id,
      filename: 'v1.pdf',
    });
    expect(response.body.url).toMatch(/^https:\/\/example\.test\/download/);
    expect(response.body).not.toHaveProperty('storageKey');
  });

  it('supports explicit version downloads and rejects non-stored versions', async () => {
    const { cookie } = await registerAndCookie('dl-version@example.com');
    const created = await withBrowserOrigin(request(app).post('/api/documents'))
      .set('Cookie', cookie)
      .attach('file', Buffer.from('%PDF-1.4\nv1'), 'v1.pdf');
    const documentId = created.body.document.id as string;
    const v1 = created.body.document.currentStoredVersion.id as string;

    await withBrowserOrigin(request(app).post(`/api/documents/${documentId}/versions`))
      .set('Cookie', cookie)
      .attach('file', Buffer.from('%PDF-1.4\nv2'), 'v2.pdf');

    const explicit = await request(app)
      .get(`/api/documents/${documentId}/download`)
      .query({ versionId: v1 })
      .set('Cookie', cookie);
    expect(explicit.status).toBe(200);
    expect(explicit.body.versionId).toBe(v1);

    const pending = await prisma.documentVersion.create({
      data: {
        documentId,
        versionNumber: 99,
        originalFilename: 'pending.pdf',
        mimeType: 'application/pdf',
        fileSize: 0,
        storageStatus: 'PENDING',
      },
    });

    const blocked = await request(app)
      .get(`/api/documents/${documentId}/download`)
      .query({ versionId: pending.id })
      .set('Cookie', cookie);
    expect(blocked.status).toBe(404);
  });

  it('rejects cross-user downloads', async () => {
    const owner = await registerAndCookie('dl-owner@example.com');
    const intruder = await registerAndCookie('dl-intruder@example.com');
    const created = await withBrowserOrigin(request(app).post('/api/documents'))
      .set('Cookie', owner.cookie)
      .attach('file', Buffer.from('%PDF-1.4\nv1'), 'v1.pdf');

    const response = await request(app)
      .get(`/api/documents/${created.body.document.id}/download`)
      .set('Cookie', intruder.cookie);

    expect(response.status).toBe(404);
  });

  it('soft-deletes documents idempotently and hides them immediately', async () => {
    const { cookie } = await registerAndCookie('del@example.com');
    const created = await withBrowserOrigin(request(app).post('/api/documents'))
      .set('Cookie', cookie)
      .attach('file', Buffer.from('%PDF-1.4\nv1'), 'v1.pdf');
    const documentId = created.body.document.id as string;

    const deleted = await withBrowserOrigin(request(app).delete(`/api/documents/${documentId}`))
      .set('Cookie', cookie);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ ok: true, alreadyDeleted: false });

    const again = await withBrowserOrigin(request(app).delete(`/api/documents/${documentId}`))
      .set('Cookie', cookie);
    expect(again.status).toBe(200);
    expect(again.body.alreadyDeleted).toBe(true);

    const list = await request(app).get('/api/documents').set('Cookie', cookie);
    expect(list.body.documents).toEqual([]);

    const detail = await request(app).get(`/api/documents/${documentId}`).set('Cookie', cookie);
    expect(detail.status).toBe(404);

    const download = await request(app)
      .get(`/api/documents/${documentId}/download`)
      .set('Cookie', cookie);
    expect(download.status).toBe(404);

    expect(
      await prisma.storageCleanupJob.count({ where: { documentId, reason: 'DOCUMENT_DELETED' } }),
    ).toBe(1);
  });
});
