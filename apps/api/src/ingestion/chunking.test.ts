import { describe, expect, it } from 'vitest';
import { chunkExtractedPages } from './chunking.js';

describe('chunkExtractedPages', () => {
  it('preserves page provenance and deterministic ordering', () => {
    const chunks = chunkExtractedPages(
      [
        { pageNumber: 1, text: 'Alpha paragraph on page one.' },
        { pageNumber: 2, text: 'Beta paragraph on page two.' },
      ],
      { chunkSizeChars: 1200, overlapChars: 200 },
    );

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({ chunkIndex: 0, pageNumber: 1 });
    expect(chunks[1]).toMatchObject({ chunkIndex: 1, pageNumber: 2 });
  });

  it('skips empty pages and whitespace-only text', () => {
    const chunks = chunkExtractedPages(
      [
        { pageNumber: 1, text: '   ' },
        { pageNumber: 2, text: 'Keep me' },
        { pageNumber: 3, text: '' },
      ],
      { chunkSizeChars: 100, overlapChars: 10 },
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.pageNumber).toBe(2);
  });

  it('splits long pages into overlapping chunks without crossing pages', () => {
    const long = 'word '.repeat(400).trim();
    const chunks = chunkExtractedPages([{ pageNumber: 4, text: long }], {
      chunkSizeChars: 120,
      overlapChars: 30,
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.pageNumber === 4)).toBe(true);
    expect(chunks.every((c) => c.content.trim().length > 0)).toBe(true);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i));
  });
});
