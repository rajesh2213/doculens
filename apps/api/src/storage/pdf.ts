import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { AppError } from '../utils/errors.js';

export const PDF_MAGIC = Buffer.from('%PDF-');

export function isPdfMagic(header: Buffer): boolean {
  if (header.length < PDF_MAGIC.length) {
    return false;
  }
  return header.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

/**
 * Sanitize a user-provided filename for display metadata only.
 * Never use the result as an object storage key.
 */
export function sanitizeFilename(filename: string): string {
  const basename = filename.replace(/\\/g, '/').split('/').pop() ?? 'document.pdf';
  const cleaned = [...basename]
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .slice(0, 180);

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'document.pdf';
  }

  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

export function buildObjectKey(params: {
  userId: string;
  documentId: string;
  versionId: string;
}): string {
  return `users/${params.userId}/documents/${params.documentId}/versions/${params.versionId}.pdf`;
}

export function assertMaxUploadBytes(fileSize: number, maxBytes: number): void {
  if (fileSize <= 0) {
    throw new AppError('Uploaded file is empty.', {
      statusCode: 400,
      code: 'EMPTY_FILE',
    });
  }
  if (fileSize > maxBytes) {
    throw new AppError('Uploaded file exceeds the maximum allowed size.', {
      statusCode: 413,
      code: 'FILE_TOO_LARGE',
      details: { maxBytes, fileSize },
    });
  }
}

export class Sha256Hasher extends Transform {
  private readonly hash = createHash('sha256');
  private bytes = 0;
  private readonly maxBytes: number;
  private headerChecked = false;
  private readonly headerChunks: Buffer[] = [];
  private headerLength = 0;

  constructor(maxBytes: number) {
    super();
    this.maxBytes = maxBytes;
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    try {
      if (!this.headerChecked) {
        this.headerChunks.push(chunk);
        this.headerLength += chunk.length;
        if (this.headerLength >= PDF_MAGIC.length) {
          const header = Buffer.concat(this.headerChunks);
          if (!isPdfMagic(header)) {
            callback(
              new AppError('Uploaded file is not a valid PDF (magic-byte check failed).', {
                statusCode: 415,
                code: 'INVALID_PDF',
              }),
            );
            return;
          }
          this.headerChecked = true;
          this.headerChunks.length = 0;
        }
      }

      this.bytes += chunk.length;
      if (this.bytes > this.maxBytes) {
        callback(
          new AppError('Uploaded file exceeds the maximum allowed size.', {
            statusCode: 413,
            code: 'FILE_TOO_LARGE',
            details: { maxBytes: this.maxBytes, fileSize: this.bytes },
          }),
        );
        return;
      }

      this.hash.update(chunk);
      callback(null, chunk);
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }

  override _flush(callback: (error?: Error | null) => void): void {
    if (!this.headerChecked) {
      callback(
        new AppError('Uploaded file is empty or truncated.', {
          statusCode: 400,
          code: 'EMPTY_FILE',
        }),
      );
      return;
    }
    if (this.bytes <= 0) {
      callback(
        new AppError('Uploaded file is empty.', {
          statusCode: 400,
          code: 'EMPTY_FILE',
        }),
      );
      return;
    }
    callback();
  }

  digestHex(): string {
    return this.hash.digest('hex');
  }

  byteLength(): number {
    return this.bytes;
  }
}

export async function hashStream(stream: Readable, maxBytes: number): Promise<{
  checksum: string;
  byteLength: number;
}> {
  const hasher = new Sha256Hasher(maxBytes);
  await new Promise<void>((resolve, reject) => {
    stream.on('error', reject);
    hasher.on('error', reject);
    hasher.on('finish', () => resolve());
    stream.pipe(hasher);
    // Drain so the transform can finish without a consumer.
    hasher.resume();
  });
  return {
    checksum: hasher.digestHex(),
    byteLength: hasher.byteLength(),
  };
}
