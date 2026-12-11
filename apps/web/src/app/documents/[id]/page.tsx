'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  LoaderCircle,
  MessageSquarePlus,
  Replace,
  Trash2,
} from 'lucide-react';
import {
  StatusPill,
  formatBytes,
  formatTimestamp,
  ingestionLabel,
  storageLabel,
  storageTone,
} from '@/components/document-status';
import { getAuthErrorMessage } from '@/hooks/use-auth';
import {
  useDeleteDocument,
  useDocument,
  useDownloadDocument,
  useUploadDocumentVersion,
} from '@/hooks/use-documents';
import { validatePdfFileClient } from '@/lib/api';

function DocumentDetailInner() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const documentId = params.id;
  const citedPage = searchParams.get('page');
  const citedVersionId = searchParams.get('versionId') ?? undefined;
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const { data, isLoading, isError, error, refetch } = useDocument(documentId);
  const replace = useUploadDocumentVersion(documentId);
  const download = useDownloadDocument();
  const remove = useDeleteDocument();

  const [progress, setProgress] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sourceOpened, setSourceOpened] = useState(false);

  const document = data?.document;
  const versions = document?.versions ?? [];
  const currentStored = document?.currentStoredVersion;

  useEffect(() => {
    if (!citedPage || sourceOpened || !document) return;
    setSourceOpened(true);
    download.mutate(
      { documentId, versionId: citedVersionId },
      {
        onSuccess: (result) => {
          const page = Number(citedPage);
          const hash = Number.isFinite(page) && page > 0 ? `#page=${page}` : '';
          window.open(`${result.url}${hash}`, '_blank', 'noopener,noreferrer');
        },
        onError: (err) => setActionError(getAuthErrorMessage(err)),
      },
    );
  }, [citedPage, citedVersionId, document, documentId, download, sourceOpened]);

  async function handleReplace(file: File | undefined) {
    if (!file || replace.isPending) return;
    const clientError = validatePdfFileClient(file);
    if (clientError) {
      setActionError(clientError);
      return;
    }

    setActionError(null);
    setProgress(0);
    try {
      await replace.mutateAsync({ file, onProgress: setProgress });
    } catch (err) {
      setActionError(getAuthErrorMessage(err));
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function handleDelete() {
    setActionError(null);
    try {
      await remove.mutateAsync(documentId);
      router.push('/documents');
    } catch (err) {
      setActionError(getAuthErrorMessage(err));
      setConfirmDelete(false);
    }
  }

  if (isLoading) {
    return (
      <div className="doc-page">
        <div className="doc-state" role="status">
          <LoaderCircle className="spin" aria-hidden />
          Loading document…
        </div>
      </div>
    );
  }

  if (isError || !document) {
    return (
      <div className="doc-page">
        <div className="doc-state doc-state-error" role="alert">
          <p>{getAuthErrorMessage(error) || 'Document not found.'}</p>
          <div className="doc-actions">
            <button type="button" className="ghost-btn" onClick={() => void refetch()}>
              Try again
            </button>
            <Link className="ghost-btn" href="/documents">
              Back to library
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="doc-page">
      <Link className="doc-back" href="/documents">
        <ArrowLeft aria-hidden />
        Documents
      </Link>

      <header className="doc-header">
        <div>
          <p className="doc-kicker">Document</p>
          <h1 className="doc-title">{document.name}</h1>
          <p className="doc-subtitle">
            Updated {formatTimestamp(document.updatedAt)}. Storage success does not activate chat
            retrieval.
          </p>
        </div>

        <div className="doc-actions">
          <Link className="ghost-btn" href={`/?documentId=${documentId}`}>
            <MessageSquarePlus aria-hidden />
            Ask about this
          </Link>

          <button
            type="button"
            className="ghost-btn"
            disabled={!currentStored || download.isPending}
            onClick={() => {
              setActionError(null);
              download.mutate(
                { documentId, versionId: citedVersionId },
                {
                  onError: (err) => setActionError(getAuthErrorMessage(err)),
                },
              );
            }}
          >
            <Download aria-hidden />
            {citedPage
              ? `Open cited source (p.${citedPage})`
              : 'Download latest stored'}
          </button>

          <label className="ghost-btn doc-file-btn" htmlFor={inputId} data-busy={replace.isPending}>
            <input
              id={inputId}
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              disabled={replace.isPending}
              onChange={(event) => {
                void handleReplace(event.target.files?.[0]);
              }}
            />
            {replace.isPending ? <LoaderCircle className="spin" aria-hidden /> : <Replace aria-hidden />}
            {replace.isPending ? `Replacing… ${progress}%` : 'Replace PDF'}
          </label>

          {!confirmDelete ? (
            <button
              type="button"
              className="ghost-btn doc-danger"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 aria-hidden />
              Delete
            </button>
          ) : (
            <div className="doc-confirm" role="alertdialog" aria-label="Confirm delete">
              <p>Delete this document and schedule private storage cleanup?</p>
              <div className="doc-actions">
                <button
                  type="button"
                  className="ghost-btn doc-danger"
                  disabled={remove.isPending}
                  onClick={() => void handleDelete()}
                >
                  {remove.isPending ? 'Deleting…' : 'Confirm delete'}
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={remove.isPending}
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      {replace.isPending ? (
        <div
          className="doc-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
        >
          <span style={{ width: `${progress}%` }} />
        </div>
      ) : null}

      {actionError ? (
        <p className="error-line" role="alert">
          {actionError}
        </p>
      ) : null}

      <section className="doc-summary" aria-label="Current stored version">
        <h2 className="doc-section-title">Latest stored version</h2>
        {currentStored ? (
          <div className="doc-summary-body">
            <p>
              Version {currentStored.versionNumber} · {currentStored.originalFilename} ·{' '}
              {formatBytes(currentStored.fileSize)}
            </p>
            <div className="doc-row-status">
              <StatusPill
                label={storageLabel(currentStored.storageStatus)}
                tone={storageTone(currentStored.storageStatus)}
              />
              <StatusPill
                label={ingestionLabel(currentStored.ingestionStatus)}
                tone={
                  currentStored.ingestionStatus === 'READY'
                    ? 'ok'
                    : currentStored.ingestionStatus === 'FAILED'
                      ? 'bad'
                      : 'idle'
                }
              />
            </div>
            <p className="doc-section-copy">
              Pending or failed newer uploads never hide this stored version from download.
            </p>
          </div>
        ) : (
          <p className="doc-section-copy">No successfully stored version is available yet.</p>
        )}
      </section>

      <section className="doc-versions" aria-labelledby="version-history-heading">
        <h2 id="version-history-heading" className="doc-section-title">
          Version history
        </h2>
        <ul className="doc-version-list">
          {versions.map((version) => (
            <li key={version.id} className="doc-version-row">
              <div>
                <p className="doc-row-title">
                  Version {version.versionNumber}
                  {document.currentStoredVersionId === version.id ? ' · current stored' : ''}
                  {document.activeVersionId === version.id ? ' · RAG active' : ''}
                </p>
                <p className="doc-row-meta">
                  {version.originalFilename} · {formatBytes(version.fileSize)} ·{' '}
                  {formatTimestamp(version.createdAt)}
                </p>
                {version.failureReason ? (
                  <p className="doc-row-meta">Failure: {version.failureReason}</p>
                ) : null}
              </div>
              <div className="doc-row-status">
                <StatusPill
                  label={storageLabel(version.storageStatus)}
                  tone={storageTone(version.storageStatus)}
                />
                <StatusPill
                  label={ingestionLabel(version.ingestionStatus)}
                  tone={
                    version.ingestionStatus === 'READY'
                      ? 'ok'
                      : version.ingestionStatus === 'FAILED'
                        ? 'bad'
                        : 'idle'
                  }
                />
                {version.storageStatus === 'STORED' ? (
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={download.isPending}
                    onClick={() => {
                      setActionError(null);
                      download.mutate(
                        { documentId, versionId: version.id },
                        {
                          onError: (err) => setActionError(getAuthErrorMessage(err)),
                        },
                      );
                    }}
                  >
                    Download
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default function DocumentDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="doc-page">
          <div className="doc-state" role="status">
            <LoaderCircle className="spin" aria-hidden />
            Loading document…
          </div>
        </div>
      }
    >
      <DocumentDetailInner />
    </Suspense>
  );
}
