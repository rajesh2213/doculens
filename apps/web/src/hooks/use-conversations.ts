'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateConversationRequest, SendMessageRequest } from '@doculens/shared';
import {
  createConversation,
  deleteConversation,
  fetchConversation,
  fetchConversations,
  sendConversationMessage,
} from '@/lib/api';

export function useConversations() {
  return useQuery({
    queryKey: ['conversations'],
    queryFn: ({ signal }) => fetchConversations(signal),
  });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: ['conversations', id],
    queryFn: ({ signal }) => fetchConversation(id!, signal),
    enabled: Boolean(id),
  });
}

export function useCreateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateConversationRequest = {}) => createConversation(body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteConversation(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useSendMessage(conversationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SendMessageRequest) => {
      if (!conversationId) {
        throw new Error('Missing conversation id');
      }
      return sendConversationMessage({ conversationId, body });
    },
    onSuccess: async (data) => {
      queryClient.setQueryData(['conversations', conversationId], {
        conversation: data.conversation,
      });
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}
