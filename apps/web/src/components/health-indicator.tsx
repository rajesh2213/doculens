'use client';

import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, Database, Server } from 'lucide-react';
import { fetchApiHealth } from '@/lib/api';

type BoardTone = 'ok' | 'warn' | 'bad' | 'idle';

function toneFor(status: string | undefined, unreachable = false): BoardTone {
  if (unreachable) return 'bad';
  switch (status) {
    case 'ok':
      return 'ok';
    case 'degraded':
      return 'warn';
    case 'error':
      return 'bad';
    default:
      return 'idle';
  }
}

function formatLatency(ms: number | undefined): string {
  if (ms === undefined) return '—';
  return `${ms} ms`;
}

function statusWord(status: string | undefined, unreachable = false): string {
  if (unreachable) return 'Down';
  switch (status) {
    case 'ok':
      return 'Online';
    case 'degraded':
      return 'Degraded';
    case 'error':
      return 'Down';
    default:
      return 'Checking';
  }
}

type RowProps = {
  icon: ReactNode;
  label: string;
  status: string;
  detail: string;
  tone: BoardTone;
};

function StatusRow({ icon, label, status, detail, tone }: RowProps) {
  return (
    <div className="status-row">
      <div className="status-row-main">
        {icon}
        <span className="status-label">{label}</span>
      </div>
      <div className="status-meta">
        <span className="status-dot" data-tone={tone} aria-hidden />
        <span>
          {status}
          {detail !== '—' ? ` (${detail})` : ''}
        </span>
      </div>
    </div>
  );
}

export function HealthIndicator() {
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['api-health'],
    queryFn: ({ signal }) => fetchApiHealth(signal),
    refetchInterval: 15_000,
  });

  const unreachable = Boolean(error);

  return (
    <section aria-label="System status" className="status-list">
      <StatusRow
        icon={<Server aria-hidden />}
        label="API"
        status={
          isLoading ? 'Checking' : unreachable ? 'Unreachable' : statusWord(data?.status)
        }
        detail={unreachable || isLoading || !data ? '—' : `up ${data.uptimeSeconds}s`}
        tone={isLoading ? 'idle' : toneFor(data?.status, unreachable)}
      />
      <StatusRow
        icon={<Database aria-hidden />}
        label="Database"
        status={
          isLoading ? 'Checking' : statusWord(data?.dependencies.database.status, unreachable)
        }
        detail={
          unreachable || isLoading ? '—' : formatLatency(data?.dependencies.database.latencyMs)
        }
        tone={isLoading ? 'idle' : toneFor(data?.dependencies.database.status, unreachable)}
      />
      <StatusRow
        icon={<Activity aria-hidden />}
        label="Redis"
        status={isLoading ? 'Checking' : statusWord(data?.dependencies.redis.status, unreachable)}
        detail={unreachable || isLoading ? '—' : formatLatency(data?.dependencies.redis.latencyMs)}
        tone={isLoading ? 'idle' : toneFor(data?.dependencies.redis.status, unreachable)}
      />

      <div className="status-actions">
        <button
          type="button"
          className="ghost-btn"
          onClick={() => void refetch()}
          disabled={isFetching && !isLoading}
        >
          {isFetching ? 'Refreshing…' : 'Refresh status'}
        </button>
      </div>

      {error ? (
        <p className="error-line" role="status">
          {error instanceof Error
            ? error.message
            : 'Unable to reach the DocuLens API. Start it on port 4000, then refresh.'}
        </p>
      ) : null}
    </section>
  );
}
