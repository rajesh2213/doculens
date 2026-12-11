'use client';

import Link from 'next/link';
import { FileText, LoaderCircle } from 'lucide-react';
import { DocumentUpload } from '@/components/document-upload';
import {
  StatusPill,
  formatBytes,
  formatTimestamp,
  ingestionLabel,
  storageLabel,
  storageTone,
} from '@/components/document-status';
import { getAuthErrorMessage } from '@/hooks/use-auth';
import { useDocuments } from '@/hooks/use-documents';

export default function DocumentsPage() {
  const { data, isLoading, isError, error, refetch, isFetching } = useDocuments();
  const documents = data?.documents ?? [];

  return (
    <div className="doc-page">
      <header className="doc-header">
        <div>
          <p className="doc-kicker">Library</p>
          <h1 className="doc-title">Documents</h1>
          <p className="doc-subtitle">
            Manage private PDF uploads and version history. Chat retrieval activates in a later
            phase.
          </p>
        </div>
      </header>

      <DocumentUpload />

      <section className="doc-library" aria-labelledby="doc-library-heading">
        <div className="doc-library-head">
          <h2 id="doc-library-heading" className="doc-section-title">
            Your files
          </h2>
          {isFetching && !isLoading ? (
            <span className="doc-refresh" aria-live="polite">
              Refreshing…
            </span>
          ) : null}
        </div>

        {isLoading ? (
          <div className="doc-state" role="status">
            <LoaderCircle className="spin" aria-hidden />
            Loading documents…
          </div>
        ) : null}

        {isError ? (
          <div className="doc-state doc-state-error" role="alert">
            <p>{getAuthErrorMessage(error)}</p>
            <button type="button" className="ghost-btn" onClick={() => void refetch()}>
              Try again
            </button>
          </div>
        ) : null}

        {!isLoading && !isError && documents.length === 0 ? (
          <div className="doc-state" role="status">
            <FileText aria-hidden />
            <p>No documents yet. Upload a PDF to get started.</p>
          </div>
        ) : null}

        {!isLoading && !isError && documents.length > 0 ? (
          <ul className="doc-list">
            {documents.map((document) => {
              const stored = document.currentStoredVersion;
              return (
                <li key={document.id}>
                  <Link className="doc-row" href={`/documents/${document.id}`}>
                    <span className="doc-row-icon" aria-hidden>
                      <FileText />
                    </span>
                    <span className="doc-row-main">
                      <span className="doc-row-title">{document.name}</span>
                      <span className="doc-row-meta">
                        {stored
                          ? `v${stored.versionNumber} · ${formatBytes(stored.fileSize)} · ${formatTimestamp(stored.createdAt)}`
                          : 'No stored version yet'}
                      </span>
                    </span>
                    <span className="doc-row-status">
                      {stored ? (
                        <>
                          <StatusPill
                            label={storageLabel(stored.storageStatus)}
                            tone={storageTone(stored.storageStatus)}
                          />
                          <StatusPill
                            label={ingestionLabel(stored.ingestionStatus)}
                            tone={
                              stored.ingestionStatus === 'READY'
                                ? 'ok'
                                : stored.ingestionStatus === 'FAILED'
                                  ? 'bad'
                                  : 'idle'
                            }
                          />
                        </>
                      ) : (
                        <StatusPill label="Pending storage" tone="warn" />
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
