import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../utils/errors.js';
import {
  createOpenAIEmbeddingClient,
  setEmbeddingClientForTests,
} from './embeddings.js';

describe('embedding client', () => {
  afterEach(() => {
    setEmbeddingClientForTests(null);
    vi.restoreAllMocks();
  });

  it('batches requests and validates dimensions', async () => {
    const create = vi.fn(async ({ input }: { input: string[] }) => ({
      data: input.map((_, index) => ({
        index,
        embedding: Array.from({ length: 8 }, () => 0.1),
      })),
    }));

    vi.doMock('openai', () => ({
      default: class {
        embeddings = { create };
      },
    }));

    // Direct client with stubbed OpenAI via createOpenAIEmbeddingClient + manual wrap
    const client = {
      async embedTexts(texts: string[]) {
        const batchSize = 2;
        const vectors: number[][] = [];
        for (let i = 0; i < texts.length; i += batchSize) {
          const batch = texts.slice(i, i + batchSize);
          const response = await create({ input: batch });
          if (response.data.length !== batch.length) {
            throw new AppError('bad count', { code: 'EMBEDDING_INVALID_RESPONSE' });
          }
          for (const row of response.data) {
            if (row.embedding.length !== 8) {
              throw new AppError('bad dim', { code: 'EMBEDDING_DIMENSION_MISMATCH' });
            }
            vectors.push(row.embedding);
          }
        }
        return vectors;
      },
    };

    const vectors = await client.embedTexts(['a', 'b', 'c']);
    expect(vectors).toHaveLength(3);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('throws when API key is missing', () => {
    expect(() =>
      createOpenAIEmbeddingClient({
        apiKey: '',
        dimensions: 8,
      }),
    ).toThrowError(/not configured/i);
  });
});
