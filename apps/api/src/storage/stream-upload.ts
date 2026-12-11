import busboy from 'busboy';
import type { IncomingMessage } from 'node:http';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { Sha256Hasher, sanitizeFilename } from './pdf.js';
import type { ObjectStorageClient } from './r2-client.js';

export type ParsedPdfUpload = {
  originalFilename: string;
  mimeType: 'application/pdf';
  fileSize: number;
  checksum: string;
  storageKey: string;
};

export type StreamUploadParams = {
  req: IncomingMessage;
  storage: ObjectStorageClient;
  storageKey: string;
  maxBytes?: number;
  signal?: AbortSignal;
};

/**
 * Stream a single multipart PDF field through SHA-256 validation into object storage.
 * Does not buffer the full file in memory.
 */
export async function streamMultipartPdfToStorage(
  params: StreamUploadParams,
): Promise<ParsedPdfUpload> {
  const maxBytes = params.maxBytes ?? env.MAX_UPLOAD_BYTES;
  const { req, storage, storageKey, signal } = params;

  return new Promise<ParsedPdfUpload>((resolve, reject) => {
    let settled = false;
    let fileCount = 0;
    let uploadPromise: Promise<ParsedPdfUpload> | null = null;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof AppError ? error : wrapUnknown(error));
    };

    const succeed = (result: ParsedPdfUpload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      fail(
        new AppError('Upload aborted by client.', {
          statusCode: 400,
          code: 'UPLOAD_ABORTED',
        }),
      );
      req.unpipe();
      req.destroy();
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      req.off('aborted', onAbort);
      req.off('error', onRequestError);
    };

    const onRequestError = (error: Error) => {
      fail(error);
    };

    if (signal?.aborted || req.aborted) {
      fail(
        new AppError('Upload aborted by client.', {
          statusCode: 400,
          code: 'UPLOAD_ABORTED',
        }),
      );
      return;
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('aborted', onAbort);
    req.on('error', onRequestError);

    let parser: ReturnType<typeof busboy>;
    try {
      parser = busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fileSize: maxBytes,
          fields: 10,
        },
      });
    } catch {
      fail(
        new AppError('Invalid multipart request.', {
          statusCode: 400,
          code: 'INVALID_MULTIPART',
        }),
      );
      return;
    }

    parser.on('file', (fieldname, file, info) => {
      fileCount += 1;
      if (fileCount > 1 || fieldname !== 'file') {
        file.resume();
        fail(
          new AppError('Exactly one PDF file field named "file" is required.', {
            statusCode: 400,
            code: 'INVALID_UPLOAD',
          }),
        );
        return;
      }

      const filename = sanitizeFilename(info.filename || 'document.pdf');
      const hasher = new Sha256Hasher(maxBytes);
      const passThrough = new PassThrough();

      // Prevent unhandled 'error' events when upstream is destroyed mid-upload.
      file.on('error', () => undefined);
      hasher.on('error', () => undefined);
      passThrough.on('error', () => undefined);

      let truncated = false;
      file.on('limit', () => {
        truncated = true;
        file.unpipe();
        passThrough.destroy();
        fail(
          new AppError('Uploaded file exceeds the maximum allowed size.', {
            statusCode: 413,
            code: 'FILE_TOO_LARGE',
            details: { maxBytes },
          }),
        );
      });

      uploadPromise = (async () => {
        const uploadTask = storage.uploadStream({
          key: storageKey,
          body: passThrough,
          contentType: 'application/pdf',
        });

        // Ensure a mid-stream validation failure cannot leave uploadTask as an
        // unhandled rejection when pipeline rejects first.
        const trackedUpload = uploadTask.then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );

        try {
          await pipeline(file as Readable, hasher, passThrough);

          if (truncated) {
            throw new AppError('Uploaded file exceeds the maximum allowed size.', {
              statusCode: 413,
              code: 'FILE_TOO_LARGE',
              details: { maxBytes },
            });
          }

          const uploaded = await trackedUpload;
          if (!uploaded.ok) {
            throw uploaded.error;
          }

          const fileSize = hasher.byteLength();
          if (fileSize <= 0) {
            throw new AppError('Uploaded file is empty.', {
              statusCode: 400,
              code: 'EMPTY_FILE',
            });
          }

          return {
            originalFilename: filename,
            mimeType: 'application/pdf' as const,
            fileSize,
            checksum: hasher.digestHex(),
            storageKey,
          };
        } catch (error) {
          passThrough.destroy();
          await trackedUpload.catch(() => undefined);
          try {
            await storage.deleteObject(storageKey);
          } catch {
            // Best-effort orphan cleanup; durable outbox handled by callers.
          }
          throw error;
        }
      })();

      uploadPromise.then(succeed, fail);
    });

    parser.on('filesLimit', () => {
      fail(
        new AppError('Exactly one PDF file is allowed per request.', {
          statusCode: 400,
          code: 'TOO_MANY_FILES',
        }),
      );
    });

    parser.on('error', (error: Error) => {
      fail(error);
    });

    parser.on('finish', () => {
      if (!uploadPromise) {
        fail(
          new AppError('Exactly one PDF file field named "file" is required.', {
            statusCode: 400,
            code: 'INVALID_UPLOAD',
          }),
        );
      }
    });

    req.pipe(parser);
  });
}

function wrapUnknown(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError('Upload failed.', {
    statusCode: 500,
    code: 'UPLOAD_FAILED',
    cause: error,
  });
}
