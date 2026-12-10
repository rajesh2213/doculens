import { loginRequestSchema, registerRequestSchema } from '@doculens/shared';
import { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';
import { loginRateLimiter, registerRateLimiter } from '../middleware/auth-rate-limit.js';
import { requireAuth } from '../middleware/auth.js';
import { validateRequest } from '../middleware/validate.js';

export const authRouter = Router();

// Origin checks for mutations are applied globally via requireOriginForMutations.
authRouter.post(
  '/register',
  registerRateLimiter,
  validateRequest(registerRequestSchema),
  authController.register,
);

authRouter.post(
  '/login',
  loginRateLimiter,
  validateRequest(loginRequestSchema),
  authController.login,
);

authRouter.post('/logout', authController.logout);

authRouter.get('/me', requireAuth, authController.me);
