import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { clearSessionCookie } from '../lib/cookies.js';
import { getUserForSessionToken } from '../services/auth.service.js';
import { AppError } from '../utils/errors.js';

export async function loadSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = req.cookies?.[env.SESSION_COOKIE_NAME] as string | undefined;
    const session = await getUserForSessionToken(token);

    if (session) {
      req.user = session.user;
      req.sessionId = session.sessionId;
    } else if (token) {
      // Stale or expired cookie — clear it so the browser drops the dead token.
      clearSessionCookie(res);
    }

    next();
  } catch (error) {
    next(error);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(
      new AppError('Authentication required.', {
        statusCode: 401,
        code: 'UNAUTHENTICATED',
      }),
    );
    return;
  }

  next();
}
