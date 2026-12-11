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

describe('finalizeValidatedAnswer (grounding)', () => {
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
  ]);

  const insufficient = buildInsufficientEvidenceAnswer();

  it('rejects a non-empty answer with empty citation IDs', () => {
    const valid = validateCitationIds([], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue was 42 million USD.',
        citationIds: [],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(insufficient.answer);
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('rejects a non-empty answer with only fabricated citation IDs', () => {
    const valid = validateCitationIds([99, 98], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue was 42 million USD.',
        citationIds: [99, 98],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(valid).toEqual([]);
    expect(finalized.answer).toBe(insufficient.answer);
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('rejects answers that only have invalid citation markers after stripping', () => {
    const valid = validateCitationIds([99], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue grew [99] last year.',
        citationIds: [99],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(insufficient.answer);
    expect(finalized.answer).not.toContain('[99]');
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('keeps a valid answer with valid citation IDs', () => {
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

  it('returns the standard insufficient-evidence response when the model admits it', () => {
    const valid = validateCitationIds([], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'I am not sure based on the documents.',
        citationIds: [],
        insufficientEvidence: true,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(insufficient.answer);
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });

  it('keeps only mixed valid citation IDs and drops fabricated ones', () => {
    const valid = validateCitationIds([1, 99, 2], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: 'Revenue was strong [1] and risk rose [2][99].',
        citationIds: [1, 99, 2],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(valid.map((s) => s.citationIndex)).toEqual([1, 2]);
    expect(finalized.answer).toBe('Revenue was strong [1] and risk rose [2].');
    expect(finalized.answer).not.toContain('[99]');
    expect(finalized.citations.map((s) => s.citationIndex)).toEqual([1, 2]);
    expect(finalized.insufficientEvidence).toBe(false);
  });

  it('never restores unvalidated markers when the answer collapses to empty', () => {
    const valid = validateCitationIds([99, 98], sources);
    const finalized = finalizeValidatedAnswer({
      modelAnswer: {
        answer: '[99][98]',
        citationIds: [99, 98],
        insufficientEvidence: false,
      },
      validSources: valid,
    });

    expect(finalized.answer).toBe(insufficient.answer);
    expect(finalized.answer).not.toMatch(/\[\d+\]/);
    expect(finalized.citations).toEqual([]);
    expect(finalized.insufficientEvidence).toBe(true);
  });
});
