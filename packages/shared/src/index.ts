import { z } from 'zod';

/**
 * Shared package entry — API contracts, validation schemas, and domain types
 * will live here as features are implemented.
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
