import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  Sha256Hasher,
  assertMaxUploadBytes,
  buildObjectKey,
  hashStream,
  isPdfMagic,
  sanitizeFilename,
} from './pdf.js';
import { AppError } from '../utils/errors.js';

describe('PDF utilities', () => {
  it('detects PDF magic bytes', () => {
    expect(isPdfMagic(Buffer.from('%PDF-1.7\n'))).toBe(true);
    expect(isPdfMagic(Buffer.from('not a pdf'))).toBe(false);
    expect(isPdfMagic(Buffer.from('%PD'))).toBe(false);
  });

  it('sanitizes filenames for display metadata', () => {
    expect(sanitizeFilename('../../evil.pdf')).toBe('evil.pdf');
    expect(sanitizeFilename('report')).toBe('report.pdf');
    expect(sanitizeFilename('a<>b|"c.pdf')).toBe('a__b__c.pdf');
    expect(sanitizeFilename('')).toBe('document.pdf');
  });

  it('builds private object keys from generated ids', () => {
    expect(
      buildObjectKey({
        userId: 'user_1',
        documentId: 'doc_1',
        versionId: 'ver_1',
      }),
    ).toBe('users/user_1/documents/doc_1/versions/ver_1.pdf');
  });

  it('rejects empty and oversized files', () => {
    expect(() => assertMaxUploadBytes(0, 100)).toThrow(AppError);
    expect(() => assertMaxUploadBytes(101, 100)).toThrow(/maximum allowed size/);
    expect(() => assertMaxUploadBytes(50, 100)).not.toThrow();
  });

  it('computes SHA-256 while validating PDF magic and size', async () => {
    const payload = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('hello-pdf')]);
    const expected = createHash('sha256').update(payload).digest('hex');

    const result = await hashStream(Readable.from([payload]), 1024);
    expect(result.checksum).toBe(expected);
    expect(result.byteLength).toBe(payload.length);
  });

  it('aborts hashing when magic bytes are invalid', async () => {
    await expect(hashStream(Readable.from([Buffer.from('MZ exe')]), 1024)).rejects.toMatchObject({
      code: 'INVALID_PDF',
      statusCode: 415,
    });
  });

  it('aborts hashing when the stream exceeds max bytes', async () => {
    const payload = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(50, 1)]);
    await expect(hashStream(Readable.from([payload]), 20)).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
      statusCode: 413,
    });
  });

  it('rejects empty streams', async () => {
    await expect(hashStream(Readable.from([]), 1024)).rejects.toMatchObject({
      code: 'EMPTY_FILE',
    });
  });

  it('exposes digest and length from Sha256Hasher after transform', async () => {
    const hasher = new Sha256Hasher(1024);
    const payload = Buffer.from('%PDF-1.7\ndata');
    const expected = createHash('sha256').update(payload).digest('hex');

    await new Promise<void>((resolve, reject) => {
      hasher.on('error', reject);
      hasher.on('finish', () => resolve());
      hasher.end(payload);
      hasher.resume();
    });

    expect(hasher.digestHex()).toBe(expected);
    expect(hasher.byteLength()).toBe(payload.length);
  });
});
