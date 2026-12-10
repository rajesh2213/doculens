import { normalizeEmail } from '@doculens/shared';
import { SESSION_TTL_MS } from '../config/env.js';
import { getDummyPasswordHash, hashPassword, verifyPassword } from '../lib/password.js';
import { generateSessionToken, hashSessionToken } from '../lib/session-token.js';
import * as sessionRepository from '../repositories/session.repository.js';
import * as userRepository from '../repositories/user.repository.js';
import type { PublicUser } from '../repositories/user.repository.js';
import { AppError } from '../utils/errors.js';

export type AuthResult = {
  user: PublicUser;
  sessionToken: string;
  expiresAt: Date;
};

export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';
export const INVALID_CREDENTIALS_CODE = 'INVALID_CREDENTIALS';

export async function registerUser(input: {
  email: string;
  password: string;
  name?: string;
}): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);

  let user: PublicUser;
  try {
    user = await userRepository.createUser({
      email,
      passwordHash,
      name: input.name?.trim() || null,
    });
  } catch (error) {
    if (userRepository.isUniqueConstraintError(error)) {
      throw new AppError('An account with this email already exists.', {
        statusCode: 409,
        code: 'EMAIL_TAKEN',
      });
    }
    throw error;
  }

  return createSessionForUser(user);
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const user = await userRepository.findUserByEmail(email);

  if (!user) {
    // Match Argon2 cost of the known-user path to reduce email enumeration via timing.
    await verifyPassword(await getDummyPasswordHash(), input.password);
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, {
      statusCode: 401,
      code: INVALID_CREDENTIALS_CODE,
    });
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) {
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, {
      statusCode: 401,
      code: INVALID_CREDENTIALS_CODE,
    });
  }

  return createSessionForUser({
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
  });
}

export async function logoutBySessionToken(sessionToken: string | undefined): Promise<void> {
  if (!sessionToken) {
    return;
  }

  const tokenHash = hashSessionToken(sessionToken);
  await sessionRepository.deleteSessionByTokenHash(tokenHash);
}

export async function getUserForSessionToken(
  sessionToken: string | undefined,
): Promise<{ user: PublicUser; sessionId: string } | null> {
  if (!sessionToken) {
    return null;
  }

  const tokenHash = hashSessionToken(sessionToken);
  const session = await sessionRepository.findValidSessionByTokenHash(tokenHash);

  if (!session) {
    return null;
  }

  return {
    user: session.user,
    sessionId: session.id,
  };
}

async function createSessionForUser(user: PublicUser): Promise<AuthResult> {
  const sessionToken = generateSessionToken();
  const tokenHash = hashSessionToken(sessionToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await sessionRepository.createSession({
    userId: user.id,
    tokenHash,
    expiresAt,
  });

  return { user, sessionToken, expiresAt };
}

export function toUserDto(user: PublicUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt.toISOString(),
  };
}
