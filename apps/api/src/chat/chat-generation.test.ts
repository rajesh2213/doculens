import { describe, expect, it } from 'vitest';
import {
  buildInsufficientEvidenceAnswer,
  finalizeValidatedAnswer,
  mapHitsToCitationSources,
  validateCitationIds,
  type CitationSource,
} from './chat-generation.js';
import type { RetrievalHit } from '../services/retrieval.service.js';

describe('citation validation', () => {
  const hits: RetrievalHit[] = [
    {
      id: 'chunk-a',
      documentId: 'doc-1',
      versionId: 'ver-1',
      chunkIndex: 0,
      pageNumber: 2,
      content: 'Alpha evidence about revenue.',
      documentName: 'Report A',
      distance: 0.1,
    },
    {
      id: 'chunk-b',
      documentId: 'doc-2',
      versionId: 'ver-2',
      chunkIndex: 1,
      pageNumber: 5,
      content: 'Beta evidence about risk.',
      documentName: 'Report B',
      distance: 0.2,
    },
  ];

  it('maps hits to stable server-controlled citation indexes', () => {
    const sources = mapHitsToCitationSources(hits);
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({
      citationIndex: 1,
      chunkId: 'chunk-a',
      pageNumber: 2,
      documentId: 'doc-1',
    });
    expect(sources[1]?.citationIndex).toBe(2);
  });

  it('drops fabricated citation ids and keeps only mapped sources', () => {
    const sources = mapHitsToCitationSources(hits);
    const valid = validateCitationIds([1, 99, 2, 1, -1], sources);
    expect(valid.map((s) => s.citationIndex)).toEqual([1, 2]);
    expect(valid.every((s) => s.documentId === 'doc-1' || s.documentId === 'doc-2')).toBe(
      true,
    );
  });

  it('never invents document metadata for unknown indexes', () => {
    const sources: CitationSource[] = mapHitsToCitationSources(hits);
    expect(validateCitationIds([42], sources)).toEqual([]);
  });
});

describe('finalizeValidatedAnswer (F3)', () => {
  const sources = mapHitsToCitationSources([
    {
      id: 'chunk-a',
      documentId: 'doc-1',
      versionId: 'ver-1',
      chunkIndex: 0,
      pageNumber: 2,
      content: 'Alpha evidence about revenue.',
      documentName: 'Report A',
      distance: 0.1,
    },
  ]);

  it('uses insufficient-evidence template when the model returns only invalid markers', () => {
    const valid = validateCitationIds([99, 98], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: '[99][98]',
        citationIds: [99, 98],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(buildInsufficientEvidenceAnswer().answer);
    expect(finalized.answer).not.toMatch(/\[\d+\]/);
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('uses insufficient-evidence template for whitespace plus invalid markers', () => {
    const valid = validateCitationIds([99], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: '   [99]  \n',
        citationIds: [99],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(buildInsufficientEvidenceAnswer().answer);
    expect(finalized.answer).not.toContain('[99]');
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('strips invalid markers from mixed prose without restoring them', () => {
    const valid = validateCitationIds([99], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue grew [99] last year.',
        citationIds: [99],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe('Revenue grew last year.');
    expect(finalized.answer).not.toContain('[99]');
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(false);
  });

  it('keeps valid citation markers and metadata', () => {
    const valid = validateCitationIds([1], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue was 42 million USD [1].',
        citationIds: [1],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe('Revenue was 42 million USD [1].');
    expect(finalized.citations).toHaveLength(1);
    expect(finalized.citations[0]?.citationIndex).toBe(1);
    expect(finalized.insufficientEvidence).toBe(false);
  });
});
