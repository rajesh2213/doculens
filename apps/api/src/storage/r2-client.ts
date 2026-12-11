import {
  DeleteObjectCommand,
  HeadObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import { env } from '../config/env.js';
import { AppError, isAppError } from '../utils/errors.js';

export type ObjectStorageClient = {
  uploadStream(params: {
    key: string;
    body: Readable;
    contentType: string;
    contentLength?: number;
  }): Promise<{ key: string; etag?: string }>;
  /** Server-side private object download for ingestion. Never logs body bytes. */
  getObjectBytes(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  headObject(key: string): Promise<{ contentLength?: number; etag?: string } | null>;
  getSignedDownloadUrl(params: {
    key: string;
    filename: string;
    expiresInSeconds?: number;
  }): Promise<{ url: string; expiresAt: Date }>;
};

export type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpoint: string;
  region: string;
};

export function getR2Config(): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY.trim();
  const bucketName = env.R2_BUCKET_NAME.trim();
  const endpoint = env.R2_ENDPOINT.trim();
  const region = env.R2_REGION.trim() || 'auto';

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName || !endpoint) {
    return null;
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    endpoint,
    region,
  };
}

export function assertStorageConfigured(): R2Config {
  const config = getR2Config();
  if (!config) {
    throw new AppError('Object storage is not configured.', {
      statusCode: 503,
      code: 'STORAGE_UNAVAILABLE',
    });
  }
  return config;
}

export function isStorageConfigured(): boolean {
  return getR2Config() !== null;
}

export function createS3Client(config: R2Config, overrides: S3ClientConfig = {}): S3Client {
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    forcePathStyle: true,
    ...overrides,
  });
}

export function createR2ObjectStorage(
  config: R2Config = assertStorageConfigured(),
  client: S3Client = createS3Client(config),
): ObjectStorageClient {
  const bucket = config.bucketName;

  return {
    async uploadStream({ key, body, contentType, contentLength }) {
      const upload = new Upload({
        client,
        params: {
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ...(typeof contentLength === 'number' ? { ContentLength: contentLength } : {}),
        },
        // Leave multipart defaults; abort on failure is handled by Upload.
        leavePartsOnError: false,
      });

      try {
        const result = await upload.done();
        return { key, etag: result.ETag };
      } catch (error) {
        try {
          await upload.abort();
        } catch {
          // Best-effort abort; surface the original failure.
        }
        throw new AppError('Failed to upload object to storage.', {
          statusCode: 503,
          code: 'STORAGE_UPLOAD_FAILED',
          cause: error,
        });
      }
    },

    async getObjectBytes(key: string) {
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
          }),
        );
        const body = result.Body;
        if (!body) {
          throw new AppError('Stored object body was empty.', {
            statusCode: 404,
            code: 'STORAGE_OBJECT_NOT_FOUND',
          });
        }
        return Buffer.from(await body.transformToByteArray());
      } catch (error) {
        if (isAppError(error)) {
          throw error;
        }
        if (isNotFoundError(error)) {
          throw new AppError('Stored object was not found.', {
            statusCode: 404,
            code: 'STORAGE_OBJECT_NOT_FOUND',
            cause: error,
          });
        }
        throw new AppError('Failed to download object from storage.', {
          statusCode: 503,
          code: 'STORAGE_DOWNLOAD_FAILED',
          cause: error,
        });
      }
    },

    async deleteObject(key: string) {
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: key,
          }),
        );
      } catch (error) {
        // Idempotent: treat missing objects as success.
        if (isNotFoundError(error)) {
          return;
        }
        throw new AppError('Failed to delete object from storage.', {
          statusCode: 503,
          code: 'STORAGE_DELETE_FAILED',
          cause: error,
        });
      }
    },

    async headObject(key: string) {
      try {
        const result = await client.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: key,
          }),
        );
        return {
          contentLength: result.ContentLength,
          etag: result.ETag,
        };
      } catch (error) {
        if (isNotFoundError(error)) {
          return null;
        }
        throw new AppError('Failed to read object metadata from storage.', {
          statusCode: 503,
          code: 'STORAGE_HEAD_FAILED',
          cause: error,
        });
      }
    },

    async getSignedDownloadUrl({ key, filename, expiresInSeconds = 120 }) {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${filename.replace(/"/g, '')}"`,
        ResponseContentType: 'application/pdf',
      });

      const url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
      return {
        url,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      };
    },
  };
}

let cachedStorage: ObjectStorageClient | null | undefined;

/** Lazy singleton. Returns null when R2 is not configured (app may still start). */
export function getObjectStorage(): ObjectStorageClient | null {
  if (cachedStorage !== undefined) {
    return cachedStorage;
  }
  const config = getR2Config();
  cachedStorage = config ? createR2ObjectStorage(config) : null;
  return cachedStorage;
}

export function requireObjectStorage(): ObjectStorageClient {
  const storage = getObjectStorage();
  if (!storage) {
    throw new AppError('Object storage is not configured.', {
      statusCode: 503,
      code: 'STORAGE_UNAVAILABLE',
    });
  }
  return storage;
}

/** Test helper to replace or clear the cached client. */
export function setObjectStorageForTests(storage: ObjectStorageClient | null): void {
  cachedStorage = storage;
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = 'name' in error ? String((error as { name: unknown }).name) : '';
  const code =
    '$metadata' in error &&
    typeof (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ===
      'number'
      ? (error as { $metadata: { httpStatusCode: number } }).$metadata.httpStatusCode
      : undefined;
  return name === 'NotFound' || name === 'NoSuchKey' || code === 404;
}
