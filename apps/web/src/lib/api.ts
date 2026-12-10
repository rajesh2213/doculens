import { apiHealthResponseSchema, type ApiHealthResponse } from '@doculens/shared';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export async function fetchApiHealth(signal?: AbortSignal): Promise<ApiHealthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/health`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });

  const data: unknown = await response.json();
  const health = apiHealthResponseSchema.parse(data);

  // 503 is a valid "dependencies down" health payload, not a transport failure.
  if (!response.ok && response.status !== 503) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  return health;
}

export { API_BASE_URL };
