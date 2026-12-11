import type { Message, MessageRole, Prisma } from '@prisma/client';
import { Prisma as PrismaNS } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export type CitationRecord = {
  index: number;
  documentId: string;
  documentName: string;
  versionId: string;
  chunkId: string;
  pageNumber: number;
  excerpt?: string;
};

export type SourceSnapshotRecord = {
  documentId: string;
  versionId: string;
};

export type SourceStaleReason = 'DELETED' | 'SUPERSEDED' | 'NOT_READY';

export type AppendMessagePairResult =
  | {
      status: 'ok';
      conversation: Prisma.ConversationGetPayload<{
        include: { messages: true };
      }>;
      userMessage: Message;
      assistantMessage: Message;
    }
  | { status: 'conversation_not_found' }
  | { status: 'sources_stale'; reason: SourceStaleReason };

type LockedDocumentRow = {
  id: string;
  deletedAt: Date | null;
  activeVersionId: string | null;
  ingestionStatus: string | null;
  storageStatus: string | null;
};

/**
 * Re-validate a source snapshot under Document row locks.
 * Locks documents in sorted id order to reduce deadlock risk with activation/deletion.
 */
async function assertSnapshotFreshUnderLocks(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    snapshot: SourceSnapshotRecord[];
  },
): Promise<{ fresh: true } | { fresh: false; reason: SourceStaleReason }> {
  if (params.snapshot.length === 0) {
    return { fresh: true };
  }

  const byDocument = new Map<string, string>();
  for (const entry of params.snapshot) {
    const existing = byDocument.get(entry.documentId);
    if (existing && existing !== entry.versionId) {
      return { fresh: false, reason: 'SUPERSEDED' };
    }
    byDocument.set(entry.documentId, entry.versionId);
  }

  const documentIds = [...byDocument.keys()].sort((a, b) => a.localeCompare(b));

  for (const documentId of documentIds) {
    const expectedVersionId = byDocument.get(documentId);
    if (!expectedVersionId) {
      return { fresh: false, reason: 'SUPERSEDED' };
    }

    const rows = await tx.$queryRaw<LockedDocumentRow[]>`
      SELECT
        d.id,
        d."deletedAt",
        d."activeVersionId",
        v."ingestionStatus",
        v."storageStatus"
      FROM "Document" d
      LEFT JOIN "DocumentVersion" v ON v.id = d."activeVersionId"
      WHERE d.id = ${documentId}
        AND d."userId" = ${params.userId}
      FOR UPDATE OF d
    `;

    const doc = rows[0];
    if (!doc || doc.deletedAt) {
      return { fresh: false, reason: 'DELETED' };
    }
    if (doc.activeVersionId !== expectedVersionId) {
      return { fresh: false, reason: 'SUPERSEDED' };
    }
    if (doc.ingestionStatus !== 'READY' || doc.storageStatus !== 'STORED') {
      return { fresh: false, reason: 'NOT_READY' };
    }
  }

  return { fresh: true };
}

export async function createConversation(params: {
  userId: string;
  documentId?: string | null;
  title?: string | null;
}) {
  return prisma.conversation.create({
    data: {
      userId: params.userId,
      documentId: params.documentId ?? null,
      title: params.title ?? null,
    },
  });
}

export async function listConversationsForUser(userId: string, limit = 50) {
  return prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });
}

export async function getConversationForUser(params: {
  userId: string;
  conversationId: string;
  includeMessages?: boolean;
}) {
  return prisma.conversation.findFirst({
    where: {
      id: params.conversationId,
      userId: params.userId,
    },
    include: params.includeMessages
      ? {
          messages: {
            orderBy: { createdAt: 'asc' },
          },
        }
      : undefined,
  });
}

export async function deleteConversationForUser(params: {
  userId: string;
  conversationId: string;
}): Promise<boolean> {
  const result = await prisma.conversation.deleteMany({
    where: {
      id: params.conversationId,
      userId: params.userId,
    },
  });
  return result.count === 1;
}

/**
 * Persist user + assistant messages atomically after locking and revalidating
 * every document in the source snapshot. Activation/deletion paths that update
 * the same Document rows serialize against this FOR UPDATE lock.
 */
export async function appendMessagePair(params: {
  conversationId: string;
  userId: string;
  userContent: string;
  assistantContent: string;
  citations: CitationRecord[] | null;
  sourceSnapshot: SourceSnapshotRecord[] | null;
  titleIfEmpty?: string | null;
}): Promise<AppendMessagePairResult> {
  return prisma.$transaction(async (tx) => {
    const snapshot = params.sourceSnapshot ?? [];
    const freshness = await assertSnapshotFreshUnderLocks(tx, {
      userId: params.userId,
      snapshot,
    });
    if (!freshness.fresh) {
      return { status: 'sources_stale', reason: freshness.reason };
    }

    const conversation = await tx.conversation.findFirst({
      where: {
        id: params.conversationId,
        userId: params.userId,
      },
    });
    if (!conversation) {
      return { status: 'conversation_not_found' };
    }

    const userMessage = await tx.message.create({
      data: {
        conversationId: params.conversationId,
        role: 'USER' satisfies MessageRole,
        content: params.userContent,
      },
    });

    const assistantMessage = await tx.message.create({
      data: {
        conversationId: params.conversationId,
        role: 'ASSISTANT' satisfies MessageRole,
        content: params.assistantContent,
        citations:
          params.citations === null
            ? PrismaNS.JsonNull
            : (params.citations as Prisma.InputJsonValue),
        sourceSnapshot:
          params.sourceSnapshot === null
            ? PrismaNS.JsonNull
            : (params.sourceSnapshot as Prisma.InputJsonValue),
      },
    });

    const title =
      conversation.title && conversation.title.trim().length > 0
        ? conversation.title
        : (params.titleIfEmpty?.slice(0, 120) ?? conversation.title);

    const updated = await tx.conversation.update({
      where: { id: params.conversationId },
      data: {
        title,
        updatedAt: new Date(),
      },
      include: {
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });

    return {
      status: 'ok',
      conversation: updated,
      userMessage,
      assistantMessage,
    };
  });
}

export type MessageRow = Prisma.MessageGetPayload<object>;
export type ConversationRow = Prisma.ConversationGetPayload<object>;
