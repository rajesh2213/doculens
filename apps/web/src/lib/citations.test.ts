import { describe, expect, it } from 'vitest';
import type { CitationDto } from '@doculens/shared';

function renderParts(content: string, citations: CitationDto[]) {
  const byIndex = new Map(citations.map((c) => [c.index, c]));
  const parts: Array<string | CitationDto> = [];
  const regex = /\[(\d+)\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match.index > last) parts.push(content.slice(last, match.index));
    const citation = byIndex.get(Number(match[1]));
    if (citation) parts.push(citation);
    else parts.push(match[0]);
    last = match.index + match[0].length;
  }
  if (last < content.length) parts.push(content.slice(last));
  return parts;
}

describe('citation rendering helpers', () => {
  it('turns valid indexes into citation objects and leaves unknown markers as text', () => {
    const citations: CitationDto[] = [
      {
        index: 1,
        documentId: 'd1',
        documentName: 'Doc',
        versionId: 'v1',
        chunkId: 'c1',
        pageNumber: 2,
      },
    ];
    const parts = renderParts('See [1] and [9].', citations);
    expect(parts[1]).toMatchObject({ index: 1, pageNumber: 2 });
    expect(parts).toContain('[9]');
  });
});
