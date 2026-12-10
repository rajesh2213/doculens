import { beforeAll } from 'vitest';
import { initDummyPasswordHash } from '../lib/password.js';
import { assertTestDatabase } from './db.js';

beforeAll(async () => {
  assertTestDatabase();
  await initDummyPasswordHash();
});
