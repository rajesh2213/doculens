'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoginRequest, RegisterRequest, UserDto } from '@doculens/shared';
import {
  ApiClientError,
  fetchCurrentUser,
  loginUser,
  logoutUser,
  registerUser,
} from '@/lib/api';

export const sessionQueryKey = ['auth', 'me'] as const;

export function useSession() {
  return useQuery<UserDto | null>({
    queryKey: sessionQueryKey,
    queryFn: ({ signal }) => fetchCurrentUser(signal),
    staleTime: 30_000,
    retry: false,
  });
}

export function useRegister() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: RegisterRequest) => registerUser(body),
    onSuccess: (data) => {
      queryClient.setQueryData(sessionQueryKey, data.user);
    },
  });
}

export function useLogin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: LoginRequest) => loginUser(body),
    onSuccess: (data) => {
      queryClient.setQueryData(sessionQueryKey, data.user);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => logoutUser(),
    onSuccess: () => {
      queryClient.setQueryData(sessionQueryKey, null);
      void queryClient.invalidateQueries({ queryKey: sessionQueryKey });
    },
  });
}

export function getAuthErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Something went wrong. Please try again.';
}
