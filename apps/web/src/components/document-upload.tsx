'use client';

import { useId, useRef, useState } from 'react';
import { FileUp, LoaderCircle } from 'lucide-react';
import { getAuthErrorMessage } from '@/hooks/use-auth';
import { useUploadDocument } from '@/hooks/use-documents';
import { validatePdfFileClient } from '@/lib/api';

type DocumentUploadProps = {
  onUploaded?: (documentId: string) => void;
};

export function DocumentUpload({ onUploaded }: DocumentUploadProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const upload = useUploadDocument();
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function handleFile(file: File | undefined) {
    if (!file || upload.isPending) return;

    const clientError = validatePdfFileClient(file);
    if (clientError) {
      setError(clientError);
      setSuccess(null);
      return;
    }

    setError(null);
    setSuccess(null);
    setProgress(0);

    try {
      const result = await upload.mutateAsync({
        file,
        name: file.name.replace(/\.pdf$/i, ''),
        onProgress: setProgress,
      });
      setSuccess(`Uploaded ${result.document.name}`);
      onUploaded?.(result.document.id);
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  }

  return (
    <div className="doc-upload">
      <div className="doc-upload-copy">
        <h2 className="doc-section-title">Upload a PDF</h2>
        <p className="doc-section-copy">
          Files are stored privately. Indexing for chat comes in a later phase — stored does not
          mean ready for RAG.
        </p>
      </div>

      <label className="doc-upload-drop" htmlFor={inputId} data-busy={upload.isPending}>
        <input
          id={inputId}
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          disabled={upload.isPending}
          onChange={(event) => {
            void handleFile(event.target.files?.[0]);
          }}
        />
        <span className="doc-upload-icon" aria-hidden>
          {upload.isPending ? <LoaderCircle className="spin" /> : <FileUp />}
        </span>
        <span className="doc-upload-label">
          {upload.isPending ? `Uploading… ${progress}%` : 'Choose PDF or drop here'}
        </span>
        <span className="doc-upload-hint">Up to 20 MB · PDF only</span>
      </label>

      {upload.isPending ? (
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

      {error ? (
        <p className="error-line" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="doc-success" role="status">
          {success}
        </p>
      ) : null}
    </div>
  );
}
