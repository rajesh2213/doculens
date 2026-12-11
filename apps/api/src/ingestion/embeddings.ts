import OpenAI from 'openai';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export type EmbeddingClient = {
  embedTexts(texts: string[]): Promise<number[][]>;
};

export function isEmbeddingConfigured(): boolean {
  return Boolean(env.OPENAI_API_KEY.trim());
}

export function createOpenAIEmbeddingClient(options?: {
  apiKey?: string;
  model?: string;
  dimensions?: number;
  batchSize?: number;
}): EmbeddingClient {
  const apiKey = (options?.apiKey ?? env.OPENAI_API_KEY).trim();
  const model = options?.model ?? env.OPENAI_EMBEDDING_MODEL;
  const dimensions = options?.dimensions ?? env.OPENAI_EMBEDDING_DIMENSIONS;
  const batchSize = options?.batchSize ?? env.OPENAI_EMBEDDING_BATCH_SIZE;

  if (!apiKey) {
    throw new AppError('Embedding provider is not configured.', {
      statusCode: 503,
      code: 'EMBEDDING_UNAVAILABLE',
    });
  }

  const client = new OpenAI({ apiKey });

  return {
    async embedTexts(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) {
        return [];
      }

      const vectors: number[][] = [];

      for (let offset = 0; offset < texts.length; offset += batchSize) {
        const batch = texts.slice(offset, offset + batchSize);
        let response;
        try {
          response = await client.embeddings.create({
            model,
            input: batch,
            dimensions,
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
          throw new AppError('Embedding provider request failed.', {
            statusCode: retryable ? 503 : 502,
            code: retryable ? 'EMBEDDING_TRANSIENT' : 'EMBEDDING_FAILED',
            cause: error,
          });
        }

        if (response.data.length !== batch.length) {
          throw new AppError('Embedding provider returned unexpected result count.', {
            statusCode: 502,
            code: 'EMBEDDING_INVALID_RESPONSE',
          });
        }

        const ordered = [...response.data].sort((a, b) => a.index - b.index);
        for (const row of ordered) {
          if (row.embedding.length !== dimensions) {
            throw new AppError('Embedding vector dimension mismatch.', {
              statusCode: 502,
              code: 'EMBEDDING_DIMENSION_MISMATCH',
              details: {
                expected: dimensions,
                actual: row.embedding.length,
              },
            });
          }
          vectors.push(row.embedding);
        }
      }

      return vectors;
    },
  };
}

let cachedClient: EmbeddingClient | null | undefined;

export function getEmbeddingClient(): EmbeddingClient | null {
  if (cachedClient !== undefined) {
    return cachedClient;
  }
  if (!isEmbeddingConfigured()) {
    cachedClient = null;
    return null;
  }
  cachedClient = createOpenAIEmbeddingClient();
  return cachedClient;
}

export function requireEmbeddingClient(): EmbeddingClient {
  const client = getEmbeddingClient();
  if (!client) {
    throw new AppError('Embedding provider is not configured.', {
      statusCode: 503,
      code: 'EMBEDDING_UNAVAILABLE',
    });
  }
  return client;
}

/** Test helper. */
export function setEmbeddingClientForTests(client: EmbeddingClient | null): void {
  cachedClient = client;
}
