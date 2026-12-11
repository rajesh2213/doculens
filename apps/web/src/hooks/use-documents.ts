'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DocumentDetailResponse, DocumentListResponse } from '@doculens/shared';
import {
  deleteDocument,
  fetchDocument,
  fetchDocuments,
  fetchDownloadUrl,
  uploadDocument,
  uploadDocumentVersion,
} from '@/lib/api';

export const documentsQueryKey = ['documents'] as const;

export function documentQueryKey(id: string) {
  return ['documents', id] as const;
}

export function useDocuments() {
  return useQuery<DocumentListResponse>({
    queryKey: documentsQueryKey,
    queryFn: ({ signal }) => fetchDocuments(signal),
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      const indexing = docs.some((doc) => {
        const status =
          doc.currentStoredVersion?.ingestionStatus ?? doc.activeVersion?.ingestionStatus;
        return status === 'PROCESSING' || status === 'NOT_STARTED';
      });
      return indexing ? 3_000 : false;
    },
  });
}

export function useDocument(id: string) {
  return useQuery<DocumentDetailResponse>({
    queryKey: documentQueryKey(id),
    queryFn: ({ signal }) => fetchDocument(id, signal),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const versions = query.state.data?.document.versions ?? [];
      const indexing = versions.some(
        (version) =>
          version.ingestionStatus === 'PROCESSING' || version.ingestionStatus === 'NOT_STARTED',
      );
      return indexing ? 2_500 : false;
    },
  });
}

export function useUploadDocument() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: {
      file: File;
      name?: string;
      onProgress?: (percent: number) => void;
    }) => uploadDocument(params),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: documentsQueryKey });
    },
  });
}

export function useUploadDocumentVersion(documentId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { file: File; onProgress?: (percent: number) => void }) =>
      uploadDocumentVersion({ documentId, ...params }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: documentsQueryKey });
      void queryClient.invalidateQueries({ queryKey: documentQueryKey(documentId) });
    },
  });
}

export function useDeleteDocument() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (documentId: string) => deleteDocument(documentId),
    onSuccess: (_data, documentId) => {
      queryClient.removeQueries({ queryKey: documentQueryKey(documentId) });
      void queryClient.invalidateQueries({ queryKey: documentsQueryKey });
    },
  });
}

export function useDownloadDocument() {
  return useMutation({
    mutationFn: async (params: { documentId: string; versionId?: string }) => {
      const result = await fetchDownloadUrl(params);
      window.open(result.url, '_blank', 'noopener,noreferrer');
      return result;
    },
  });
}
