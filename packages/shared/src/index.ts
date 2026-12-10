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

export const documentStatusSchema = z.enum([
  'PENDING',
  'PROCESSING',
  'READY',
  'FAILED',
  'SUPERSEDED',
]);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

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
  storageKey: z.string().nullable(),
  checksum: z.string().nullable(),
  status: documentStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentVersionDto = z.infer<typeof documentVersionSchema>;

export const documentSchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  activeVersionId: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable(),
  activeVersion: documentVersionSchema.nullable().optional(),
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

/** Normalize emails before persistence and lookup. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
