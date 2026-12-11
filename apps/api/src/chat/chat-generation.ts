import OpenAI from 'openai';
import { z } from 'zod';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { buildEvidenceBlock, buildUserPrompt, CHAT_SYSTEM_PROMPT } from './chat-prompt.js';
import type { RetrievalHit } from '../services/retrieval.service.js';

const modelAnswerSchema = z.object({
  answer: z.string().min(1).max(env.CHAT_MAX_ANSWER_CHARS),
  citationIds: z.array(z.number().int().positive()).max(20).default([]),
  insufficientEvidence: z.boolean().default(false),
});

export type ModelAnswer = z.infer<typeof modelAnswerSchema>;

export type CitationSource = {
  citationIndex: number;
  chunkId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  pageNumber: number;
  excerpt: string;
};

export type ChatGenerationClient = {
  generateGroundedAnswer(params: {
    question: string;
    sources: CitationSource[];
  }): Promise<ModelAnswer>;
};

let testClient: ChatGenerationClient | null = null;

export function setChatGenerationClientForTests(client: ChatGenerationClient | null): void {
  testClient = client;
}

export function isChatConfigured(): boolean {
  return Boolean(env.OPENAI_API_KEY.trim());
}

export function mapHitsToCitationSources(hits: RetrievalHit[]): CitationSource[] {
  return hits.map((hit, index) => ({
    citationIndex: index + 1,
    chunkId: hit.id,
    documentId: hit.documentId,
    documentName: hit.documentName,
    versionId: hit.versionId,
    pageNumber: hit.pageNumber,
    excerpt: hit.content.slice(0, 400),
  }));
}

/**
 * Validate model citation indexes against the server-controlled source map.
 * Drops unknown ids; never invents document/page metadata.
 */
export function validateCitationIds(
  citationIds: number[],
  sources: CitationSource[],
): CitationSource[] {
  const byIndex = new Map(sources.map((s) => [s.citationIndex, s]));
  const seen = new Set<number>();
  const valid: CitationSource[] = [];
  for (const id of citationIds) {
    if (seen.has(id)) continue;
    const source = byIndex.get(id);
    if (!source) continue;
    seen.add(id);
    valid.push(source);
  }
  return valid;
}

export function createOpenAIChatClient(options?: {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
}): ChatGenerationClient {
  const apiKey = (options?.apiKey ?? env.OPENAI_API_KEY).trim();
  const model = options?.model ?? env.OPENAI_CHAT_MODEL;
  const timeoutMs = options?.timeoutMs ?? env.OPENAI_CHAT_TIMEOUT_MS;

  if (!apiKey) {
    throw new AppError('Chat provider is not configured.', {
      statusCode: 503,
      code: 'CHAT_UNAVAILABLE',
    });
  }

  const client = new OpenAI({ apiKey, timeout: timeoutMs });

  return {
    async generateGroundedAnswer(params) {
      const evidenceBlock = buildEvidenceBlock(
        params.sources.map((s) => ({
          citationIndex: s.citationIndex,
          documentName: s.documentName,
          pageNumber: s.pageNumber,
          content: s.excerpt.length > 0 ? s.excerpt : '(empty)',
        })),
      );

      let completion;
      try {
        completion = await client.chat.completions.create({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: CHAT_SYSTEM_PROMPT },
            {
              role: 'user',
              content: buildUserPrompt({
                question: params.question,
                evidenceBlock,
              }),
            },
          ],
        });
      } catch (error) {
        const status =
          typeof error === 'object' &&
          error !== null &&
          'status' in error &&
          typeof (error as { status: unknown }).status === 'number'
            ? (error as { status: number }).status
            : undefined;
        const retryable = status === 429 || (status !== undefined && status >= 500);
        throw new AppError('Chat provider request failed.', {
          statusCode: retryable ? 503 : 502,
          code: retryable ? 'CHAT_TRANSIENT' : 'CHAT_FAILED',
          cause: error,
        });
      }

      const raw = completion.choices[0]?.message?.content?.trim();
      if (!raw) {
        throw new AppError('Chat provider returned an empty response.', {
          statusCode: 502,
          code: 'CHAT_EMPTY_RESPONSE',
        });
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch (error) {
        throw new AppError('Chat provider returned malformed JSON.', {
          statusCode: 502,
          code: 'CHAT_MALFORMED_OUTPUT',
          cause: error,
        });
      }

      const parsed = modelAnswerSchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new AppError('Chat provider returned an invalid answer schema.', {
          statusCode: 502,
          code: 'CHAT_INVALID_OUTPUT',
          details: parsed.error.flatten(),
        });
      }

      return parsed.data;
    },
  };
}

export function requireChatClient(): ChatGenerationClient {
  if (testClient) {
    return testClient;
  }
  return createOpenAIChatClient();
}

export function buildInsufficientEvidenceAnswer(): ModelAnswer {
  return {
    answer:
      'I could not find enough relevant information in your active documents to answer that question. Try rephrasing, or upload a document that covers this topic.',
    citationIds: [],
    insufficientEvidence: true,
  };
}

/**
 * Drop invalid `[n]` markers from model text. Never invents citation metadata.
 */
export function rewriteAnswerWithValidatedCitations(
  answer: string,
  validSources: CitationSource[],
): string {
  const valid = new Set(validSources.map((s) => s.citationIndex));
  return answer
    .replace(/\[(\d+)\]/g, (full, raw: string) => {
      const n = Number(raw);
      return valid.has(n) ? full : '';
    })
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * Finalize model output after citation allowlisting.
 * Grounded factual answers require at least one server-approved citation.
 * Never restores the original unvalidated answer text after stripping.
 * Does not fabricate citations to pass validation.
 */
export function finalizeValidatedAnswer(params: {
  modelAnswer: ModelAnswer;
  validSources: CitationSource[];
}): {
  answer: string;
  citations: CitationSource[];
  insufficientEvidence: boolean;
} {
  const rewritten = rewriteAnswerWithValidatedCitations(
    params.modelAnswer.answer,
    params.validSources,
  );

  const hasValidCitations = params.validSources.length > 0;
  const grounded =
    hasValidCitations &&
    rewritten.length > 0 &&
    !params.modelAnswer.insufficientEvidence;

  if (grounded) {
    return {
      answer: rewritten,
      citations: params.validSources,
      insufficientEvidence: false,
    };
  }

  const fallback = buildInsufficientEvidenceAnswer();
  return {
    answer: fallback.answer,
    citations: [],
    insufficientEvidence: true,
  };
}
