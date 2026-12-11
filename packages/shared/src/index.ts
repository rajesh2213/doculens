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

export const messageRoleSchema = z.enum(['USER', 'ASSISTANT']);
export type MessageRole = z.infer<typeof messageRoleSchema>;

export const citationSchema = z.object({
  index: z.number().int().positive(),
  documentId: z.string().min(1),
  documentName: z.string().min(1),
  versionId: z.string().min(1),
  chunkId: z.string().min(1),
  pageNumber: z.number().int().positive(),
  excerpt: z.string().max(500).optional(),
});
export type CitationDto = z.infer<typeof citationSchema>;

export const messageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: messageRoleSchema,
  content: z.string(),
  citations: z.array(citationSchema).nullable(),
  createdAt: z.string().datetime(),
});
export type MessageDto = z.infer<typeof messageSchema>;

export const conversationSchema = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string().nullable(),
  documentId: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  messages: z.array(messageSchema).optional(),
});
export type ConversationDto = z.infer<typeof conversationSchema>;

export const conversationListResponseSchema = z.object({
  conversations: z.array(conversationSchema),
});
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;

export const conversationDetailResponseSchema = z.object({
  conversation: conversationSchema,
});
export type ConversationDetailResponse = z.infer<typeof conversationDetailResponseSchema>;

export const createConversationRequestSchema = z.object({
  documentId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type CreateConversationRequest = z.infer<typeof createConversationRequestSchema>;

export const sendMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(4_000),
  /**
   * Optional per-message document filter for unscoped conversations (must be owned).
   * Ignored for matching ids on a document-scoped conversation; mismatched ids are rejected.
   */
  documentIds: z.array(z.string().min(1)).max(20).optional(),
});
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const sendMessageResponseSchema = z.object({
  conversation: conversationSchema,
  userMessage: messageSchema,
  assistantMessage: messageSchema,
  insufficientEvidence: z.boolean(),
  staleSourcesRetried: z.boolean().optional(),
});
export type SendMessageResponse = z.infer<typeof sendMessageResponseSchema>;

export const conversationDeleteResponseSchema = z.object({
  ok: z.literal(true),
});
export type ConversationDeleteResponse = z.infer<typeof conversationDeleteResponseSchema>;

/** Normalize emails before persistence and lookup. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
