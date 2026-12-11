import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';

const EXPECTED_TEST_DATABASE = 'doculens_test';

/**
 * Parse the PostgreSQL database name from a connection URL.
 * Uses the URL path segment (not substring matching on the full string).
 */
export function parseDatabaseName(databaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error(`Invalid DATABASE_URL: ${databaseUrl}`);
  }

  const pathname = parsed.pathname.replace(/^\//, '');
  const databaseName = pathname.split('/')[0] ?? '';

  if (!databaseName) {
    throw new Error(`DATABASE_URL is missing a database name: ${databaseUrl}`);
  }

  return decodeURIComponent(databaseName);
}

/**
 * Destructive DB helpers for integration tests only.
 * Refuses to run unless NODE_ENV=test and the parsed DB name is exactly doculens_test.
 */
export function assertTestDatabase(): void {
  if (env.NODE_ENV !== 'test') {
    throw new Error('Test database helpers require NODE_ENV=test.');
  }

  const databaseName = parseDatabaseName(env.DATABASE_URL);

  if (databaseName !== EXPECTED_TEST_DATABASE) {
    throw new Error(
      `Refusing test cleanup: expected database "${EXPECTED_TEST_DATABASE}", got "${databaseName}".`,
    );
  }
}

export async function resetTestDatabase(): Promise<void> {
  assertTestDatabase();

  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "Message",
      "Conversation",
      "DocumentChunk",
      "StorageCleanupJob",
      "Session",
      "DocumentVersion",
      "Document",
      "User"
    RESTART IDENTITY CASCADE;
  `);
}
