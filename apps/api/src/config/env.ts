import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';
import { z } from 'zod';

function loadEnvFiles(): void {
  // Capture process-level overrides (e.g. Vitest cross-env) before dotenv runs.
  const processOverrides: Record<string, string | undefined> = {
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    PORT: process.env.PORT,
    WEB_URL: process.env.WEB_URL,
    TRUST_PROXY: process.env.TRUST_PROXY,
    REDIS_URL: process.env.REDIS_URL,
  };

  // Root then local: local wins for overlapping keys from files.
  loadDotenv({ path: resolve(process.cwd(), '../../.env') });
  loadDotenv({ path: resolve(process.cwd(), '.env'), override: true });

  // Process env injected by the shell/test runner always wins over files.
  for (const [key, value] of Object.entries(processOverrides)) {
    if (value !== undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFiles();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_URL: z.string().url().default('http://localhost:3000'),

  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://doculens:doculens@localhost:5432/doculens?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  /**
   * Express trust proxy setting for accurate client IPs behind reverse proxies.
   * - `false` (default locally): use the direct socket address
   * - `1` / `true` / hop count: trust that many proxies (set deliberately in production)
   */
  TRUST_PROXY: z
    .union([z.literal('true'), z.literal('false'), z.coerce.number().int().nonnegative()])
    .default('false')
    .transform((value) => {
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }),

  SESSION_COOKIE_NAME: z.string().min(1).default('doculens_session'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(7),

  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_CHAT_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  /**
   * Must match the Prisma Unsupported("vector(N)") column and migration.
   * Changing this requires a schema migration and full re-embedding.
   */
  OPENAI_EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),
  /** Soft max texts per embeddings.create call. */
  OPENAI_EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().max(128).default(64),

  /** Character-based chunk target size (page-contained). */
  INGESTION_CHUNK_SIZE_CHARS: z.coerce.number().int().positive().default(1200),
  INGESTION_CHUNK_OVERLAP_CHARS: z.coerce.number().int().nonnegative().default(200),
  /** Reclaim PROCESSING versions whose lease is older than this many ms. */
  INGESTION_PROCESSING_LEASE_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  INGESTION_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  /** How often the reconciler scans for versions needing an ingestion job. */
  INGESTION_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  /** Max versions claimed per reconciliation tick. */
  INGESTION_RECONCILE_BATCH_SIZE: z.coerce.number().int().positive().max(100).default(20),
  /**
   * After a reconcile reservation, delay before the row is eligible again.
   * Crash before enqueue re-exposes the version after this window (must not strand forever).
   */
  INGESTION_RECONCILE_CLAIM_MS: z.coerce.number().int().positive().default(60_000),
  /** Cosine distance upper bound for retrieval (0 = identical). */
  RETRIEVAL_MAX_DISTANCE: z.coerce.number().nonnegative().default(0.45),
  RETRIEVAL_DEFAULT_LIMIT: z.coerce.number().int().positive().max(50).default(8),
  /** Soft cap of chunks kept from a single document during multi-doc retrieval. */
  RETRIEVAL_MAX_CHUNKS_PER_DOCUMENT: z.coerce.number().int().positive().max(20).default(3),
  /** OpenAI chat completion timeout (ms). */
  OPENAI_CHAT_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  /** Max assistant answer characters persisted/returned. */
  CHAT_MAX_ANSWER_CHARS: z.coerce.number().int().positive().default(8_000),

  R2_ACCOUNT_ID: z.string().optional().default(''),
  R2_ACCESS_KEY_ID: z.string().optional().default(''),
  R2_SECRET_ACCESS_KEY: z.string().optional().default(''),
  R2_BUCKET_NAME: z.string().optional().default(''),
  R2_ENDPOINT: z.string().optional().default(''),
  R2_REGION: z.string().optional().default('auto'),
  /** Maximum PDF upload size in bytes (default 20 MiB). */
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),
});

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }

  return result.data;
}

export const env = parseEnv();

export const SESSION_TTL_MS = env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
