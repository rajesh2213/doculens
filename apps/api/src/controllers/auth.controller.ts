import type { NextFunction, Request, Response } from 'express';
import type { LoginRequest, RegisterRequest } from '@doculens/shared';
import { env } from '../config/env.js';
import { clearSessionCookie, setSessionCookie } from '../lib/cookies.js';
import * as authService from '../services/auth.service.js';

export async function register(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = req.body as RegisterRequest;
    const result = await authService.registerUser(body);
    setSessionCookie(res, result.sessionToken);
    res.status(201).json({ user: authService.toUserDto(result.user) });
  } catch (error) {
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = req.body as LoginRequest;
    const result = await authService.loginUser(body);
    setSessionCookie(res, result.sessionToken);
    res.status(200).json({ user: authService.toUserDto(result.user) });
  } catch (error) {
    next(error);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = req.cookies?.[env.SESSION_COOKIE_NAME] as string | undefined;
    await authService.logoutBySessionToken(token);
    clearSessionCookie(res);
    res.status(200).json({ ok: true });
  } catch (error) {
    next(error);
  }
}

export async function me(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Authentication required.',
        },
      });
      return;
    }

    res.status(200).json({ user: authService.toUserDto(req.user) });
  } catch (error) {
    next(error);
  }
}
