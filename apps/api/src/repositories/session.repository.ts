import type { Session, User } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { PublicUser } from './user.repository.js';

export type SessionWithUser = Session & { user: PublicUser };

export async function createSession(data: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}): Promise<Session> {
  return prisma.session.create({
    data: {
      userId: data.userId,
      tokenHash: data.tokenHash,
      expiresAt: data.expiresAt,
    },
  });
}

export async function findValidSessionByTokenHash(
  tokenHash: string,
  now: Date = new Date(),
): Promise<SessionWithUser | null> {
  return prisma.session.findFirst({
    where: {
      tokenHash,
      expiresAt: { gt: now },
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          createdAt: true,
        },
      },
    },
  });
}

export async function deleteSessionByTokenHash(tokenHash: string): Promise<number> {
  const result = await prisma.session.deleteMany({ where: { tokenHash } });
  return result.count;
}

export async function deleteExpiredSessions(now: Date = new Date()): Promise<number> {
  const result = await prisma.session.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return result.count;
}

export type { User };
