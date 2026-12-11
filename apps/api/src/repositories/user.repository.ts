import type { Prisma, User } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export type PublicUser = Pick<User, 'id' | 'email' | 'name' | 'createdAt'>;

export async function createUser(data: {
  email: string;
  passwordHash: string;
  name?: string | null;
}): Promise<PublicUser> {
  return prisma.user.create({
    data: {
      email: data.email,
      passwordHash: data.passwordHash,
      name: data.name ?? null,
    },
    select: {
      id: true,
      email: true,
      name: true,
      createdAt: true,
    },
  });
}

export async function findUserByEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email } });
}

export async function findUserById(id: string): Promise<PublicUser | null> {
  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      name: true,
      createdAt: true,
    },
  });
}

export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as Prisma.PrismaClientKnownRequestError).code === 'P2002'
  );
}

/**
 * Delete a user safely when documents hold activeVersionId.
 * Snapshots storage keys into the cleanup outbox before cascading DB deletion.
 */
export async function deleteUserById(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!user) {
      return;
    }

    const versions = await tx.documentVersion.findMany({
      where: {
        document: { userId },
        storageKey: { not: null },
      },
      select: {
        id: true,
        storageKey: true,
        documentId: true,
      },
    });

    const jobs = versions
      .filter((version) => typeof version.storageKey === 'string' && version.storageKey.length > 0)
      .map((version) => ({
        storageKey: version.storageKey as string,
        documentId: version.documentId,
        versionId: version.id,
        reason: 'USER_DELETED' as const,
        status: 'PENDING' as const,
      }));

    if (jobs.length > 0) {
      await tx.storageCleanupJob.createMany({ data: jobs });
    }

    await tx.document.updateMany({
      where: { userId },
      data: { activeVersionId: null },
    });

    await tx.user.delete({
      where: { id: userId },
    });
  });
}
