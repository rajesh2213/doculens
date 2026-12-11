import { z } from 'zod';

/**
 * Shared package entry — API contracts, validation schemas, and domain types.
 */

export const healthStatusSchema = z.enum(['ok', 'degraded', 'error']);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const dependencyHealthSchema = z.object({
  status: healthStatusSchema,
  latencyMs: z.number().nonnegative().optional(),
  message: z.string().optional(),
});
export type DependencyHealth = z.infer<typeof dependencyHealthSchema>;

export const apiHealthResponseSchema = z.object({
  status: healthStatusSchema,
  service: z.literal('doculens-api'),
  timestamp: z.string().datetime(),
  uptimeSeconds: z.number().nonnegative(),
  dependencies: z.object({
    database: dependencyHealthSchema,
    redis: dependencyHealthSchema,
  }),
});
export type ApiHealthResponse = z.infer<typeof apiHealthResponseSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const storageStatusSchema = z.enum(['PENDING', 'STORED', 'FAILED']);
export type StorageStatus = z.infer<typeof storageStatusSchema>;

export const ingestionStatusSchema = z.enum([
  'NOT_STARTED',
  'PROCESSING',
  'READY',
  'FAILED',
]);
export type IngestionStatus = z.infer<typeof ingestionStatusSchema>;

/** @deprecated Use storageStatusSchema / ingestionStatusSchema. */
export const documentStatusSchema = storageStatusSchema;
/** @deprecated */
export type DocumentStatus = StorageStatus;

const emailSchema = z.string().trim().email().max(320);
const passwordSchema = z.string().min(8).max(128);
const nameSchema = z.string().trim().min(1).max(120).optional();

export const registerRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema,
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const userSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type UserDto = z.infer<typeof userSchema>;

export const authUserResponseSchema = z.object({
  user: userSchema,
});
export type AuthUserResponse = z.infer<typeof authUserResponseSchema>;

export const documentVersionSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  versionNumber: z.number().int().positive(),
  originalFilename: z.string(),
  mimeType: z.string(),
  fileSize: z.number().int().nonnegative(),
  checksum: z.string().nullable(),
  storageStatus: storageStatusSchema,
  ingestionStatus: ingestionStatusSchema,
  failureReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentVersionDto = z.infer<typeof documentVersionSchema>;

export const documentSchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  /** RAG-active version id; null until Phase 3 ingestion activates a version. */
  activeVersionId: z.string().nullable(),
  /** Latest successfully stored version (Phase 2 download default). */
  currentStoredVersionId: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable(),
  activeVersion: documentVersionSchema.nullable().optional(),
  currentStoredVersion: documentVersionSchema.nullable().optional(),
  versions: z.array(documentVersionSchema).optional(),
});
export type DocumentDto = z.infer<typeof documentSchema>;

export const documentListResponseSchema = z.object({
  documents: z.array(documentSchema),
});
export type DocumentListResponse = z.infer<typeof documentListResponseSchema>;

export const documentDetailResponseSchema = z.object({
  document: documentSchema,
});
export type DocumentDetailResponse = z.infer<typeof documentDetailResponseSchema>;

export const documentUploadResponseSchema = documentDetailResponseSchema;
export type DocumentUploadResponse = z.infer<typeof documentUploadResponseSchema>;

export const documentVersionUploadResponseSchema = z.object({
  document: documentSchema,
  version: documentVersionSchema,
});
export type DocumentVersionUploadResponse = z.infer<
  typeof documentVersionUploadResponseSchema
>;

export const downloadUrlResponseSchema = z.object({
  url: z.string().url(),
  expiresAt: z.string().datetime(),
  versionId: z.string(),
  filename: z.string(),
});
export type DownloadUrlResponse = z.infer<typeof downloadUrlResponseSchema>;

export const documentDeleteResponseSchema = z.object({
  ok: z.literal(true),
  alreadyDeleted: z.boolean(),
});
export type DocumentDeleteResponse = z.infer<typeof documentDeleteResponseSchema>;

export const ingestionStatusResponseSchema = z.object({
  documentId: z.string(),
  versionId: z.string(),
  versionNumber: z.number().int().positive(),
  storageStatus: storageStatusSchema,
  ingestionStatus: ingestionStatusSchema,
  /** Safe public failure code; never raw stack traces or document text. */
  failureReason: z.string().nullable(),
  isActive: z.boolean(),
});
export type IngestionStatusResponse = z.infer<typeof ingestionStatusResponseSchema>;

/** Normalize emails before persistence and lookup. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
