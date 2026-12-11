import { describe, expect, it } from 'vitest';
import { validatePdfFileClient, MAX_CLIENT_UPLOAD_BYTES } from './api';

describe('validatePdfFileClient', () => {
  it('accepts a plausible PDF under the size limit', () => {
    const file = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
    expect(validatePdfFileClient(file)).toBeNull();
  });

  it('rejects empty files', () => {
    const file = new File([], 'empty.pdf', { type: 'application/pdf' });
    expect(validatePdfFileClient(file)).toMatch(/non-empty/i);
  });

  it('rejects oversized files', () => {
    const file = new File([new Uint8Array(MAX_CLIENT_UPLOAD_BYTES + 1)], 'big.pdf', {
      type: 'application/pdf',
    });
    expect(validatePdfFileClient(file)).toMatch(/20 MB/i);
  });

  it('rejects non-PDF filenames without a PDF MIME type', () => {
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    expect(validatePdfFileClient(file)).toMatch(/Only PDF/i);
  });
});
