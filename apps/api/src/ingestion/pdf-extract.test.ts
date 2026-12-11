import { describe, expect, it } from 'vitest';
import { extractPdfPages, normalizeExtractedText } from './pdf-extract.js';

/** Minimal one-page PDF containing the word Hello. */
function buildHelloPdf(): Buffer {
  const content = 'BT /F1 24 Tf 100 100 Td (Hello World) Tj ET';
  const objects = [
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources<< /Font<< /F1 5 0 R >> >> >>endobj\n',
    `4 0 obj<< /Length ${content.length} >>stream\n${content}\nendstream\nendobj\n`,
    '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n',
  ];

  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

function buildEmptyPagePdf(): Buffer {
  const content = 'BT /F1 12 Tf 10 10 Td () Tj ET';
  const objects = [
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources<< /Font<< /F1 5 0 R >> >> >>endobj\n',
    `4 0 obj<< /Length ${content.length} >>stream\n${content}\nendstream\nendobj\n`,
    '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

describe('pdf extraction', () => {
  it('normalizes whitespace without destroying paragraph breaks', () => {
    expect(normalizeExtractedText('A\n\n\nB   C')).toBe('A\n\nB C');
  });

  it('extracts page-numbered text from a simple PDF', async () => {
    const result = await extractPdfPages(buildHelloPdf());
    expect(result.pageCount).toBe(1);
    expect(result.pages[0]?.pageNumber).toBe(1);
    expect(result.pages[0]?.text.toLowerCase()).toContain('hello');
  });

  it('fails clearly when no usable text is present', async () => {
    await expect(extractPdfPages(buildEmptyPagePdf())).rejects.toMatchObject({
      code: 'NO_EXTRACTABLE_TEXT',
    });
  });

  it('fails on empty buffers', async () => {
    await expect(extractPdfPages(Buffer.alloc(0))).rejects.toMatchObject({
      code: 'NO_EXTRACTABLE_TEXT',
    });
  });
});
