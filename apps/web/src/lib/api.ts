import {
  apiHealthResponseSchema,
  authUserResponseSchema,
  conversationDeleteResponseSchema,
  conversationDetailResponseSchema,
  conversationListResponseSchema,
  documentDeleteResponseSchema,
  documentDetailResponseSchema,
  documentListResponseSchema,
  documentVersionUploadResponseSchema,
  downloadUrlResponseSchema,
  ingestionStatusResponseSchema,
  sendMessageResponseSchema,
  type ApiHealthResponse,
  type AuthUserResponse,
  type ConversationDeleteResponse,
  type ConversationDetailResponse,
  type ConversationListResponse,
  type CreateConversationRequest,
  type DocumentDeleteResponse,
  type DocumentDetailResponse,
  type DocumentListResponse,
  type DocumentVersionUploadResponse,
  type DownloadUrlResponse,
  type IngestionStatusResponse,
  type LoginRequest,
  type RegisterRequest,
  type SendMessageRequest,
  type SendMessageResponse,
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
      ...(options.body && !(options.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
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

function xhrJson<T>(params: {
  method: string;
  path: string;
  formData: FormData;
  parse: (data: unknown) => T;
  onProgress?: (percent: number) => void;
}): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(params.method, `${API_BASE_URL}${params.path}`);
    xhr.withCredentials = true;
    xhr.responseType = 'json';
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.onprogress = (event) => {
      if (!params.onProgress || !event.lengthComputable || event.total <= 0) return;
      params.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    };

    xhr.onload = () => {
      const data = xhr.response ?? {};
      if (xhr.status >= 200 && xhr.status < 300) {
        params.onProgress?.(100);
        try {
          resolve(params.parse(data));
        } catch (error) {
          reject(error);
        }
        return;
      }

      const errorShape = data as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      reject(
        new ApiClientError(errorShape.error?.message ?? 'Upload failed.', {
          status: xhr.status,
          code: errorShape.error?.code ?? 'REQUEST_FAILED',
          details: errorShape.error?.details,
        }),
      );
    };

    xhr.onerror = () => {
      reject(
        new ApiClientError('Network error during upload.', {
          status: 0,
          code: 'NETWORK_ERROR',
        }),
      );
    };

    xhr.onabort = () => {
      reject(
        new ApiClientError('Upload aborted.', {
          status: 0,
          code: 'UPLOAD_ABORTED',
        }),
      );
    };

    xhr.send(params.formData);
  });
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

export async function uploadDocument(params: {
  file: File;
  name?: string;
  onProgress?: (percent: number) => void;
}): Promise<DocumentDetailResponse> {
  const formData = new FormData();
  formData.append('file', params.file, params.file.name);
  const query = params.name ? `?name=${encodeURIComponent(params.name)}` : '';

  return xhrJson({
    method: 'POST',
    path: `/api/documents${query}`,
    formData,
    onProgress: params.onProgress,
    parse: (data) => documentDetailResponseSchema.parse(data),
  });
}

export async function uploadDocumentVersion(params: {
  documentId: string;
  file: File;
  onProgress?: (percent: number) => void;
}): Promise<DocumentVersionUploadResponse> {
  const formData = new FormData();
  formData.append('file', params.file, params.file.name);

  return xhrJson({
    method: 'POST',
    path: `/api/documents/${params.documentId}/versions`,
    formData,
    onProgress: params.onProgress,
    parse: (data) => documentVersionUploadResponseSchema.parse(data),
  });
}

export async function fetchDownloadUrl(params: {
  documentId: string;
  versionId?: string;
}): Promise<DownloadUrlResponse> {
  const query = params.versionId ? `?versionId=${encodeURIComponent(params.versionId)}` : '';
  return apiFetch(`/api/documents/${params.documentId}/download${query}`, {
    method: 'GET',
    parse: (data) => downloadUrlResponseSchema.parse(data),
  });
}

export async function deleteDocument(documentId: string): Promise<DocumentDeleteResponse> {
  return apiFetch(`/api/documents/${documentId}`, {
    method: 'DELETE',
    parse: (data) => documentDeleteResponseSchema.parse(data),
  });
}

export async function fetchIngestionStatus(params: {
  documentId: string;
  versionId?: string;
  signal?: AbortSignal;
}): Promise<IngestionStatusResponse> {
  const query = params.versionId ? `?versionId=${encodeURIComponent(params.versionId)}` : '';
  return apiFetch(`/api/documents/${params.documentId}/ingestion${query}`, {
    method: 'GET',
    signal: params.signal,
    parse: (data) => ingestionStatusResponseSchema.parse(data),
  });
}

export async function fetchConversations(
  signal?: AbortSignal,
): Promise<ConversationListResponse> {
  return apiFetch('/api/conversations', {
    method: 'GET',
    signal,
    parse: (data) => conversationListResponseSchema.parse(data),
  });
}

export async function fetchConversation(
  id: string,
  signal?: AbortSignal,
): Promise<ConversationDetailResponse> {
  return apiFetch(`/api/conversations/${id}`, {
    method: 'GET',
    signal,
    parse: (data) => conversationDetailResponseSchema.parse(data),
  });
}

export async function createConversation(
  body: CreateConversationRequest = {},
): Promise<ConversationDetailResponse> {
  return apiFetch('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(body),
    parse: (data) => conversationDetailResponseSchema.parse(data),
  });
}

export async function deleteConversation(
  id: string,
): Promise<ConversationDeleteResponse> {
  return apiFetch(`/api/conversations/${id}`, {
    method: 'DELETE',
    parse: (data) => conversationDeleteResponseSchema.parse(data),
  });
}

export async function sendConversationMessage(params: {
  conversationId: string;
  body: SendMessageRequest;
}): Promise<SendMessageResponse> {
  return apiFetch(`/api/conversations/${params.conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify(params.body),
    parse: (data) => sendMessageResponseSchema.parse(data),
  });
}

export const MAX_CLIENT_UPLOAD_BYTES = 20 * 1024 * 1024;

export function validatePdfFileClient(file: File): string | null {
  if (file.size <= 0) {
    return 'Choose a non-empty PDF file.';
  }
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    return 'PDF must be 20 MB or smaller.';
  }
  const looksPdf =
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!looksPdf) {
    return 'Only PDF files are supported.';
  }
  return null;
}

export { API_BASE_URL };
