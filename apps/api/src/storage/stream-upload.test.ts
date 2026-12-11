import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { streamMultipartPdfToStorage } from './stream-upload.js';
import type { ObjectStorageClient } from './r2-client.js';

function createMockRequest(parts: {
  filename: string;
  body: Buffer;
  contentType?: string;
}): IncomingMessage {
  const boundary = '----doculensboundary';
  const preamble = Buffer.from(
    [
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${parts.filename}"`,
      `Content-Type: ${parts.contentType ?? 'application/octet-stream'}`,
      '',
      '',
    ].join('\r\n'),
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([preamble, parts.body, epilogue]);

  const stream = Readable.from([body]) as IncomingMessage;
  stream.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
  };
  // IncomingMessage-ish fields used by the uploader.
  (stream as IncomingMessage & { aborted: boolean }).aborted = false;
  return stream;
}

function createMockStorage(overrides: Partial<ObjectStorageClient> = {}): ObjectStorageClient & {
  uploaded: { key: string; chunks: Buffer[] }[];
  deleted: string[];
} {
  const uploaded: { key: string; chunks: Buffer[] }[] = [];
  const deleted: string[] = [];

  return {
    uploaded,
    deleted,
    async uploadStream({ key, body }) {
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        body.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        body.on('error', reject);
        body.on('end', () => resolve());
      });
      uploaded.push({ key, chunks });
      return { key };
    },
    async getObjectBytes() {
      return Buffer.from('%PDF-1.4 mock');
    },
    async deleteObject(key) {
      deleted.push(key);
    },
    async headObject() {
      return null;
    },
    async getSignedDownloadUrl({ key }) {
      return {
        url: `https://example.test/${key}`,
        expiresAt: new Date(Date.now() + 60_000),
      };
    },
    ...overrides,
  };
}

describe('streamMultipartPdfToStorage', () => {
  it('streams a valid PDF to storage and returns server-verified metadata', async () => {
    const storage = createMockStorage();
    const pdf = Buffer.from('%PDF-1.4\nstream-body');
    const req = createMockRequest({ filename: 'Report.PDF', body: pdf });

    const result = await streamMultipartPdfToStorage({
      req,
      storage,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      maxBytes: 1024,
    });

    expect(result).toMatchObject({
      originalFilename: 'Report.PDF',
      mimeType: 'application/pdf',
      fileSize: pdf.length,
      storageKey: 'users/u/documents/d/versions/v.pdf',
    });
    expect(result.checksum).toHaveLength(64);
    expect(storage.uploaded).toHaveLength(1);
    expect(Buffer.concat(storage.uploaded[0]!.chunks)).toEqual(pdf);
  });

  it('rejects non-PDF payloads even when the browser MIME type claims PDF', async () => {
    const storage = createMockStorage();
    const req = createMockRequest({
      filename: 'fake.pdf',
      body: Buffer.from('MZ not a pdf'),
      contentType: 'application/pdf',
    });

    await expect(
      streamMultipartPdfToStorage({
        req,
        storage,
        storageKey: 'users/u/documents/d/versions/v.pdf',
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PDF', statusCode: 415 });

    expect(storage.uploaded).toHaveLength(0);
  });

  it('rejects oversized uploads', async () => {
    const storage = createMockStorage();
    const body = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100, 1)]);
    const req = createMockRequest({ filename: 'big.pdf', body });

    await expect(
      streamMultipartPdfToStorage({
        req,
        storage,
        storageKey: 'users/u/documents/d/versions/v.pdf',
        maxBytes: 20,
      }),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE', statusCode: 413 });
  });

  it('rejects requests without a file field', async () => {
    const storage = createMockStorage();
    const boundary = '----empty';
    const body = Buffer.from(`--${boundary}--\r\n`);
    const req = Readable.from([body]) as IncomingMessage;
    req.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    (req as IncomingMessage & { aborted: boolean }).aborted = false;

    await expect(
      streamMultipartPdfToStorage({
        req,
        storage,
        storageKey: 'users/u/documents/d/versions/v.pdf',
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_UPLOAD' });
  });

  it('attempts cleanup when storage upload fails after bytes were accepted', async () => {
    const storage = createMockStorage({
      async uploadStream({ body }) {
        // Consume the stream then fail.
        await new Promise<void>((_resolve, reject) => {
          body.on('data', () => undefined);
          body.on('end', () => reject(new Error('R2 down')));
          body.on('error', reject);
        });
        return { key: 'x' };
      },
    });

    const pdf = Buffer.from('%PDF-1.4\nok');
    const req = createMockRequest({ filename: 'a.pdf', body: pdf });

    await expect(
      streamMultipartPdfToStorage({
        req,
        storage,
        storageKey: 'users/u/documents/d/versions/fail.pdf',
        maxBytes: 1024,
      }),
    ).rejects.toBeTruthy();

    expect(storage.deleted).toContain('users/u/documents/d/versions/fail.pdf');
  });

  it('aborts when the client disconnects', async () => {
    const storage = createMockStorage();
    const req = new PassThrough() as PassThrough & IncomingMessage;
    req.headers = {
      'content-type': 'multipart/form-data; boundary=----x',
    };
    (req as IncomingMessage & { aborted: boolean }).aborted = false;

    const abort = new AbortController();
    const pending = streamMultipartPdfToStorage({
      req: req as unknown as IncomingMessage,
      storage,
      storageKey: 'users/u/documents/d/versions/v.pdf',
      maxBytes: 1024,
      signal: abort.signal,
    });

    abort.abort();

    await expect(pending).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
  });
});

