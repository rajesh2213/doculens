import type { IngestionStatus, StorageStatus } from '@doculens/shared';

export function storageLabel(status: StorageStatus): string {
  switch (status) {
    case 'STORED':
      return 'Stored';
    case 'PENDING':
      return 'Uploading';
    case 'FAILED':
      return 'Storage failed';
    default:
      return status;
  }
}

export function ingestionLabel(status: IngestionStatus): string {
  switch (status) {
    case 'NOT_STARTED':
      return 'Not indexed';
    case 'PROCESSING':
      return 'Indexing';
    case 'READY':
      return 'Ready for chat';
    case 'FAILED':
      return 'Indexing failed';
    default:
      return status;
  }
}

export function storageTone(status: StorageStatus): 'ok' | 'warn' | 'bad' | 'idle' {
  if (status === 'STORED') return 'ok';
  if (status === 'PENDING') return 'warn';
  if (status === 'FAILED') return 'bad';
  return 'idle';
}

export function StatusPill({
  label,
  tone,
}: {
  label: string;
  tone: 'ok' | 'warn' | 'bad' | 'idle';
}) {
  return (
    <span className="doc-pill" data-tone={tone}>
      <span className="status-dot" data-tone={tone === 'idle' ? undefined : tone} />
      {label}
    </span>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
