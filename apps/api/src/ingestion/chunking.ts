import type { ExtractedPage } from './pdf-extract.js';

export type ChunkDraft = {
  chunkIndex: number;
  pageNumber: number;
  content: string;
  /** Approximate size metric: ceil(chars / 4). Documented trade-off vs tokenizer. */
  tokenCount: number;
};

export type ChunkingOptions = {
  chunkSizeChars: number;
  overlapChars: number;
};

function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Page-contained character chunking with overlap.
 * Trade-off: character boundaries approximate tokens (~4 chars/token) without a
 * tokenizer dependency; citations stay reliable because chunks never cross pages.
 */
export function chunkExtractedPages(
  pages: readonly ExtractedPage[],
  options: ChunkingOptions,
): ChunkDraft[] {
  const chunkSize = Math.max(1, options.chunkSizeChars);
  const overlap = Math.min(Math.max(0, options.overlapChars), chunkSize - 1);
  const drafts: ChunkDraft[] = [];
  let chunkIndex = 0;

  for (const page of pages) {
    const text = page.text.trim();
    if (!text) {
      continue;
    }

    if (text.length <= chunkSize) {
      drafts.push({
        chunkIndex,
        pageNumber: page.pageNumber,
        content: text,
        tokenCount: estimateTokenCount(text),
      });
      chunkIndex += 1;
      continue;
    }

    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + chunkSize, text.length);
      if (end < text.length) {
        const slice = text.slice(start, end);
        const lastSpace = slice.lastIndexOf(' ');
        if (lastSpace > Math.floor(chunkSize * 0.4)) {
          end = start + lastSpace;
        }
      }

      const content = text.slice(start, end).trim();
      if (content) {
        drafts.push({
          chunkIndex,
          pageNumber: page.pageNumber,
          content,
          tokenCount: estimateTokenCount(content),
        });
        chunkIndex += 1;
      }

      if (end >= text.length) {
        break;
      }
      const nextStart = Math.max(0, end - overlap);
      start = nextStart <= start ? end : nextStart;
    }
  }

  return drafts;
}
