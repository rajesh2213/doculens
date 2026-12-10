import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

/** Explicit test-only header; never honored outside NODE_ENV=test. */
export const TEST_CLIENT_HEADER = 'x-doculens-test-client';
export const TEST_CLIENT_TRUSTED_VALUE = '1';

function isTrustedTestClient(req: Request): boolean {
  return (
    env.NODE_ENV === 'test' && req.get(TEST_CLIENT_HEADER) === TEST_CLIENT_TRUSTED_VALUE
  );
}

function rejectInvalidOrigin(next: NextFunction): void {
  next(
    new AppError('Invalid request origin.', {
      statusCode: 403,
      code: 'INVALID_ORIGIN',
    }),
  );
}

/**
 * Exact Origin matching for browser cookie-authenticated mutations.
 * SameSite=Lax is not sufficient on localhost (cross-port is still same-site).
 *
 * Rules:
 * - Origin, when present, must equal WEB_URL exactly (no substring match).
 * - "null" and other unexpected Origin values are rejected.
 * - If Origin is absent, Referer may be used: its origin must equal WEB_URL.
 * - Missing both Origin and Referer is rejected, except for the explicit
 *   test-only trusted client header (NODE_ENV=test only).
 *
 * Trusted non-browser clients in production should use a separate auth
 * mechanism (not cookie CSRF exemptions). Tests opt in via
 * X-Doculens-Test-Client: 1.
 */
export function requireExactOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (isTrustedTestClient(req)) {
    next();
    return;
  }

  const originHeader = req.get('origin');
  const referer = req.get('referer');

  if (originHeader !== undefined && originHeader !== '') {
    // Browsers may send the literal string "null" for sandboxed/opaque origins.
    if (originHeader === 'null' || originHeader !== env.WEB_URL) {
      rejectInvalidOrigin(next);
      return;
    }
    next();
    return;
  }

  if (referer) {
    try {
      const refererOrigin = new URL(referer).origin;
      if (refererOrigin !== env.WEB_URL) {
        rejectInvalidOrigin(next);
        return;
      }
      next();
      return;
    } catch {
      rejectInvalidOrigin(next);
      return;
    }
  }

  rejectInvalidOrigin(next);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Apply Origin checks to mutating HTTP methods only.
 * Mount once on the API router so future POST/PUT/PATCH/DELETE routes inherit it.
 */
export function requireOriginForMutations(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  requireExactOrigin(req, res, next);
}
