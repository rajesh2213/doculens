'use client';

import Link from 'next/link';
import type { CitationDto, MessageDto } from '@doculens/shared';

function renderWithCitations(content: string, citations: CitationDto[] | null | undefined) {
  if (!citations || citations.length === 0) {
    return content;
  }
  const byIndex = new Map(citations.map((c) => [c.index, c]));
  const parts: Array<string | { citation: CitationDto }> = [];
  const regex = /\[(\d+)\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match.index > last) {
      parts.push(content.slice(last, match.index));
    }
    const index = Number(match[1]);
    const citation = byIndex.get(index);
    if (citation) {
      parts.push({ citation });
    } else {
      parts.push(match[0]);
    }
    last = match.index + match[0].length;
  }
  if (last < content.length) {
    parts.push(content.slice(last));
  }
  return parts;
}

export function ChatMessages(props: {
  messages: MessageDto[];
  insufficientBanner?: boolean;
}) {
  if (props.messages.length === 0) {
    return (
      <div className="chat-empty" role="status">
        <p className="chat-empty-title">Ask your documents</p>
        <p className="chat-empty-copy">
          Try “What are the key deadlines?” or “Summarize the warranty terms.”
        </p>
      </div>
    );
  }

  return (
    <div className="chat-thread" aria-live="polite">
      {props.messages.map((message) => {
        const rendered = renderWithCitations(message.content, message.citations);
        return (
          <article
            key={message.id}
            className="chat-bubble"
            data-role={message.role.toLowerCase()}
          >
            <p className="chat-role">{message.role === 'USER' ? 'You' : 'DocuLens'}</p>
            <div className="chat-content">
              {typeof rendered === 'string'
                ? rendered
                : rendered.map((part, i) =>
                    typeof part === 'string' ? (
                      <span key={i}>{part}</span>
                    ) : (
                      <Link
                        key={i}
                        className="citation-chip"
                        href={`/documents/${part.citation.documentId}?page=${part.citation.pageNumber}&versionId=${part.citation.versionId}`}
                        title={`${part.citation.documentName} · p.${part.citation.pageNumber}`}
                      >
                        [{part.citation.index}]
                      </Link>
                    ),
                  )}
            </div>
            {message.role === 'ASSISTANT' &&
            message.citations &&
            message.citations.length > 0 ? (
              <ul className="citation-list">
                {message.citations.map((citation) => (
                  <li key={`${citation.chunkId}-${citation.index}`}>
                    <Link
                      href={`/documents/${citation.documentId}?page=${citation.pageNumber}&versionId=${citation.versionId}`}
                    >
                      [{citation.index}] {citation.documentName} · page {citation.pageNumber}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </article>
        );
      })}
      {props.insufficientBanner ? (
        <p className="chat-note" role="status">
          Not enough evidence was retrieved for a confident answer.
        </p>
      ) : null}
    </div>
  );
}
