import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

function createAuthLimiter(options: { windowMs: number; max: number; code: string }) {
  return rateLimit({
    windowMs: options.windowMs,
    // Integration tests exercise many auth calls from one IP; keep production limits otherwise.
    max: env.NODE_ENV === 'test' ? 10_000 : options.max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(
        new AppError('Too many authentication attempts. Please try again later.', {
          statusCode: 429,
          code: options.code,
        }),
      );
    },
  });
}

/** Registration: 5 attempts per IP per 15 minutes. */
export const registerRateLimiter = createAuthLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  code: 'REGISTER_RATE_LIMITED',
});

/** Login: 10 attempts per IP per 15 minutes. */
export const loginRateLimiter = createAuthLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  code: 'LOGIN_RATE_LIMITED',
});
