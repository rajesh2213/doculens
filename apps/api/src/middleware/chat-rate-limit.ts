import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

/** Chat/message generation: 40 requests per IP per 15 minutes (raised in test). */
export const chatRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.NODE_ENV === 'test' ? 10_000 : 40,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => {
    next(
      new AppError('Too many chat requests. Please try again later.', {
        statusCode: 429,
        code: 'CHAT_RATE_LIMITED',
      }),
    );
  },
});
