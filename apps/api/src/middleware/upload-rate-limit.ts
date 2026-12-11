import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

/** Upload/replacement: 30 attempts per IP per 15 minutes (raised in test). */
export const uploadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.NODE_ENV === 'test' ? 10_000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => {
    next(
      new AppError('Too many upload attempts. Please try again later.', {
        statusCode: 429,
        code: 'UPLOAD_RATE_LIMITED',
      }),
    );
  },
});
