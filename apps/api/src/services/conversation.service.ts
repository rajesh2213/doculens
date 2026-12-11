import type { Conversation, Message } from '@prisma/client';
import type { CitationDto, ConversationDto, MessageDto } from '@doculens/shared';
import {
  buildInsufficientEvidenceAnswer,
  finalizeValidatedAnswer,
  mapHitsToCitationSources,
  requireChatClient,
  validateCitationIds,
  type CitationSource,
} from '../chat/chat-generation.js';
import { prisma } from '../lib/prisma.js';
import * as conversationRepository from '../repositories/conversation.repository.js';
import type {
  CitationRecord,
  SourceSnapshotRecord,
} from '../repositories/conversation.repository.js';
import {
  assertSourceSnapshotFresh,
  retrieveRelevantChunks,
} from './retrieval.service.js';
import { AppError } from '../utils/errors.js';

function toMessageDto(message: Message): MessageDto {
  const citations = normalizeCitations(message.citations);
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role,
    content: message.content,
    citations,
    createdAt: message.createdAt.toISOString(),
  };
}

function normalizeCitations(value: unknown): CitationDto[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return null;
  const out: CitationDto[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.index !== 'number' ||
      typeof row.documentId !== 'string' ||
      typeof row.documentName !== 'string' ||
      typeof row.versionId !== 'string' ||
      typeof row.chunkId !== 'string' ||
      typeof row.pageNumber !== 'number'
    ) {
      continue;
    }
    out.push({
      index: row.index,
      documentId: row.documentId,
      documentName: row.documentName,
      versionId: row.versionId,
      chunkId: row.chunkId,
      pageNumber: row.pageNumber,
      excerpt: typeof row.excerpt === 'string' ? row.excerpt.slice(0, 500) : undefined,
    });
  }
  return out;
}

function toConversationDto(
  conversation: Conversation & { messages?: Message[] },
): ConversationDto {
  return {
    id: conversation.id,
    userId: conversation.userId,
    title: conversation.title,
    documentId: conversation.documentId,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    messages: conversation.messages?.map(toMessageDto),
  };
}

function titleFromQuestion(question: string): string {
  const trimmed = question.trim().replace(/\s+/g, ' ');
  if (trimmed.length <= 80) return trimmed;
  return `${trimmed.slice(0, 77)}…`;
}

function sourcesToCitationRecords(sources: CitationSource[]): CitationRecord[] {
  return sources.map((s) => ({
    index: s.citationIndex,
    documentId: s.documentId,
    documentName: s.documentName,
    versionId: s.versionId,
    chunkId: s.chunkId,
    pageNumber: s.pageNumber,
    excerpt: s.excerpt.slice(0, 400),
  }));
}

export async function createConversation(params: {
  userId: string;
  documentId?: string;
  title?: string;
}) {
  if (params.documentId) {
    const doc = await prisma.document.findFirst({
      where: {
        id: params.documentId,
        userId: params.userId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!doc) {
      throw new AppError('Document not found.', {
        statusCode: 404,
        code: 'DOCUMENT_NOT_FOUND',
      });
    }
  }

  const conversation = await conversationRepository.createConversation({
    userId: params.userId,
    documentId: params.documentId ?? null,
    title: params.title ?? null,
  });

  return toConversationDto(conversation);
}

export async function listConversations(userId: string) {
  const rows = await conversationRepository.listConversationsForUser(userId);
  return rows.map((row) => toConversationDto(row));
}

export async function getConversation(params: {
  userId: string;
  conversationId: string;
}) {
  const conversation = await conversationRepository.getConversationForUser({
    userId: params.userId,
    conversationId: params.conversationId,
    includeMessages: true,
  });
  if (!conversation) {
    throw new AppError('Conversation not found.', {
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
    });
  }
  return toConversationDto(conversation);
}

export async function deleteConversation(params: {
  userId: string;
  conversationId: string;
}): Promise<void> {
  const deleted = await conversationRepository.deleteConversationForUser(params);
  if (!deleted) {
    throw new AppError('Conversation not found.', {
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
    });
  }
}

function throwSourcesStale(reason?: 'DELETED' | 'SUPERSEDED' | 'NOT_READY'): never {
  throw new AppError(
    'Document sources changed while generating an answer. Please retry.',
    {
      statusCode: 409,
      code: 'SOURCES_STALE',
      details: reason ? { reason } : undefined,
    },
  );
}

/**
 * Conversation.documentId is authoritative when set.
 * Request documentIds may only restate that same id; they cannot widen or replace scope.
 */
export function resolveConversationDocumentScope(params: {
  conversationDocumentId: string | null;
  requestDocumentIds?: string[];
}): string[] | undefined {
  if (params.conversationDocumentId) {
    const requested = params.requestDocumentIds ?? [];
    const mismatched = requested.filter((id) => id !== params.conversationDocumentId);
    if (mismatched.length > 0) {
      throw new AppError(
        'This conversation is scoped to a single document and cannot query others.',
        {
          statusCode: 400,
          code: 'CONVERSATION_DOCUMENT_SCOPE',
          details: {
            conversationDocumentId: params.conversationDocumentId,
            rejectedDocumentIds: mismatched,
          },
        },
      );
    }
    return [params.conversationDocumentId];
  }

  if (params.requestDocumentIds && params.requestDocumentIds.length > 0) {
    return params.requestDocumentIds;
  }

  return undefined;
}

/**
 * Retrieve + generate without holding DB locks. Freshness is enforced again
 * inside the persistence transaction.
 */
async function generateAnswerOnce(params: {
  userId: string;
  question: string;
  documentIds?: string[];
}): Promise<{
  answer: string;
  citations: CitationRecord[];
  snapshot: SourceSnapshotRecord[];
  insufficientEvidence: boolean;
}> {
  const { hits, snapshot } = await retrieveRelevantChunks({
    userId: params.userId,
    query: params.question,
    documentIds: params.documentIds,
  });

  if (hits.length === 0) {
    const fallback = buildInsufficientEvidenceAnswer();
    return {
      answer: fallback.answer,
      citations: [],
      snapshot,
      insufficientEvidence: true,
    };
  }

  const sources = mapHitsToCitationSources(hits);
  const client = requireChatClient();
  const modelAnswer = await client.generateGroundedAnswer({
    question: params.question,
    sources,
  });

  const validSources = validateCitationIds(modelAnswer.citationIds, sources);
  const finalized = finalizeValidatedAnswer({
    modelAnswer,
    validSources,
  });

  return {
    answer: finalized.answer,
    citations: sourcesToCitationRecords(finalized.citations),
    snapshot,
    insufficientEvidence: finalized.insufficientEvidence,
  };
}

export async function sendMessage(params: {
  userId: string;
  conversationId: string;
  content: string;
  documentIds?: string[];
}) {
  const conversation = await conversationRepository.getConversationForUser({
    userId: params.userId,
    conversationId: params.conversationId,
  });
  if (!conversation) {
    throw new AppError('Conversation not found.', {
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
    });
  }

  const question = params.content.trim();
  if (!question) {
    throw new AppError('Message content is required.', {
      statusCode: 400,
      code: 'INVALID_MESSAGE',
    });
  }

  const documentIds = resolveConversationDocumentScope({
    conversationDocumentId: conversation.documentId,
    requestDocumentIds: params.documentIds,
  });

  let staleSourcesRetried = false;

  // Bounded retry covers both mid-generation supersession and the final
  // locked persist check. OpenAI work stays outside the DB transaction.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const generated = await generateAnswerOnce({
      userId: params.userId,
      question,
      documentIds,
    });

    const earlyFreshness = await assertSourceSnapshotFresh({
      userId: params.userId,
      snapshot: generated.snapshot,
    });
    if (!earlyFreshness.fresh) {
      if (attempt === 0) {
        staleSourcesRetried = true;
        continue;
      }
      throwSourcesStale(earlyFreshness.reason);
    }

    const persisted = await conversationRepository.appendMessagePair({
      conversationId: conversation.id,
      userId: params.userId,
      userContent: question,
      assistantContent: generated.answer,
      citations: generated.citations.length > 0 ? generated.citations : null,
      sourceSnapshot: generated.snapshot.length > 0 ? generated.snapshot : null,
      titleIfEmpty: titleFromQuestion(question),
    });

    if (persisted.status === 'ok') {
      return {
        conversation: toConversationDto(persisted.conversation),
        userMessage: toMessageDto(persisted.userMessage),
        assistantMessage: toMessageDto(persisted.assistantMessage),
        insufficientEvidence: generated.insufficientEvidence,
        staleSourcesRetried,
      };
    }

    if (persisted.status === 'conversation_not_found') {
      throw new AppError('Conversation not found.', {
        statusCode: 404,
        code: 'CONVERSATION_NOT_FOUND',
      });
    }

    if (attempt === 0) {
      staleSourcesRetried = true;
      continue;
    }

    throwSourcesStale(persisted.reason);
  }

  throwSourcesStale();
}
