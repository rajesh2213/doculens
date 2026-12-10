import {
  apiHealthResponseSchema,
  authUserResponseSchema,
  documentDetailResponseSchema,
  documentListResponseSchema,
  type ApiHealthResponse,
  type AuthUserResponse,
  type DocumentDetailResponse,
  type DocumentListResponse,
  type LoginRequest,
  type RegisterRequest,
  type UserDto,
} from '@doculens/shared';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, options: { status: number; code: string; details?: unknown }) {
    super(message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit & { parse: (data: unknown) => T },
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    cache: 'no-store',
  });

  const data: unknown = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errorShape = data as {
      error?: { code?: string; message?: string; details?: unknown };
    };
    throw new ApiClientError(errorShape.error?.message ?? 'Request failed.', {
      status: response.status,
      code: errorShape.error?.code ?? 'REQUEST_FAILED',
      details: errorShape.error?.details,
    });
  }

  return options.parse(data);
}

export async function fetchApiHealth(signal?: AbortSignal): Promise<ApiHealthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/health`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    signal,
  });

  const data: unknown = await response.json();
  const health = apiHealthResponseSchema.parse(data);

  if (!response.ok && response.status !== 503) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  return health;
}

export async function fetchCurrentUser(signal?: AbortSignal): Promise<UserDto | null> {
  const response = await fetch(`${API_BASE_URL}/api/auth/me`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    signal,
  });

  if (response.status === 401) {
    return null;
  }

  const data: unknown = await response.json();
  if (!response.ok) {
    const errorShape = data as { error?: { code?: string; message?: string } };
    throw new ApiClientError(errorShape.error?.message ?? 'Failed to load session.', {
      status: response.status,
      code: errorShape.error?.code ?? 'REQUEST_FAILED',
    });
  }

  return authUserResponseSchema.parse(data).user;
}

export async function registerUser(body: RegisterRequest): Promise<AuthUserResponse> {
  return apiFetch('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(body),
    parse: (data) => authUserResponseSchema.parse(data),
  });
}

export async function loginUser(body: LoginRequest): Promise<AuthUserResponse> {
  return apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(body),
    parse: (data) => authUserResponseSchema.parse(data),
  });
}

export async function logoutUser(): Promise<void> {
  await apiFetch('/api/auth/logout', {
    method: 'POST',
    parse: () => undefined,
  });
}

export async function fetchDocuments(signal?: AbortSignal): Promise<DocumentListResponse> {
  return apiFetch('/api/documents', {
    method: 'GET',
    signal,
    parse: (data) => documentListResponseSchema.parse(data),
  });
}

export async function fetchDocument(
  id: string,
  signal?: AbortSignal,
): Promise<DocumentDetailResponse> {
  return apiFetch(`/api/documents/${id}`, {
    method: 'GET',
    signal,
    parse: (data) => documentDetailResponseSchema.parse(data),
  });
}

export { API_BASE_URL };
