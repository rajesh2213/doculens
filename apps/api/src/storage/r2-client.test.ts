import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  assertStorageConfigured,
  getR2Config,
  isStorageConfigured,
  setObjectStorageForTests,
  requireObjectStorage,
  createR2ObjectStorage,
} from './r2-client.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

describe('R2 configuration', () => {
  const original = {
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: env.R2_BUCKET_NAME,
    R2_ENDPOINT: env.R2_ENDPOINT,
    R2_REGION: env.R2_REGION,
  };

  afterEach(() => {
    Object.assign(env, original);
    setObjectStorageForTests(null);
  });

  it('treats incomplete R2 config as unavailable without throwing at import time', () => {
    Object.assign(env, {
      R2_ACCOUNT_ID: '',
      R2_ACCESS_KEY_ID: '',
      R2_SECRET_ACCESS_KEY: '',
      R2_BUCKET_NAME: '',
      R2_ENDPOINT: '',
    });

    expect(getR2Config()).toBeNull();
    expect(isStorageConfigured()).toBe(false);
    expect(() => assertStorageConfigured()).toThrow(AppError);
    expect(() => requireObjectStorage()).toThrow(
      expect.objectContaining({ code: 'STORAGE_UNAVAILABLE', statusCode: 503 }),
    );
  });

  it('builds config when all required fields are present', () => {
    Object.assign(env, {
      R2_ACCOUNT_ID: 'acct',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET_NAME: 'bucket',
      R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
      R2_REGION: 'auto',
    });

    expect(getR2Config()).toEqual({
      accountId: 'acct',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      bucketName: 'bucket',
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
    });
  });

  it('deletes objects idempotently when the object is already gone', async () => {
    const send = vi.fn().mockRejectedValue({ name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
    const client = { send } as never;
    const storage = createR2ObjectStorage(
      {
        accountId: 'a',
        accessKeyId: 'k',
        secretAccessKey: 's',
        bucketName: 'b',
        endpoint: 'https://example.test',
        region: 'auto',
      },
      client,
    );

    await expect(storage.deleteObject('missing.pdf')).resolves.toBeUndefined();
  });
});
