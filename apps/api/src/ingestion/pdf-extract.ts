import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { AppError } from '../utils/errors.js';

export type ExtractedPage = {
  pageNumber: number;
  text: string;
};

export type ExtractedPdf = {
  pageCount: number;
  pages: ExtractedPage[];
};

/**
 * Normalize whitespace while preserving paragraph breaks.
 * Does not log or return raw binary PDF contents.
 */
export function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

/**
 * Extract page-scoped text from a private PDF buffer using pdf.js.
 * OCR is out of scope — image-only PDFs fail with NO_EXTRACTABLE_TEXT.
 */
export async function extractPdfPages(pdfBytes: Buffer): Promise<ExtractedPdf> {
  if (pdfBytes.length === 0) {
    throw new AppError('PDF is empty.', {
      statusCode: 422,
      code: 'NO_EXTRACTABLE_TEXT',
    });
  }

  let pdf;
  try {
    const loadingTask = getDocument({
      data: new Uint8Array(pdfBytes),
      useSystemFonts: true,
      // Node ingestion: avoid browser worker fetch paths.
      useWorkerFetch: false,
      isOffscreenCanvasSupported: false,
    });
    pdf = await loadingTask.promise;
  } catch (error) {
    throw new AppError('PDF could not be parsed for text extraction.', {
      statusCode: 422,
      code: 'PDF_PARSE_FAILED',
      cause: error,
    });
  }

  const pages: ExtractedPage[] = [];
  let usableChars = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const raw = textContent.items
        .map((item) => ('str' in item ? String(item.str) : ''))
        .join(' ');
      const text = normalizeExtractedText(raw);
      pages.push({ pageNumber, text });
      usableChars += text.replace(/\s+/g, '').length;
    }
  } finally {
    try {
      await pdf.cleanup();
    } catch {
      // Best-effort PDF document teardown.
    }
  }

  if (usableChars === 0) {
    throw new AppError(
      'No usable text could be extracted from this PDF. Scanned or image-only PDFs are not supported (OCR is out of scope).',
      {
        statusCode: 422,
        code: 'NO_EXTRACTABLE_TEXT',
      },
    );
  }

  return {
    pageCount: pages.length,
    pages,
  };
}
